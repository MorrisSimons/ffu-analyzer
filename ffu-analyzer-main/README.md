# FFU Analyzer

Cited Q&A over Swedish construction tender packages. Every answer links to a source page.

**Live:** `https://ffu-analyzer-main-production.up.railway.app/`  
**Repo:** https://github.com/MorrisSimons/ffu-analyzer

---

## What I built

Base app gave me: streaming chat, PDF viewer, citation cards. I shipped on top:

**Retrieval**
- Hybrid search — dense vector + BM25 via SQLite FTS5, fused with Reciprocal Rank Fusion. Pure embeddings blur `AFB.31`, `AMA BCB.11` etc. BM25 doesn't. Weighted 1.5× keyword / 1.0× dense. Tunable constants in `main.py`.
- @-mention scoping — `@filename` in chat pins retrieval to specific docs only.
- TOP_K bumped 6 → 10, chat model bumped gpt-4o-mini → gpt-5.5 (reasoning, `REASONING_EFFORT=low`). Embeddings stay on `text-embedding-3-small` so the pre-built `ffu.db` vectors remain valid.

**Trust / UI**
- PDF highlighting — citations snap to the exact passage. GPT-5.4-mini extracts 1–3 spans per page; falls back to semantic similarity if exact match fails. Cached (TTL 1h).
- Inline `[1]` `[2]` citation clicks open PDF at the cited page.
- Key Info panel — on load, runs targeted retrievals and surfaces deadline, authority, scope, risks as structured cards. Each row is a link.

**Coverage**
- Excel ingestion + viewer — Anbudsformulär and FSA tables are `.xlsx`, not PDFs. Each worksheet indexed as a "page", rendered as a grid. The bid form was completely unsearchable before.
- Timeline — vision model reads page images for dates. Tags: Anbud, Beslut, Start, Besiktning, Utredning, Övrigt. Filter chips default off for Övrigt/Utredning (noisy). Click any event → jump to page.
- Cross-references panel — regex extraction of drawing codes + standards per document.

**Infrastructure**
- Upload ingestion — drag-drop PDF/xlsx, additive per-file re-index. Failed re-index no longer wipes the working index (extract + embed first, swap in one transaction).
- Demo auth — shared password gate, rate-limited (5 attempts / 60s), HMAC cookie. (a bit weak i know)
- Dockerfile — single container, API + static frontend, SQLite on `/data` volume.

---

## Why

Trust over accuracy. An unverifiable answer is worthless regardless of how correct it is.

- Hybrid search because Swedish FFU docs are code-heavy — embeddings smear `CEC.42` into nearby concepts; BM25 treats it as a token.
- Highlighting because clicking a citation and landing on the exact line is the whole point.
- Excel because the Anbudsformulär is how contractors price the job — leaving it unsearchable was the biggest gap in the base app.
- Bump up model on both embedding and model because we care about more quality and this is the simplest fastest way
- I change to llama parse: some what better and handling more complex pdfs
- I added a vision model that goes through new documents adds timeline meta data to the pdfs that the timeline feature can then view, (why save it here: if we want to export the files to another use they can load the same timeline.) - Image-only pages — LlamaParse runs with `use_vendor_multimodal_model=True` (GPT-4o per page), so scanned/image-only pages are extracted via vision rather than the text layer alone.



---

## Known limitations

- KFU revision hierarchy is enforced in the system prompt only — a KFU chunk doesn't automatically outrank the original doc at retrieval time.
- Quantity tables (`10.x` mängdbeskrivningar) are indexed as flattened text; row/column lookups in the 100+ col sheets are approximate.

---

## What's next

- Auto sorter of the documents. The user just drops down PDFs and then PDF suggest the name of folder, any dates, what type of document and then what project it belongs to and auto sorts it in a nice way.


- Evals: i did not really do any evals, but if i where to optimize the rag part or high lighter even future i would like to set up some proper evals to continue improving the accuracy.

Example of an eval would be

Question: What does the documents say about xyz, we connect that question to the documents (context/answer) the model needs to answer the question for example pdf 1 and 2 at page xyz. If the model gets the document (the right context) then it should be better at answer the question correctly 

(If you want to optimize even deeper) For highlighter i would create and benchmark to see what pdf, what page and then also how much of the "correct" chunk did it highlight

These evals are great as you develop your solutions as it give you mental clarity of the effect your changes has (Eval based development).


- You can probably CROSS connect the documents even more to give the chat agent to dig deeper to more information about the topic.

- Some more instructions on how to handle revisions and changes when you have multiple of the same document.

- i did not put any focus on scalability so that would have been a good thing to work on. 
---

## Setup

```bash
cp .env.example .env          # add OPENAI_API_KEY + LLAMA_CLOUD_API_KEY
cd backend && pip install -r requirements.txt && uvicorn main:app --reload
cd frontend && npm install && npm run dev
# open http://localhost:5173
```

Pre-built index ships as `backend/ffu.db` — no indexing wait on first run.

---

## Deploy

**Railway (production)**

```bash
cd ffu-analyzer-main
railway link
railway up --no-gitignore --detach -m "deploy"
```

`--no-gitignore` includes `ffu.db`, `data/`, `data_tagged/` (all gitignored). Without `data_tagged/`, Timeline is empty.

Vars: `OPENAI_API_KEY`, `LLAMA_CLOUD_API_KEY`, `PERSIST_DIR=/data`, `SITE_PASSWORD` (optional demo gate).

**Docker (local)**

```bash
docker build -t ffu-analyzer .
docker run -p 8000:8000 -e OPENAI_API_KEY=... -e LLAMA_CLOUD_API_KEY=... ffu-analyzer
# open http://localhost:8000
```
