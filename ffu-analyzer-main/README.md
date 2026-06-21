# FFU Analyzer

Cited Q&A over Swedish construction tender documents (förfrågningsunderlag).

## What I built

Contractors submitting bids on Swedish construction tenders receive packages of 30+ PDFs. They spend hours manually finding deadlines, requirements, and risks before they can price anything.

This tool reads the entire FFU package and **surfaces what matters before you ask a single question** — deadline, contracting authority, scope, and key risks in a summary panel on load. Follow-up questions go through a cited chat: every AI claim links to its source document and page, because contractors cannot submit bids on information they can't verify.

**Core loop:** open app → see key info → ask a question → click a citation → PDF opens at the exact page.

## Why I chose this

I prioritized **trust and the AI-native briefing moment** over backend breadth.

- **Source linking first.** Better RAG makes answers slightly more accurate, but an unverifiable answer is worthless regardless of accuracy. Trust is the product.
- **Proactive extraction over more chat features.** The info panel is the differentiator — the AI reads first, the human verifies and decides.
- **Hybrid search (vector + BM25)** because Swedish tender docs rely on exact codes (`AFB.31`, `CEC.42`, `AMA BCB.11`) that pure embeddings blur. Implemented with SQLite FTS5 + Reciprocal Rank Fusion — no extra services.
- **Cut:** evaluation harness, auth, xlsx indexing, vision/OCR, full revision hierarchy in retrieval (prompt-only for now).

## Known limitations

- **KFU revision hierarchy** is enforced in the system prompt, not in retrieval ranking. A scope answer can still pull from an original doc instead of KFU 1/2 if the revision chunk doesn't rank highly enough.
- **Quantity tables** in `10.x` mängdbeskrivningar are extracted as flattened text; precise row/column lookups are unreliable.
- **Image-based forms** (some KFU pages) depend on pymupdf picture-text fallback.
- **Memory per query:** all embeddings are loaded into memory on each chat call. Fine at demo scale (~700 chunks).

## What's next

- **Proactive risk digest** after indexing: automatically flag conflicting revision dates, ambiguous scope boundaries, and unusual liability clauses — not in response to a question, but something the AI noticed on its own.
- **Document hierarchy in retrieval:** boost or filter KFU documents over superseded originals at the chunk level, not just in the prompt.
- **Incremental FTS maintenance** instead of full rebuild on each write (matters at scale).
- **Table-aware extraction** (pdfplumber) for quantity documents and bid forms (`.xlsx`).

## Requirements

- Python 3.12+
- Node 18+ (22+ tested)
- OpenAI API key

## Setup

1. Create `.env` in the project root:

```env
OPENAI_API_KEY=your-key-here
# optional (defaults match pre-built ffu.db):
# CHAT_MODEL=gpt-4o
# EMBED_MODEL=text-embedding-3-small
# EMBED_DIM=1536
```

2. Place FFU PDFs in `backend/data/` (or use the pre-built `backend/ffu.db` if included).

3. Backend:

```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8000
```

4. Frontend (separate terminal):

```bash
cd frontend
npm install
npm run dev
```

5. Open http://localhost:5173

If `backend/ffu.db` is pre-populated, the app works immediately — no indexing wait. Otherwise upload PDFs via the Documents panel or run:

```bash
curl -X POST http://127.0.0.1:8000/process
```

## Deploy

Ship `backend/ffu.db` and `backend/data/` with the app so evaluators don't wait on embedding.

Example with Docker:

```bash
docker build -t ffu-analyzer .
docker run -p 8000:8000 -e OPENAI_API_KEY=... ffu-analyzer
```

Serve the frontend `dist/` behind the same host (or set `BACKEND_URL` when building). The Vite dev proxy maps `/api` → backend.

## Architecture (brief)

```
PDF → pymupdf4llm → chunks → embeddings + FTS5 index
Query → hybrid retrieve (cosine + BM25, RRF) → top-K chunks → gpt-4o → streamed answer + citations
GET /extract → targeted retrievals → structured summary (cached in SQLite)
```
