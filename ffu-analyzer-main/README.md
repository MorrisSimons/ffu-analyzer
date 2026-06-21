# FFU Analyzer

Cited Q&A over Swedish construction tender documents (förfrågningsunderlag).


- https://cursor.com/dashboard/shared-canvases?shareId=canvas-sf62ms2QyiSyuUE9xKH0Iv-T

## What I built

Contractors submitting bids on Swedish construction tenders receive packages of 30+ PDFs. They spend hours manually finding deadlines, requirements, and risks before they can price anything.

This tool reads the entire FFU package and answers questions through a cited chat: every AI claim links to its source document and page, because contractors cannot submit bids on information they can't verify.

**Core loop:** ask a question → get a cited answer → click a citation → PDF opens at the exact page.

## Why I chose this

I prioritized **trust and verifiable answers** over backend breadth.

- **Source linking first.** Better RAG makes answers slightly more accurate, but an unverifiable answer is worthless regardless of accuracy. Trust is the product.
- **Hybrid search (vector + BM25)** because Swedish tender docs rely on exact codes (`AFB.31`, `CEC.42`, `AMA BCB.11`) that pure embeddings blur. Implemented with SQLite FTS5 + Reciprocal Rank Fusion — no extra services.
- **PDF and Excel (`.xlsx`).** The bid form (Anbudsformulär) and FSA table are real spreadsheets, so each worksheet is flattened to searchable text and indexed alongside the PDFs. A citation maps to its worksheet, and clicking it opens the sheet rendered as a table with the cited row highlighted.
- **Cut:** evaluation harness, auth, vision/OCR, full revision hierarchy in retrieval (prompt-only for now).

## Known limitations

- **KFU revision hierarchy** is enforced in the system prompt, not in retrieval ranking. A scope answer can still pull from an original doc instead of KFU 1/2 if the revision chunk doesn't rank highly enough.
- **Quantity tables** in `10.x` mängdbeskrivningar are extracted as flattened text; precise row/column lookups are unreliable.
- **Image-based forms** (some KFU pages) extract poorly — there is no OCR step. LlamaParse reads the text layer only, so image-only pages yield little usable text.
- **Memory per query:** all embeddings are loaded into memory on each chat call. Fine at demo scale (~700 chunks).

## What's next

- **Proactive risk digest** after indexing: automatically flag conflicting revision dates, ambiguous scope boundaries, and unusual liability clauses — not in response to a question, but something the AI noticed on its own.
- **Document hierarchy in retrieval:** boost or filter KFU documents over superseded originals at the chunk level, not just in the prompt.
- **Incremental FTS maintenance** instead of full rebuild on each write (matters at scale).
- **Cell-precise table extraction** for the wide quantity sheets: Excel rows are indexed as flattened text today, so totals and exact row/column lookups in the 100+ column `Handling 10.1` sheet are still approximate.

## Requirements

- Python 3.12+
- Node 18+ (22+ tested)
- OpenAI API key
- LlamaCloud API key (for PDF extraction via LlamaParse)

## Setup

1. Copy the env template and add your keys (never commit `.env`):

```bash
cp .env.example .env
```

Required variables:

```env
OPENAI_API_KEY=your-openai-key-here
LLAMA_CLOUD_API_KEY=your-llama-cloud-key-here
```

See `.env.example` for optional model overrides.

**If `.env` was ever committed or shared, rotate both keys immediately** at [OpenAI](https://platform.openai.com/api-keys) and [LlamaCloud](https://cloud.llamaindex.ai/).

2. Place FFU documents (PDF and/or `.xlsx`) in `backend/data/` (or use the pre-built `backend/ffu.db` if included).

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

Ship `backend/ffu.db`, `backend/data/`, and `backend/data_tagged/` with the app so evaluators don't wait on embedding or date tagging.

Example with Docker:

```bash
docker build -t ffu-analyzer .
docker run -p 8000:8000 \
  -e OPENAI_API_KEY=... \
  -e LLAMA_CLOUD_API_KEY=... \
  ffu-analyzer
```

Serve the frontend `dist/` behind the same host (or set `BACKEND_URL` when building). The Vite dev proxy maps `/api` → backend.

## Railway

The app uses **SQLite + FTS5** (not Postgres). On Railway, persistence is a **volume** at `/data`, not a managed database service. Migrating to Railway Postgres would require rewriting search (FTS5 → pgvector/full-text).

1. Deploy from `ffu-analyzer-main/` (include the pre-built index):

```bash
railway up --no-gitignore --detach -m "Deploy FFU Analyzer"
```

`--no-gitignore` is required so `backend/ffu.db`, `backend/data/`, and `backend/data_tagged/` are uploaded (they are gitignored locally). Without `data_tagged/`, the Timeline tab will show "No tagged dates found" even when documents are indexed.

2. In the Railway dashboard, set service variables:
   - `OPENAI_API_KEY`
   - `LLAMA_CLOUD_API_KEY`
   - `SITE_PASSWORD` (optional — gates the demo with a shared password; omit locally to skip login)
   - `PERSIST_DIR=/data` (already set if you used the volume below)

3. Attach a volume mounted at `/data` so uploads and the DB survive redeploys.

4. Generate a public domain: `railway domain`

Project created in this session: [ffu-analyzer-main](https://railway.com/project/578323c4-17f3-45f6-8b3d-bcd5c1f0238d) → `https://ffu-analyzer-main-production.up.railway.app` (needs API keys + redeploy with `--no-gitignore` to be fully live).

## Architecture (brief)

```
PDF   → LlamaParse (markdown, one node per page) ┐
xlsx  → openpyxl (per-worksheet text)            ┴→ chunks → embeddings + FTS5 index
Query → hybrid retrieve (cosine + BM25, RRF) → top-K chunks → gpt-4o → streamed answer + citations
```
