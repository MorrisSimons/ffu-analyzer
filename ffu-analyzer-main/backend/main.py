import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import threading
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
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from openai import APIConnectionError, APITimeoutError, OpenAI, RateLimitError
from pydantic import BaseModel
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger(__name__)

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


def _require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(
            f"{name} is not set. Copy .env.example to .env in the project root and add your API keys."
        )
    return value


SITE_PASSWORD = os.environ.get("SITE_PASSWORD", "").strip()
AUTH_COOKIE = "ffu_auth"
AUTH_COOKIE_MAX_AGE = 30 * 24 * 3600
LOGIN_MAX_ATTEMPTS = int(os.environ.get("LOGIN_MAX_ATTEMPTS", "5"))
LOGIN_WINDOW_SECONDS = int(os.environ.get("LOGIN_WINDOW_SECONDS", "60"))

CHAT_MODEL = os.environ.get("CHAT_MODEL", "gpt-5.5")
HIGHLIGHT_MODEL = os.environ.get("HIGHLIGHT_MODEL", "gpt-5.4-mini")
# EMBED_MODEL must match the vectors baked into ffu.db — do NOT bump without re-embedding.
EMBED_MODEL = os.environ.get("EMBED_MODEL", "text-embedding-3-small")
REASONING_EFFORT = os.environ.get("REASONING_EFFORT", "low")
MAX_CHUNK_CHARS = 2000
TOP_K = 10
W_DENSE = 1.0  # vector channel weight in RRF fusion
W_KEYWORD = 1.5  # boost BM25 so exact codes (AFB.31, AMA BCB.11) surface

PDF_MEDIA_TYPE = "application/pdf"
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# openpyxl reads the modern OOXML formats; legacy binary .xls is not supported.
EXCEL_SUFFIXES = {".xlsx", ".xlsm"}
SUPPORTED_SUFFIXES = {".pdf", *EXCEL_SUFFIXES}
# Caps so a huge quantity sheet still renders quickly in the viewer.
EXCEL_VIEWER_MAX_ROWS = 600
EXCEL_VIEWER_MAX_COLS = 40

client = OpenAI(api_key=_require_env("OPENAI_API_KEY"))


def _is_reasoning_model(model: str) -> bool:
    """GPT-5 and o-series are reasoning models with a different param contract."""
    return model.lower().startswith(("gpt-5", "o1", "o3", "o4"))


def chat_completion(*, model: str, messages: list, max_tokens: int | None = None,
                    temperature: float | None = None, **kwargs):
    """Call chat.completions, adapting params for reasoning vs. classic models.

    Reasoning models (gpt-5*, o*) reject ``temperature`` and ``max_tokens``: they
    take ``max_completion_tokens`` plus an optional ``reasoning_effort``, and the
    token budget must leave headroom for hidden reasoning tokens. Classic models
    (gpt-4o, gpt-4.1) keep using ``temperature``/``max_tokens`` unchanged.
    """
    if _is_reasoning_model(model):
        if max_tokens is not None:
            # Reasoning tokens count against the budget, so give the output room.
            kwargs["max_completion_tokens"] = max(max_tokens, 2000)
        if model.lower().startswith("gpt-5"):
            kwargs.setdefault("reasoning_effort", REASONING_EFFORT)
    else:
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        if temperature is not None:
            kwargs["temperature"] = temperature
    return client.chat.completions.create(model=model, messages=messages, **kwargs)


class ThreadSafeConnection:
    """Serialize SQLite access across concurrent FastAPI requests."""

    def __init__(self, path: Path) -> None:
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row

    def execute(self, *args, **kwargs):
        with self._lock:
            return self._conn.execute(*args, **kwargs)

    def executescript(self, script: str) -> None:
        with self._lock:
            self._conn.executescript(script)

    def commit(self) -> None:
        with self._lock:
            self._conn.commit()

    def rollback(self) -> None:
        with self._lock:
            self._conn.rollback()


