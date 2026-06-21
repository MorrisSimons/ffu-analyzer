import json
import logging
import os
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Iterable

import numpy as np
import pymupdf4llm
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from openai import APIConnectionError, APITimeoutError, OpenAI, RateLimitError

logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger(__name__)

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

CHAT_MODEL = os.environ.get("CHAT_MODEL", "gpt-4o")
EMBED_MODEL = os.environ.get("EMBED_MODEL", "text-embedding-3-small")
MAX_CHUNK_CHARS = 2000
TOP_K = 10

client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
data_dir = Path(__file__).with_name("data")
db_path = Path(__file__).with_name("ffu.db")
db = sqlite3.connect(db_path, check_same_thread=False)
db.row_factory = sqlite3.Row


def _resolved_embed_dim() -> int:
    """Match query vectors to the dimension stored in ffu.db (1536 for pre-built index)."""
    row = db.execute(
        "SELECT length(embedding) AS n FROM chunks WHERE embedding IS NOT NULL LIMIT 1"
    ).fetchone()
    if row and row["n"]:
        return row["n"] // 4
    return int(os.environ.get("EMBED_DIM", "1536"))


EMBED_DIM = _resolved_embed_dim()


def init_db() -> None:
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS documents (
            id INTEGER PRIMARY KEY,
            filename TEXT UNIQUE,
            page_count INTEGER
        );
        CREATE TABLE IF NOT EXISTS chunks (
            id INTEGER PRIMARY KEY,
            document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page INTEGER NOT NULL,
            chunk_index INTEGER NOT NULL,
            content TEXT NOT NULL,
            embedding BLOB
        );
        CREATE INDEX IF NOT EXISTS chunks_doc_idx ON chunks(document_id);

        -- Full-text index over chunk content for BM25 keyword search. External
        -- content table mirrors `chunks` by rowid; kept in sync via rebuild.
        -- remove_diacritics 0 preserves Swedish å/ä/ö as distinct letters.
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
            content,
            content='chunks',
            content_rowid='id',
            tokenize="unicode61 remove_diacritics 0"
        );
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
        """
    )
    rebuild_fts()
    db.commit()


def rebuild_fts() -> None:
    """Rebuild the FTS index from the chunks table (idempotent, cheap at this scale)."""
    try:
        db.execute("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')")
    except sqlite3.OperationalError as e:
        logger.warning(f"Could not rebuild FTS index: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


MIN_CHUNK_CHARS = 30


def hard_split(text: str, max_chars: int) -> list[str]:
    """Split a single long paragraph into fixed-size pieces."""
    return [text[i : i + max_chars] for i in range(0, len(text), max_chars)]


def split_page(text: str, max_chars: int = MAX_CHUNK_CHARS) -> list[str]:
    """Split a page into paragraph-sized chunks under max_chars.

    Oversized paragraphs are hard-split. Fragments shorter than MIN_CHUNK_CHARS
    are dropped so page numbers and table-cell debris are not embedded.
    """
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_chars:
        parts = [text]
    else:
        parts: list[str] = []
        buf: list[str] = []
        size = 0
        for para in re.split(r"\n\s*\n", text):
            para = para.strip()
            if not para:
                continue
            if len(para) > max_chars:
                if buf:
                    parts.append("\n\n".join(buf))
                    buf, size = [], 0
                parts.extend(hard_split(para, max_chars))
                continue
            if size + len(para) + 2 > max_chars and buf:
                parts.append("\n\n".join(buf))
                buf, size = [], 0
            buf.append(para)
            size += len(para) + 2
        if buf:
            parts.append("\n\n".join(buf))

    if len(parts) == 1:
        return parts if len(parts[0].strip()) >= MIN_CHUNK_CHARS else []
    return [p for p in parts if len(p.strip()) >= MIN_CHUNK_CHARS]


def extract_pages(pdf_path: Path) -> list[str]:
    """Return per-page markdown text for a PDF."""
    pages = pymupdf4llm.to_markdown(
        str(pdf_path),
        page_chunks=True,
        ignore_images=True,
        ignore_graphics=True,
    )
    return [p.get("text", "") for p in pages]


def embed_batch(texts: list[str], max_retries: int = 5) -> np.ndarray:
    """Embed a batch of texts; returns L2-normalized float32 matrix.

    Retries transient network/rate errors with exponential backoff so a brief
    connection blip does not abort a full re-index.
    """
    last_err: Exception | None = None
    for attempt in range(max_retries):
        try:
            resp = client.embeddings.create(
                model=EMBED_MODEL, input=texts, dimensions=EMBED_DIM
            )
            arr = np.array([d.embedding for d in resp.data], dtype=np.float32)
            arr /= np.linalg.norm(arr, axis=1, keepdims=True) + 1e-12
            return arr
        except (APIConnectionError, APITimeoutError, RateLimitError) as e:
            last_err = e
            wait = 2**attempt
            logger.warning(
                f"Embedding attempt {attempt + 1}/{max_retries} failed ({e}); "
                f"retrying in {wait}s"
            )
            time.sleep(wait)
    assert last_err is not None
    raise last_err


def batched(items: list, size: int) -> Iterable[list]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


def extract_and_chunk(
    paths: list[Path],
) -> tuple[list[tuple[str, int]], list[tuple[int, int, int, str]]]:
    """Extract and split a list of PDFs without touching the database.

    Returns (docs_meta, chunk_refs) where docs_meta is [(filename, page_count)]
    and chunk_refs is [(doc_idx, page, chunk_index, content)] with doc_idx an
    index into docs_meta.
    """
    extracted: list[tuple[Path, list[str]]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(extract_pages, p): p for p in paths}
        for fut in as_completed(futures):
            path = futures[fut]
            try:
                pages = fut.result()
                extracted.append((path, pages))
                logger.info(f"Extracted {path.name} ({len(pages)} pages)")
            except Exception as e:
                logger.warning(f"Failed to extract {path.name}: {e}")

    extracted.sort(key=lambda x: x[0].name)

    docs_meta: list[tuple[str, int]] = []
    chunk_refs: list[tuple[int, int, int, str]] = []
    for doc_idx, (path, pages) in enumerate(extracted):
        docs_meta.append((path.name, len(pages)))
        for page_idx, page_text in enumerate(pages, start=1):
            for chunk_idx, chunk in enumerate(split_page(page_text)):
                chunk_refs.append((doc_idx, page_idx, chunk_idx, chunk))
    return docs_meta, chunk_refs


def embed_all(chunk_refs: list[tuple[int, int, int, str]]) -> list[bytes]:
    """Embed every chunk and return one serialized vector per chunk."""
    embeddings: list[bytes] = []
    for batch in batched(chunk_refs, 96):
        vectors = embed_batch([c[3] for c in batch])
        embeddings.extend(vec.tobytes() for vec in vectors)
    return embeddings


def write_index(
    docs_meta: list[tuple[str, int]],
    chunk_refs: list[tuple[int, int, int, str]],
    embeddings: list[bytes],
    replace: bool,
) -> None:
    """Persist documents + chunks in a single transaction.

    replace=True wipes the whole index first (full re-process). replace=False is
    additive: any existing document with the same filename is replaced in place,
    so re-uploading a file updates it without disturbing the rest of the index.
    """
    try:
        if replace:
            db.execute("DELETE FROM chunks")
            db.execute("DELETE FROM documents")
        else:
            for filename, _ in docs_meta:
                row = db.execute(
                    "SELECT id FROM documents WHERE filename = ?", (filename,)
                ).fetchone()
                if row:
                    db.execute("DELETE FROM chunks WHERE document_id = ?", (row["id"],))
                    db.execute("DELETE FROM documents WHERE id = ?", (row["id"],))

        doc_ids: list[int] = []
        for filename, page_count in docs_meta:
            cur = db.execute(
                "INSERT INTO documents(filename, page_count) VALUES(?, ?)",
                (filename, page_count),
            )
            doc_ids.append(cur.lastrowid)
        for (doc_idx, page, chunk_idx, content), emb in zip(chunk_refs, embeddings):
            db.execute(
                "INSERT INTO chunks(document_id, page, chunk_index, content, embedding) VALUES(?,?,?,?,?)",
                (doc_ids[doc_idx], page, chunk_idx, content, emb),
            )
        rebuild_fts()
        db.execute("DELETE FROM meta WHERE key = 'extract'")
        db.commit()
    except Exception:
        db.rollback()
        raise


@app.post("/process")
def process():
    """Re-index the entire FFU package from backend/data/.

    The existing index is only deleted once extraction AND embedding have fully
    succeeded, then swapped in a single transaction. A failure at any earlier
    stage (e.g. an OpenAI connection error) leaves the previous index intact.
    """
    logger.info("Processing documents...")

    paths = sorted(data_dir.rglob("*.pdf"))
    if not paths:
        return {"status": "error", "message": "No PDFs found in backend/data/", "count": 0}

    docs_meta, chunk_refs = extract_and_chunk(paths)
    if not chunk_refs:
        return {"status": "error", "message": "No text chunks produced from documents", "count": 0}

    logger.info(f"Embedding {len(chunk_refs)} chunks...")
    try:
        embeddings = embed_all(chunk_refs)
    except Exception as e:
        logger.error(f"Embedding failed; keeping existing index intact: {e}")
        return {
            "status": "error",
            "message": f"Embedding failed ({e}). Existing index left intact.",
        }

    try:
        write_index(docs_meta, chunk_refs, embeddings, replace=True)
    except Exception as e:
        logger.error(f"Database write failed; rolled back: {e}")
        return {"status": "error", "message": f"Database write failed: {e}"}

    return {"status": "ok", "documents": len(docs_meta), "chunks": len(chunk_refs)}


@app.post("/upload")
def upload(files: list[UploadFile] = File(...)):
    """Accept dropped/selected PDFs, save them to backend/data/, and index them.

    Additive: uploaded files are added to the existing index (re-uploading a file
    with the same name refreshes just that document).
    """
    logger.info(f"Upload received: {len(files)} file(s)")
    data_dir.mkdir(parents=True, exist_ok=True)

    saved: list[Path] = []
    for f in files:
        name = Path(f.filename or "").name
        if not name.lower().endswith(".pdf"):
            logger.warning(f"Skipping non-PDF upload: {name!r}")
            continue
        content = f.file.read()
        if not content:
            continue
        dest = data_dir / name
        dest.write_bytes(content)
        saved.append(dest)
        logger.info(f"Saved {name} ({len(content)} bytes)")

    if not saved:
        return {"status": "error", "message": "No valid PDF files were uploaded."}

    docs_meta, chunk_refs = extract_and_chunk(saved)
    if not chunk_refs:
        return {"status": "error", "message": "No text could be extracted from the uploaded files."}

    logger.info(f"Embedding {len(chunk_refs)} chunks from upload...")
    try:
        embeddings = embed_all(chunk_refs)
    except Exception as e:
        logger.error(f"Embedding failed for upload: {e}")
        return {"status": "error", "message": f"Embedding failed ({e})."}

    try:
        write_index(docs_meta, chunk_refs, embeddings, replace=False)
    except Exception as e:
        logger.error(f"Database write failed for upload; rolled back: {e}")
        return {"status": "error", "message": f"Database write failed: {e}"}

    return {"status": "ok", "documents": len(docs_meta), "chunks": len(chunk_refs)}


def load_chunk_matrix() -> tuple[np.ndarray, list[sqlite3.Row]]:
    rows = db.execute(
        """
        SELECT chunks.id, chunks.document_id, chunks.page, chunks.chunk_index,
               chunks.content, chunks.embedding,
               documents.filename
        FROM chunks JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.embedding IS NOT NULL
        ORDER BY chunks.id
        """
    ).fetchall()
    if not rows:
        return np.zeros((0, EMBED_DIM), dtype=np.float32), []
    matrix = np.stack(
        [np.frombuffer(r["embedding"], dtype=np.float32) for r in rows]
    )
    return matrix, rows


def keyword_search(query: str, limit: int) -> list[int]:
    """Return chunk ids ranked by BM25 keyword relevance (best first).

    Tokens are kept intact (including dotted codes like ``BCB.11``) and quoted as
    FTS5 phrases, so an exact technical code matches the indexed ``bcb 11``
    sequence. Tokens are OR-combined; BM25 then ranks by how many rare terms hit.
    """
    raw = re.findall(r"[0-9A-Za-zÅÄÖÅåäöéèüÜ.]+", query)
    tokens = [t.strip(".") for t in raw]
    tokens = [t for t in tokens if any(ch.isalnum() for ch in t)]
    if not tokens:
        return []
    match = " OR ".join(f'"{t}"' for t in tokens)
    try:
        rows = db.execute(
            "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ? "
            "ORDER BY bm25(chunks_fts) LIMIT ?",
            (match, limit),
        ).fetchall()
    except sqlite3.OperationalError as e:
        logger.warning(f"Keyword search failed for {match!r}: {e}")
        return []
    return [r["rowid"] for r in rows]


def retrieve(query: str, top_k: int = TOP_K) -> list[dict]:
    """Hybrid retrieval: dense vector similarity fused with BM25 keyword search.

    The two rankings are combined with Reciprocal Rank Fusion (RRF), which is
    scale-free, so we never have to normalize cosine scores against BM25 scores.
    If the keyword channel returns nothing (no FTS index, or no alphanumeric
    query terms), this degrades gracefully to pure vector search.
    """
    matrix, rows = load_chunk_matrix()
    if matrix.shape[0] == 0:
        return []

    pool = min(len(rows), max(top_k * 5, 30))

    # Dense channel: cosine similarity over all chunks, keep top `pool`.
    qvec = embed_batch([query])[0]
    scores = matrix @ qvec
    vec_order = np.argsort(-scores)[:pool]
    vec_ranked_ids = [int(rows[int(i)]["id"]) for i in vec_order]
    id_to_cosine = {int(rows[i]["id"]): float(scores[i]) for i in range(len(rows))}

    # Sparse channel: BM25 keyword relevance.
    kw_ranked_ids = keyword_search(query, pool)

    # Reciprocal Rank Fusion across both channels.
    rrf_k = 60
    fused: dict[int, float] = {}
    for rank, cid in enumerate(vec_ranked_ids):
        fused[cid] = fused.get(cid, 0.0) + 1.0 / (rrf_k + rank + 1)
    for rank, cid in enumerate(kw_ranked_ids):
        fused[cid] = fused.get(cid, 0.0) + 1.0 / (rrf_k + rank + 1)

    top_ids = sorted(fused, key=lambda c: fused[c], reverse=True)[:top_k]
    id_to_row = {int(r["id"]): r for r in rows}

    results = []
    for cid in top_ids:
        r = id_to_row[cid]
        results.append(
            {
                "chunk_id": r["id"],
                "document_id": r["document_id"],
                "filename": r["filename"],
                "page": r["page"],
                "content": r["content"],
                "score": round(id_to_cosine.get(cid, 0.0), 3),
            }
        )
    return results


def build_messages(history: list[dict], message: str, retrieved: list[dict]) -> list[dict]:
    sources_block = "\n\n".join(
        f"[{i + 1}] {c['filename']} (page {c['page']})\n{c['content']}"
        for i, c in enumerate(retrieved)
    )
    system = {
        "role": "system",
        "content": (
            "You are an expert analyst of Swedish construction tender packages "
            "(förfrågningsunderlag/FFU). You understand the standard structure:\n"
            "- 09.1 AF = administrative provisions using AMA AF 12 codes. "
            "AFB.31 holds the submission deadline (anbudsdag); AFB.5 holds the "
            "bid evaluation criteria; AFC codes hold technical execution requirements.\n"
            "- KFU documents (e.g. KFU 1, KFU 2) are change/revision memos that "
            "SUPERSEDE earlier documents. When a KFU source conflicts with an "
            "original document, prefer the KFU and explicitly flag the conflict.\n"
            "- 10.x = quantity descriptions (mängdbeskrivningar); 13.x = appendices "
            "(geotechnical PM, environmental, technical specs).\n\n"
            "Answer the user's question using ONLY the sources below. Match the "
            "user's language (Swedish or English). When you state a fact, cite the "
            "source it came from using square brackets like [1], [2]. If the sources "
            "do not contain the answer, say so plainly rather than guessing. Be "
            "concise and structure answers with short bullet points or short "
            "paragraphs.\n\n"
            f"SOURCES:\n{sources_block if sources_block else '(no sources retrieved)'}"
        ),
    }
    return [system, *history, {"role": "user", "content": message}]


@app.get("/documents")
def list_documents():
    rows = db.execute(
        """
        SELECT documents.id, documents.filename, documents.page_count,
               COUNT(chunks.id) AS chunk_count
        FROM documents LEFT JOIN chunks ON chunks.document_id = documents.id
        GROUP BY documents.id
        ORDER BY documents.filename
        """
    ).fetchall()
    return [dict(r) for r in rows]


@app.get("/documents/{doc_id}/file")
def document_file(doc_id: int):
    row = db.execute("SELECT filename FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Document not found")
    path = data_dir / row["filename"]
    if not path.exists():
        raise HTTPException(status_code=404, detail="PDF file missing on disk")
    return FileResponse(path, media_type="application/pdf", filename=row["filename"])


@app.get("/chunks/{chunk_id}")
def get_chunk(chunk_id: int):
    row = db.execute(
        """
        SELECT chunks.id, chunks.page, chunks.content,
               documents.id AS document_id, documents.filename
        FROM chunks
        JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.id = ?
        """,
        (chunk_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Chunk not found")
    return dict(row)


EXTRACT_RETRIEVAL_QUERIES = [
    "anbudsdag deadline AFB.31 submission deadline Tendsign anbudsöppning",
    "beställare uppdragsgivare Ekalund Industriområde contracting authority",
    "projektbeskrivning omfattning Ekalund exploatering scope entreprenad",
    "risk geoteknik miljö KFU revision conflict avsteg ansvar",
]


def _dedupe_chunks(chunks: list[dict]) -> list[dict]:
    seen: set[int] = set()
    out: list[dict] = []
    for c in chunks:
        cid = c["chunk_id"]
        if cid in seen:
            continue
        seen.add(cid)
        out.append(c)
    return out


def run_extract(force: bool = False) -> dict:
    """Build or return cached key-info summary for the indexed FFU package."""
    if not force:
        row = db.execute("SELECT value FROM meta WHERE key = 'extract'").fetchone()
        if row:
            return json.loads(row["value"])

    chunk_count = db.execute("SELECT COUNT(*) AS n FROM chunks").fetchone()["n"]
    if chunk_count == 0:
        return {"status": "empty", "message": "No indexed documents. Upload or process PDFs first."}

    pooled: list[dict] = []
    for q in EXTRACT_RETRIEVAL_QUERIES:
        pooled.extend(retrieve(q, top_k=6))
    sources = _dedupe_chunks(pooled)[:24]

    sources_block = "\n\n".join(
        f"[{i + 1}] {c['filename']} (page {c['page']}, doc_id {c['document_id']})\n{c['content'][:1200]}"
        for i, c in enumerate(sources)
    )

    prompt = (
        "Extract key procurement facts from the Swedish FFU sources below. "
        "Return ONLY valid JSON with this exact shape:\n"
        "{\n"
        '  "submission_deadline": {"value": string|null, "source_index": number|null},\n'
        '  "contracting_authority": {"value": string|null, "source_index": number|null},\n'
        '  "project_summary": {"value": string|null, "source_index": number|null},\n'
        '  "key_risks": [{"text": string, "source_index": number}]\n'
        "}\n"
        "Use source_index (1-based) from the bracketed sources. "
        "If unknown, use null for value and source_index. "
        "key_risks: 0-4 items contractors should verify (geotech, revisions, scope). "
        "Prefer KFU revisions over originals when they conflict.\n\n"
        f"SOURCES:\n{sources_block}"
    )

    try:
        resp = client.chat.completions.create(
            model=CHAT_MODEL,
            messages=[{"role": "user", "content": prompt}],
            response_format={"type": "json_object"},
        )
        raw = json.loads(resp.choices[0].message.content or "{}")
    except Exception as e:
        logger.error(f"Extract LLM failed: {e}")
        return {"status": "error", "message": str(e)}

    def attach(field: dict | None) -> dict | None:
        if not field or not isinstance(field, dict):
            return None
        idx = field.get("source_index")
        out = {"value": field.get("value")}
        if isinstance(idx, int) and 1 <= idx <= len(sources):
            s = sources[idx - 1]
            out.update(
                {
                    "document_id": s["document_id"],
                    "filename": s["filename"],
                    "page": s["page"],
                }
            )
        return out

    risks_out = []
    for r in raw.get("key_risks") or []:
        if not isinstance(r, dict) or not r.get("text"):
            continue
        item = {"text": r["text"]}
        idx = r.get("source_index")
        if isinstance(idx, int) and 1 <= idx <= len(sources):
            s = sources[idx - 1]
            item.update(
                {
                    "document_id": s["document_id"],
                    "filename": s["filename"],
                    "page": s["page"],
                }
            )
        risks_out.append(item)

    result = {
        "status": "ok",
        "submission_deadline": attach(raw.get("submission_deadline")),
        "contracting_authority": attach(raw.get("contracting_authority")),
        "project_summary": attach(raw.get("project_summary")),
        "key_risks": risks_out,
    }

    db.execute(
        "INSERT OR REPLACE INTO meta(key, value, updated_at) VALUES('extract', ?, ?)",
        (json.dumps(result), int(time.time())),
    )
    db.commit()
    return result


@app.get("/extract")
def extract(refresh: bool = False):
    return run_extract(force=refresh)


@app.post("/chat/stream")
def chat_stream(body: dict):
    message = (body.get("message") or "").strip()
    history = body.get("history") or []
    if not message:
        return StreamingResponse(iter(()), media_type="text/event-stream")
    retrieved = retrieve(message)

    citations_payload = [
        {
            "index": i + 1,
            "chunk_id": c["chunk_id"],
            "document_id": c["document_id"],
            "filename": c["filename"],
            "page": c["page"],
            "excerpt": c["content"][:280],
            "content": c["content"],
            "score": round(c["score"], 3),
        }
        for i, c in enumerate(retrieved)
    ]

    def event_stream():
        yield f"event: citations\ndata: {json.dumps(citations_payload)}\n\n"
        try:
            stream = client.chat.completions.create(
                model=CHAT_MODEL,
                messages=build_messages(history, message, retrieved),
                stream=True,
            )
            for event in stream:
                delta = event.choices[0].delta.content if event.choices else None
                if delta:
                    yield f"event: token\ndata: {json.dumps(delta)}\n\n"
        except Exception as e:
            yield f"event: error\ndata: {json.dumps(str(e))}\n\n"
        yield "event: done\ndata: {}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/status")
def status():
    docs = db.execute("SELECT COUNT(*) AS n FROM documents").fetchone()["n"]
    chunks = db.execute("SELECT COUNT(*) AS n FROM chunks").fetchone()["n"]
    return {"documents": docs, "chunks": chunks}


_frontend_dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if _frontend_dist.is_dir():
    app.mount("/", StaticFiles(directory=_frontend_dist, html=True), name="frontend")
