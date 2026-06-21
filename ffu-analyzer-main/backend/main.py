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
from llama_parse import LlamaParse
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
HIGHLIGHT_MODEL = os.environ.get("HIGHLIGHT_MODEL", "gpt-4o-mini")
EMBED_MODEL = os.environ.get("EMBED_MODEL", "text-embedding-3-small")
MAX_CHUNK_CHARS = 2000
TOP_K = 10
W_DENSE = 1.0  # vector channel weight in RRF fusion
W_KEYWORD = 1.5  # boost BM25 so exact codes (AFB.31, AMA BCB.11) surface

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


def _pdf_page_count(pdf_path: Path) -> int:
    from pypdf import PdfReader

    return len(PdfReader(str(pdf_path)).pages)


def _pypdf_page_texts(pdf_path: Path) -> list[str]:
    from pypdf import PdfReader

    reader = PdfReader(str(pdf_path))
    return [(page.extract_text() or "").strip() for page in reader.pages]


def extract_pages(pdf_path: Path) -> list[str]:
    """Return per-page markdown text for a PDF using LlamaParse."""
    expected_pages = _pdf_page_count(pdf_path)

    parser = LlamaParse(
        result_type="markdown",
        verbose=True,
    )
    documents = parser.load_data(str(pdf_path))
    pages = [doc.text for doc in documents]

    if len(pages) == expected_pages:
        return pages

    if len(pages) == 1 and expected_pages > 1:
        combined = pages[0]
        for separator in ("\f", "\n---\n"):
            parts = [part.strip() for part in combined.split(separator) if part.strip()]
            if len(parts) == expected_pages:
                logger.info(
                    f"{pdf_path.name}: split collapsed LlamaParse output into "
                    f"{expected_pages} pages"
                )
                return parts

    if len(pages) != expected_pages:
        logger.warning(
            f"{pdf_path.name}: LlamaParse returned {len(pages)} pages, "
            f"PDF has {expected_pages}; falling back to pypdf extraction"
        )
        return _pypdf_page_texts(pdf_path)

    return pages[:expected_pages]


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


def retrieve(
    query: str, top_k: int = TOP_K, document_ids: list[int] | None = None
) -> list[dict]:
    """Hybrid retrieval: dense vector similarity fused with BM25 keyword search.

    The two rankings are combined with Reciprocal Rank Fusion (RRF), which is
    scale-free, so we never have to normalize cosine scores against BM25 scores.
    If the keyword channel returns nothing (no FTS index, or no alphanumeric
    query terms), this degrades gracefully to pure vector search.

    When ``document_ids`` is provided, the candidate pool is restricted to chunks
    from those documents. This powers @-mention document tagging: the user pins
    specific documents and the answer is grounded only in them.
    """
    matrix, rows = load_chunk_matrix()
    if matrix.shape[0] == 0:
        return []

    # Scope to @-tagged documents, if any.
    allowed_docs = {int(d) for d in document_ids} if document_ids else None
    if allowed_docs is not None:
        keep = [i for i, r in enumerate(rows) if int(r["document_id"]) in allowed_docs]
        if not keep:
            return []
        matrix = matrix[keep]
        rows = [rows[i] for i in keep]

    pool = min(len(rows), max(top_k * 5, 30))

    # Dense channel: cosine similarity over all chunks, keep top `pool`.
    qvec = embed_batch([query])[0]
    scores = matrix @ qvec
    vec_order = np.argsort(-scores)[:pool]
    vec_ranked_ids = [int(rows[int(i)]["id"]) for i in vec_order]
    id_to_cosine = {int(rows[i]["id"]): float(scores[i]) for i in range(len(rows))}

    # Sparse channel: BM25 keyword relevance (filtered to the tagged docs if set).
    kw_limit = pool if allowed_docs is None else max(pool, 200)
    kw_ranked_ids = keyword_search(query, kw_limit)
    if allowed_docs is not None:
        scoped_chunk_ids = {int(r["id"]) for r in rows}
        kw_ranked_ids = [c for c in kw_ranked_ids if c in scoped_chunk_ids][:pool]

    # Reciprocal Rank Fusion across both channels.
    rrf_k = 60
    fused: dict[int, float] = {}
    for rank, cid in enumerate(vec_ranked_ids):
        fused[cid] = fused.get(cid, 0.0) + W_DENSE * (1.0 / (rrf_k + rank + 1))
    for rank, cid in enumerate(kw_ranked_ids):
        fused[cid] = fused.get(cid, 0.0) + W_KEYWORD * (1.0 / (rrf_k + rank + 1))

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