def _resolve_storage_paths() -> tuple[Path, Path, Path]:
    backend_dir = Path(__file__).resolve().parent
    persist_root = os.environ.get("PERSIST_DIR", "").strip()
    if persist_root:
        root = Path(persist_root)
        root.mkdir(parents=True, exist_ok=True)
        resolved_data = root / "data"
        resolved_db = root / "ffu.db"
        resolved_tagged = root / "data_tagged"
        seed_db = backend_dir / "ffu.db"
        seed_data = backend_dir / "data"
        seed_tagged = backend_dir / "data_tagged"
        if not resolved_db.exists() and seed_db.exists():
            shutil.copy2(seed_db, resolved_db)
        if seed_data.is_dir():
            resolved_data.mkdir(parents=True, exist_ok=True)
            for src in seed_data.rglob("*"):
                if not src.is_file():
                    continue
                dest = resolved_data / src.relative_to(seed_data)
                if not dest.exists():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dest)
        if seed_tagged.is_dir():
            resolved_tagged.mkdir(parents=True, exist_ok=True)
            for src in seed_tagged.rglob("*"):
                if not src.is_file():
                    continue
                dest = resolved_tagged / src.relative_to(seed_tagged)
                if not dest.exists():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dest)
        return resolved_data, resolved_db, resolved_tagged
    return backend_dir / "data", backend_dir / "ffu.db", backend_dir / "data_tagged"


data_dir, db_path, tagged_dir = _resolve_storage_paths()
db = ThreadSafeConnection(db_path)


def _resolved_embed_dim() -> int:
    """Match query vectors to the dimension stored in ffu.db (1536 for pre-built index)."""
    row = db.execute(
        "SELECT length(embedding) AS n FROM chunks WHERE embedding IS NOT NULL LIMIT 1"
    ).fetchone()
    if row and row["n"]:
        return row["n"] // 4
    return int(os.environ.get("EMBED_DIM", "1536"))


EMBED_DIM = _resolved_embed_dim()

_chunk_matrix_cache: tuple[np.ndarray, list[sqlite3.Row]] | None = None
_chunk_matrix_db_mtime: float | None = None
_excel_workbook_cache: dict[str, tuple[float, dict]] = {}


def _invalidate_chunk_matrix_cache() -> None:
    global _chunk_matrix_cache, _chunk_matrix_db_mtime
    _chunk_matrix_cache = None
    _chunk_matrix_db_mtime = None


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


def _auth_required() -> bool:
    return bool(SITE_PASSWORD)


def _auth_cookie_value(password: str) -> str:
    return hmac.new(password.encode(), b"ffu-authenticated", hashlib.sha256).hexdigest()


def _valid_auth_cookie(request: Request) -> bool:
    if not _auth_required():
        return True
    cookie = request.cookies.get(AUTH_COOKIE, "")
    expected = _auth_cookie_value(SITE_PASSWORD)
    return hmac.compare_digest(cookie, expected)


def _set_auth_cookie(response: Response, request: Request) -> None:
    response.set_cookie(
        AUTH_COOKIE,
        _auth_cookie_value(SITE_PASSWORD),
        max_age=AUTH_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=request.url.scheme == "https",
    )


def _is_public_path(path: str, method: str) -> bool:
    if path == "/status":
        return True
    if path.startswith("/auth/"):
        return True
    if method == "GET" and path in ("/", "/index.html"):
        return True
    if path.startswith("/assets/"):
        return True
    return False


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not _auth_required():
            return await call_next(request)
        if _is_public_path(request.url.path, request.method):
            return await call_next(request)
        if _valid_auth_cookie(request):
            return await call_next(request)
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)


app.add_middleware(AuthMiddleware)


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
    """Return per-page markdown text for a PDF using LlamaParse (one entry per page)."""
    _require_env("LLAMA_CLOUD_API_KEY")
    parser = LlamaParse(
        result_type="markdown",
        verbose=True,
        use_vendor_multimodal_model=True,
        vendor_multimodal_model_name="openai-gpt-4o",
    )
    documents = parser.load_data(str(pdf_path))
    return [doc.text for doc in documents]