def build_messages(
    history: list[dict],
    message: str,
    retrieved: list[dict],
    pinned: list[str] | None = None,
) -> list[dict]:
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
            + (
                f"The user attached specific documents; base the answer on them: "
                f"{', '.join(pinned)}.\n\n"
                if pinned
                else ""
            )
            + f"SOURCES:\n{sources_block if sources_block else '(no sources retrieved)'}"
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


def _page_text(document_id: int, page: int) -> str:
    rows = db.execute(
        """
        SELECT content FROM chunks
        WHERE document_id = ? AND page = ?
        ORDER BY chunk_index
        """,
        (document_id, page),
    ).fetchall()
    return "\n\n".join(r["content"] for r in rows)


def _normalize_for_match(text: str) -> str:
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.I)
    text = re.sub(r"\*\*", "", text)
    text = text.replace("\u00ad", "")
    text = re.sub(r"\s+", " ", text).strip().lower()
    return text


def _span_in_page(span: str, page_text: str) -> bool:
    if span.strip() and span.strip() in page_text:
        return True
    return _normalize_for_match(span) in _normalize_for_match(page_text)


_highlight_cache: dict[str, tuple[list[str], float]] = {}
HIGHLIGHT_CACHE_TTL = 3600

STOP_WORDS = {
    "som", "och", "för", "ska", "vid", "det", "den", "med", "till", "från",
    "eller", "alla", "vara", "inte", "efter", "innan", "under", "the", "and",
    "for", "that", "with", "måste", "skall",
}


def _sig_words(text: str) -> set[str]:
    text = _normalize_for_match(text)
    return {
        w for w in text.split()
        if len(w) >= 5 and w not in STOP_WORDS
    }


def _word_overlap(a: str, b: str) -> float:
    words_a = _sig_words(a)
    if not words_a:
        return 0.0
    words_b = _sig_words(b)
    return sum(1 for w in words_a if w in words_b) / len(words_a)


def _sentences(text: str) -> list[str]:
    parts: list[str] = []
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        sentence = re.sub(r"\s+", " ", sentence).strip()
        if len(sentence) >= 25:
            parts.append(sentence)
    return parts


def _snap_to_corpus(span: str, corpus: str) -> str | None:
    """Return the verbatim corpus slice matching span (handles whitespace drift)."""
    span = span.strip()
    if not span or not corpus:
        return None
    if span in corpus:
        return span

    norm_span = _normalize_for_match(span)
    if len(norm_span) < 6:
        return None
    norm_corpus = _normalize_for_match(corpus)
    if norm_span not in norm_corpus:
        return None

    target_len = len(norm_span)
    best: str | None = None
    best_len = 10**9
    for start in range(len(corpus)):
        max_end = min(len(corpus), start + target_len + 48)
        for end in range(start + 6, max_end + 1):
            chunk = corpus[start:end]
            if _normalize_for_match(chunk) == norm_span:
                return chunk
            chunk_norm = _normalize_for_match(chunk)
            if norm_span in chunk_norm and len(chunk_norm) <= target_len + 8:
                if len(chunk) < best_len:
                    best = chunk
                    best_len = len(chunk)
    return best