# Excel formula error sentinels. Kept verbatim in cell text (so a broken total
# stays visible/searchable) but tracked during extraction so we can log them.
_EXCEL_ERROR_VALUES = {
    "#VALUE!", "#REF!", "#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#SPILL!",
}


def _excel_cell_text(value: object) -> str:
    """Normalize one spreadsheet cell to clean single-line text ('' only for blanks).

    Excel error values (#REF!, #VALUE!, ...) are preserved verbatim instead of
    being blanked, so a broken formula stays visible in the viewer and
    searchable in the index rather than silently disappearing.
    """
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def _sheet_rows(ws) -> list[list[str]]:
    """Non-empty rows of a worksheet with trailing blank cells trimmed off."""
    rows: list[list[str]] = []
    for raw in ws.iter_rows(values_only=True):
        cells = [_excel_cell_text(v) for v in raw]
        while cells and not cells[-1]:
            cells.pop()
        if any(cells):
            rows.append(cells)
    return rows


def extract_xlsx_pages(path: Path) -> list[str]:
    """Return one text block per worksheet (sheet index == citation 'page').

    Each non-empty row is flattened to a pipe-delimited line with interior blank
    cells preserved, so values stay positionally aligned with their header
    (e.g. ``Kod |  | Text | ... | a'-pris``); only trailing blanks are trimmed
    (in `_sheet_rows`). Worksheet order is preserved 1:1, so page N always maps
    to sheet N — the Excel viewer renders the same ordering.
    """
    from openpyxl import load_workbook

    wb = load_workbook(path, data_only=True, read_only=True)
    try:
        pages: list[str] = []
        for ws in wb.worksheets:
            lines = [f"Blad: {ws.title}"]
            errors: set[str] = set()
            for cells in _sheet_rows(ws):
                errors.update(c for c in cells if c in _EXCEL_ERROR_VALUES)
                lines.append(" | ".join(cells))
            if errors:
                logger.warning(
                    f"{path.name} · sheet {ws.title!r} contains Excel error "
                    f"value(s) {sorted(errors)}; kept verbatim in the index"
                )
            # An empty string yields no chunks but keeps page numbers aligned.
            pages.append("\n".join(lines) if len(lines) > 1 else "")
        return pages
    finally:
        wb.close()


def extract_document_pages(path: Path) -> list[str]:
    """Dispatch text extraction by file type: spreadsheets vs PDFs."""
    if path.suffix.lower() in EXCEL_SUFFIXES:
        return extract_xlsx_pages(path)
    return extract_pages(path)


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
) -> tuple[list[tuple[str, int]], list[tuple[int, int, int, str]], list[str]]:
    """Extract and split a list of source files (PDF/Excel) without touching the DB.

    Returns (docs_meta, chunk_refs, failed) where docs_meta is
    [(filename, page_count)], chunk_refs is [(doc_idx, page, chunk_index, content)]
    with doc_idx an index into docs_meta, and failed lists filenames that could
    not be extracted. For spreadsheets a "page" is a worksheet.
    """
    extracted: list[tuple[Path, list[str]]] = []
    failed: list[str] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(extract_document_pages, p): p for p in paths}
        for fut in as_completed(futures):
            path = futures[fut]
            try:
                pages = fut.result()
                extracted.append((path, pages))
                logger.info(f"Extracted {path.name} ({len(pages)} pages)")
            except Exception as e:
                logger.warning(f"Failed to extract {path.name}: {e}")
                failed.append(path.name)

    extracted.sort(key=lambda x: x[0].name)

    docs_meta: list[tuple[str, int]] = []
    chunk_refs: list[tuple[int, int, int, str]] = []
    for doc_idx, (path, pages) in enumerate(extracted):
        docs_meta.append((path.name, len(pages)))
        for page_idx, page_text in enumerate(pages, start=1):
            for chunk_idx, chunk in enumerate(split_page(page_text)):
                chunk_refs.append((doc_idx, page_idx, chunk_idx, chunk))
    return docs_meta, chunk_refs, failed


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
        _invalidate_chunk_matrix_cache()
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

    paths = sorted(
        p for p in data_dir.rglob("*")
        if p.is_file() and p.suffix.lower() in SUPPORTED_SUFFIXES
    )
    if not paths:
        return {
            "status": "error",
            "message": "No PDF or Excel files found in backend/data/",
            "count": 0,
        }

    docs_meta, chunk_refs, failed = extract_and_chunk(paths)
    if not chunk_refs:
        return {
            "status": "error",
            "message": "No text chunks produced from documents",
            "count": 0,
            "failed": failed,
        }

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

    return {
        "status": "ok",
        "documents": len(docs_meta),
        "chunks": len(chunk_refs),
        "failed": failed,
    }


@app.post("/upload")
def upload(files: list[UploadFile] = File(...)):
    """Accept dropped/selected PDFs and Excel files, save them, and index them.

    Additive: uploaded files are added to the existing index (re-uploading a file
    with the same name refreshes just that document).
    """
    logger.info(f"Upload received: {len(files)} file(s)")
    data_dir.mkdir(parents=True, exist_ok=True)

    saved: list[Path] = []
    for f in files:
        name = Path(f.filename or "").name
        if Path(name).suffix.lower() not in SUPPORTED_SUFFIXES:
            logger.warning(f"Skipping unsupported upload: {name!r}")
            continue
        content = f.file.read()
        if not content:
            continue
        dest = data_dir / name
        dest.write_bytes(content)
        saved.append(dest)
        logger.info(f"Saved {name} ({len(content)} bytes)")

    if not saved:
        return {
            "status": "error",
            "message": "No valid PDF or Excel files were uploaded.",
        }

    docs_meta, chunk_refs, failed = extract_and_chunk(saved)
    if not chunk_refs:
        return {
            "status": "error",
            "message": "No text could be extracted from the uploaded files.",
            "failed": failed,
        }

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

    return {
        "status": "ok",
        "documents": len(docs_meta),
        "chunks": len(chunk_refs),
        "failed": failed,
    }


def load_chunk_matrix() -> tuple[np.ndarray, list[sqlite3.Row]]:
    global _chunk_matrix_cache, _chunk_matrix_db_mtime
    try:
        db_mtime = db_path.stat().st_mtime
    except OSError:
        db_mtime = None
    if (
        _chunk_matrix_cache is not None
        and _chunk_matrix_db_mtime is not None
        and db_mtime == _chunk_matrix_db_mtime
    ):
        return _chunk_matrix_cache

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
        _chunk_matrix_cache = (np.zeros((0, EMBED_DIM), dtype=np.float32), [])
        _chunk_matrix_db_mtime = db_mtime
        return _chunk_matrix_cache
    matrix = np.stack(
        [np.frombuffer(r["embedding"], dtype=np.float32) for r in rows]
    )
    _chunk_matrix_cache = (matrix, rows)
    _chunk_matrix_db_mtime = db_mtime
    return _chunk_matrix_cache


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
        raise HTTPException(status_code=404, detail="File missing on disk")
    media_type = (
        XLSX_MEDIA_TYPE if path.suffix.lower() in EXCEL_SUFFIXES else PDF_MEDIA_TYPE
    )
    return FileResponse(path, media_type=media_type, filename=row["filename"])