def _fallback_sentence(page_text: str, context: str) -> list[str]:
    if not context.strip() or not page_text.strip():
        return []
    scored = [(s, _word_overlap(context, s)) for s in _sentences(page_text)]
    scored.sort(key=lambda item: item[1], reverse=True)
    if not scored or scored[0][1] < 0.55:
        return []
    return [scored[0][0]]


def _highlight_cache_key(
    chunk_id: int, context: str, question: str, page_text: str = ""
) -> str:
    page_sig = hash((len(page_text), page_text[:256], page_text[-256:]))
    return f"{chunk_id}:{hash(context)}:{hash(question)}:{page_sig}"


@app.post("/highlights")
def get_highlights(body: dict):
    chunk_id = body.get("chunk_id")
    context = (body.get("context") or "").strip()
    question = (body.get("question") or "").strip()
    if not chunk_id:
        raise HTTPException(status_code=400, detail="chunk_id is required")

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

    client_page_text = body.get("page_text")
    if client_page_text is not None:
        corpus = (client_page_text or "").strip()
    else:
        corpus = _page_text(row["document_id"], row["page"]).strip()
    cache_key = _highlight_cache_key(chunk_id, context, question, corpus)
    cached = _highlight_cache.get(cache_key)
    if cached and time.time() - cached[1] < HIGHLIGHT_CACHE_TTL:
        return {"spans": cached[0]}

    if not corpus.strip():
        _highlight_cache[cache_key] = ([], time.time())
        return {"spans": []}

    cited = context or row["content"][:500]
    page_for_prompt = corpus[:8000]
    prompt = f"""Pick 1-3 short passages to highlight in a PDF page.

Question: {question or "N/A"}
Cited claim: {cited}

Copy passages VERBATIM from the page text below.
Each passage must appear exactly in the page text.
Return ONLY passages that directly support the cited claim.
Do NOT include unrelated sections or whole paragraphs unless every sentence supports the claim.

PAGE TEXT:
{page_for_prompt}

JSON: {{"spans": ["..."]}}"""

    try:
        resp = client.chat.completions.create(
            model=HIGHLIGHT_MODEL,
            messages=[{"role": "user", "content": prompt}],
            response_format={"type": "json_object"},
            temperature=0,
            max_tokens=350,
        )
        raw = json.loads(resp.choices[0].message.content or "{}")
        spans = [s.strip() for s in raw.get("spans", []) if isinstance(s, str) and s.strip()]
    except Exception as e:
        logger.warning(f"Highlight model failed for chunk {chunk_id}: {e}")
        spans = []

    valid: list[str] = []
    for span in spans:
        snapped = _snap_to_corpus(span, corpus)
        if snapped:
            valid.append(snapped)
    if not valid:
        fallback = _fallback_sentence(corpus, cited)
        valid = [_snap_to_corpus(s, corpus) or s for s in fallback]
        valid = [s for s in valid if s and _span_in_page(s, corpus)]

    valid = valid[:3]
    _highlight_cache[cache_key] = (valid, time.time())
    return {"spans": valid}


@app.post("/chat/stream")
def chat_stream(body: dict):
    message = (body.get("message") or "").strip()
    history = body.get("history") or []
    document_ids: list[int] = []
    for d in body.get("document_ids") or []:
        try:
            document_ids.append(int(d))
        except (TypeError, ValueError):
            pass
    if not message:
        return StreamingResponse(iter(()), media_type="text/event-stream")
    retrieved = retrieve(message, document_ids=document_ids or None)

    pinned_names: list[str] | None = None
    if document_ids:
        placeholders = ",".join("?" * len(document_ids))
        pinned_rows = db.execute(
            f"SELECT filename FROM documents WHERE id IN ({placeholders})",
            document_ids,
        ).fetchall()
        pinned_names = [r["filename"] for r in pinned_rows] or None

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
                messages=build_messages(history, message, retrieved, pinned=pinned_names),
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