@app.get("/documents/{doc_id}/excel")
def document_excel(doc_id: int):
    """Render each worksheet to a trimmed 2-D grid for the spreadsheet viewer.

    Sheet order matches extraction, so ``page`` here is the citation page number.
    Blank rows/columns are dropped and the grid is capped so a 100+ column
    quantity table stays responsive in the browser.
    """
    row = db.execute("SELECT filename FROM documents WHERE id = ?", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Document not found")
    path = data_dir / row["filename"]
    if path.suffix.lower() not in EXCEL_SUFFIXES:
        raise HTTPException(status_code=400, detail="Document is not a spreadsheet")
    if not path.exists():
        raise HTTPException(status_code=404, detail="File missing on disk")

    try:
        mtime = path.stat().st_mtime
    except OSError as e:
        raise HTTPException(status_code=404, detail="File missing on disk") from e

    cache_key = str(path)
    cached = _excel_workbook_cache.get(cache_key)
    if cached and cached[0] == mtime:
        return cached[1]

    from openpyxl import load_workbook

    try:
        wb = load_workbook(path, data_only=True, read_only=True)
        try:
            sheets = []
            for idx, ws in enumerate(wb.worksheets, start=1):
                rows = _sheet_rows(ws)
                truncated = len(rows) > EXCEL_VIEWER_MAX_ROWS or any(
                    len(r) > EXCEL_VIEWER_MAX_COLS for r in rows
                )
                rows = rows[:EXCEL_VIEWER_MAX_ROWS]
                width = min(EXCEL_VIEWER_MAX_COLS, max((len(r) for r in rows), default=0))
                grid = [[r[c] if c < len(r) else "" for c in range(width)] for r in rows]
                sheets.append(
                    {"name": ws.title, "page": idx, "rows": grid, "truncated": truncated}
                )
            payload = {"filename": row["filename"], "sheets": sheets}
        finally:
            wb.close()
    except Exception as e:
        logger.exception(f"Failed to parse spreadsheet {path.name}: {e}")
        raise HTTPException(status_code=500, detail="Could not read spreadsheet") from e

    _excel_workbook_cache[cache_key] = (mtime, payload)
    return payload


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


# --- Document references (drawings / standards a document points at) -----------
# The same regex extraction that powers ffu/build_graph_data.py, surfaced per
# document so the viewer can list "this spec mentions these drawings → jump to the
# page". ref_patterns.json is the shared source of truth; we keep only the high
# signal reference types. A missing patterns file degrades to an empty list.
REFERENCE_KINDS = {
    "DOC_NUMBER_FULL": "drawing",
    "DOC_SUFFIX_CODE": "drawing",
    "FORKLARING_SE": "drawing",
    "SE": "drawing",
    "ENL": "drawing",
    "STANDARD": "standard",
}
REFERENCE_KIND_ORDER = {"drawing": 0, "standard": 1}


def _load_reference_patterns() -> list[tuple[str, re.Pattern[str], int]]:
    """(kind, compiled_regex, capture_group) for the reference types we surface.

    Prefers a backend-local ``ref_patterns.json`` (so the feature ships with a
    Docker image), then falls back to the repo's ``ffu/ref_patterns.json``.
    """
    candidates = [
        Path(__file__).with_name("ref_patterns.json"),
        Path(__file__).resolve().parents[2] / "ffu" / "ref_patterns.json",
    ]
    path = next((p for p in candidates if p.exists()), None)
    if path is None:
        logger.warning("ref_patterns.json not found; /references returns nothing")
        return []
    try:
        cfg = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as e:
        logger.warning(f"Could not load reference patterns from {path}: {e}")
        return []
    out: list[tuple[str, re.Pattern[str], int]] = []
    for rt in cfg.get("ref_types", []):
        kind = REFERENCE_KINDS.get(rt.get("name"))
        if not kind:
            continue
        try:
            out.append((kind, re.compile(rt["regex"]), int(rt.get("capture_group", 0))))
        except re.error as e:
            logger.warning(f"Skipping bad reference regex {rt.get('name')}: {e}")
    return out


_REFERENCE_PATTERNS = _load_reference_patterns()


@app.get("/documents/{doc_id}/references")
def document_references(doc_id: int):
    """Drawing/standard codes a document mentions, with the pages they appear on.

    A pure regex pass over the document's indexed chunks — no LLM, no stored state.
    ``references`` is sorted drawings-first, then by first page, then code; each item
    is ``{code, kind, pages}`` so the viewer can jump straight to the cited page.
    """
    doc = db.execute(
        "SELECT id, filename FROM documents WHERE id = ?", (doc_id,)
    ).fetchone()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    rows = db.execute(
        "SELECT page, content FROM chunks WHERE document_id = ? "
        "ORDER BY page, chunk_index",
        (doc_id,),
    ).fetchall()

    # code -> {kind, pages set}; first match wins the kind (formats don't overlap).
    found: dict[str, dict] = {}
    for r in rows:
        page = int(r["page"])
        text = r["content"] or ""
        for kind, rx, grp in _REFERENCE_PATTERNS:
            for m in rx.finditer(text):
                code = (m.group(grp) if grp else m.group(0)).strip()
                if not code:
                    continue
                entry = found.get(code)
                if entry is None:
                    found[code] = {"kind": kind, "pages": {page}}
                else:
                    entry["pages"].add(page)

    references = [
        {"code": code, "kind": e["kind"], "pages": sorted(e["pages"])}
        for code, e in found.items()
    ]
    references.sort(
        key=lambda x: (REFERENCE_KIND_ORDER.get(x["kind"], 9), x["pages"][0], x["code"])
    )
    return {
        "document_id": doc["id"],
        "filename": doc["filename"],
        "references": references,
        "total": len(references),
    }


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


# Min cosine similarity (text-embedding-3-small) for the fallback to trust a
# page sentence as supporting the cited claim. Below this we highlight nothing
# rather than risk pointing at unrelated text.
HIGHLIGHT_FALLBACK_MIN_SIM = float(os.environ.get("HIGHLIGHT_FALLBACK_MIN_SIM", "0.55"))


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
    """Pick the page sentence most semantically similar to the cited claim.

    Runs only when the model's verbatim spans fail to snap to the page. Embeds
    the claim and candidate sentences in one batched call and ranks by cosine
    similarity, so paraphrases match without a hand-tuned stop-word list.
    """
    context = context.strip()
    if not context or not page_text.strip():
        return []
    sentences = _sentences(page_text)
    if not sentences:
        return []
    try:
        vectors = embed_batch([context, *sentences])
    except Exception as e:
        logger.warning(f"Highlight fallback embedding failed: {e}")
        return []
    # Vectors are L2-normalized, so the dot product is cosine similarity.
    scores = vectors[1:] @ vectors[0]
    best = int(np.argmax(scores))
    if scores[best] < HIGHLIGHT_FALLBACK_MIN_SIM:
        return []
    return [sentences[best]]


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

    if not corpus.strip():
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
        resp = chat_completion(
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
            stream = chat_completion(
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


# --- Timeline -----------------------------------------------------------------

# The vision tagger (backend/embed_date_metadata.py) reads every page image and
# writes the important dates into each PDF's metadata. The tagged copies live in
# ``data_tagged/``; /timeline just collects what was embedded.

_VALID_TAGS = {"Beslut", "Deadline", "Start", "Utredning", "Anbud", "Övrigt"}

@app.get("/timeline")
def get_timeline():
    """Return important project dates, read from each PDF's embedded metadata.

    The vision tagger (``backend/embed_date_metadata.py``) stores dates in the
    ``/FFU_ImportantDates`` key of the tagged PDFs in ``data_tagged/``. This
    endpoint just collects them across all known documents — no extraction at
    request time. Each event is ``{tag, name, date, page, document_id, filename}``
    with an ISO ``date``; the frontend sorts and groups them.
    """
    from pypdf import PdfReader

    rows = db.execute("SELECT id, filename FROM documents ORDER BY filename").fetchall()
    events: list[dict] = []
    # The same date often appears in several documents (e.g. geotechnical readings
    # repeated in the PM and the mängdbeskrivning); show each once.
    seen: set[tuple[str, str]] = set()
    for doc_id, filename in ((r["id"], r["filename"]) for r in rows):
        pdf_path = tagged_dir / filename
        if not pdf_path.exists():
            continue
        try:
            meta = PdfReader(str(pdf_path)).metadata or {}
            items = json.loads(meta.get("/FFU_ImportantDates") or "[]")
        except Exception as e:
            logger.warning(f"Timeline metadata read failed for {filename}: {e}")
            continue

        for it in items:
            if not isinstance(it, dict):
                continue
            date = str(it.get("date") or "").strip()
            name = str(it.get("name") or "").strip()
            if not date or not name:
                continue
            key = (date, name.lower())
            if key in seen:
                continue
            seen.add(key)
            page = it.get("page")
            try:
                page = int(page) if page is not None else None
            except (TypeError, ValueError):
                page = None
            tag = it.get("tag")
            events.append(
                {
                    "date": date,
                    "name": name,
                    "tag": tag if tag in _VALID_TAGS else "Övrigt",
                    "page": page,
                    "document_id": doc_id,
                    "filename": filename,
                }
            )
    return events


class LoginBody(BaseModel):
    password: str


@app.get("/auth/session")
def auth_session(request: Request):
    required = _auth_required()
    authenticated = not required or _valid_auth_cookie(request)
    return {"authenticated": authenticated, "required": required}


# In-memory per-IP login throttle. A single container at demo scale needs no
# external store; state resets on restart, which is fine for a shared gate.
_login_attempts: dict[str, list[float]] = {}
_login_attempts_lock = threading.Lock()


def _client_ip(request: Request) -> str:
    """Best-effort client IP, honoring Railway's X-Forwarded-For proxy header."""
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _login_blocked_for(ip: str) -> int:
    """Seconds the IP must wait before another attempt, or 0 if allowed now."""
    now = time.monotonic()
    with _login_attempts_lock:
        hits = [t for t in _login_attempts.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
        _login_attempts[ip] = hits
        if len(hits) >= LOGIN_MAX_ATTEMPTS:
            return max(1, int(LOGIN_WINDOW_SECONDS - (now - hits[0])))
    return 0


def _record_login_failure(ip: str) -> None:
    now = time.monotonic()
    with _login_attempts_lock:
        hits = [t for t in _login_attempts.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
        hits.append(now)
        _login_attempts[ip] = hits
        if len(_login_attempts) > 2048:  # opportunistic sweep of stale IPs
            stale = [
                k
                for k, v in _login_attempts.items()
                if not v or now - v[-1] >= LOGIN_WINDOW_SECONDS
            ]
            for k in stale:
                _login_attempts.pop(k, None)


def _clear_login_failures(ip: str) -> None:
    with _login_attempts_lock:
        _login_attempts.pop(ip, None)


@app.post("/auth/login")
def auth_login(body: LoginBody, request: Request):
    if not _auth_required():
        return {"ok": True}
    ip = _client_ip(request)
    retry_after = _login_blocked_for(ip)
    if retry_after:
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Wait a moment and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    if not secrets.compare_digest(body.password, SITE_PASSWORD):
        _record_login_failure(ip)
        raise HTTPException(status_code=401, detail="Invalid password")
    _clear_login_failures(ip)
    response = JSONResponse({"ok": True})
    _set_auth_cookie(response, request)
    return response


@app.get("/status")
def status():
    docs = db.execute("SELECT COUNT(*) AS n FROM documents").fetchone()["n"]
    chunks = db.execute("SELECT COUNT(*) AS n FROM chunks").fetchone()["n"]
    return {"documents": docs, "chunks": chunks}


_frontend_dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if _frontend_dist.is_dir():
    app.mount("/", StaticFiles(directory=_frontend_dist, html=True), name="frontend")
