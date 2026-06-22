# FFU Analyzer
Time commitment: Approx 8 Hours

Cited Q&A over Swedish construction tender packages. Every answer links to a source page.

**Live:** https://ffu-analyzer-main-production.up.railway.app/  
**Repo:** https://github.com/MorrisSimons/ffu-analyzer  
**Password:** `gg123`

---

## What I built

Base app gave me: streaming chat, PDF viewer, citation cards. I shipped on top:

**Retrieval**
- Hybrid search — dense vector + BM25 via SQLite FTS5, fused with Reciprocal Rank Fusion. Pure embeddings blur `AFB.31`, `AMA BCB.11` etc. BM25 doesn't. Weighted 1.5× keyword / 1.0× dense. Tunable constants in `main.py`.
- @-mention scoping — `@filename` in chat pins retrieval to specific docs only.
- TOP_K bumped 6 → 10, chat model bumped gpt-4o-mini → gpt-5.5 (reasoning, `REASONING_EFFORT=medium`). Embeddings stay on `text-embedding-3-small` so the pre-built `ffu.db` vectors remain valid.

**Trust / UI**
- PDF highlighting — citations snap to the exact passage. GPT-5.4-mini extracts 1–3 spans per page; falls back to semantic similarity if exact match fails.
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

I focused on trust over raw accuracy — an answer you can't verify isn't that useful even if it happens to be right.

- Hybrid search because Swedish FFU docs are code-heavy — embeddings tend to blur exact codes like `CEC.42` into nearby concepts; BM25 treats them as tokens and doesn't.
- Highlighting because getting to the exact line in the source felt more valuable than marginal answer quality improvements.
- Excel because the Anbudsformulär is how contractors actually price the job — leaving it unsearchable felt like the biggest gap.
- Bumped the chat model to gpt-5.5 (reasoning) and switched LlamaParse to multimodal mode — quick wins for quality without touching the index.
- Vision-based timeline: a model reads each page as an image and embeds the extracted dates directly into the PDF metadata. Storing it there means the timeline survives if the file is moved to another tool.
- Added a **cross-references panel** — regex extraction of drawing codes and standards per document, so users can jump straight to the relevant section.
- Added a timeline because i made a bet on the user wants to know whats ahead but also go back in "history" to look a things.
- Added a @ tagger in the chat so you can ask question about specific documents just like cursor.
- Added **upload ingestion** (drag-and-drop on the Documents panel plus a browse/file-picker modal) because indexing your own tender package felt core to the product.
- Applied [Brickanta](DESIGN.md) styling so the UI fits the brand.

---

## Known limitations

- KFU revision hierarchy is enforced in the system prompt only — a KFU chunk doesn't automatically outrank the original doc at retrieval time.
- Quantity tables (`10.x` mängdbeskrivningar) are indexed as flattened text; row/column lookups in the 100+ col sheets are approximate.
- Timeline date extraction sometimes double-counts overlapping time periods (from difrent sides or files); tightening the vision prompt would likely fix most cases.

## What's next

- **Auto document sorter** — drop in a folder of PDFs and let the model suggest names, dates, document types, and which project they belong to, then sort them automatically.

- **Evals** — I didn't set up any formal evals, but they'd be the right next step for tuning retrieval and highlighting. The shape I'd go for: a golden set of questions each mapped to the expected source document and page. If retrieval surfaces the right chunk, the answer quality follows. For highlighting specifically, I'd measure what share of the correct passage got highlighted per citation.

- **Deeper cross-document linking** — the chat agent currently retrieves chunks independently; connecting related sections across documents (e.g. a KFU clause that modifies a specific item in the original spec) could give much richer answers.

- **Revision handling** — cleaner instructions for when multiple versions of the same document exist, ideally enforced at retrieval level rather than just in the prompt.

- **Scalability** — SQLite and in-memory embeddings work fine at demo scale but would need rethinking for a multi-project, multi-user setup.

- Highlighter on the ref navigation search feature thing when you press them. 
- Delete feature for files that you have uploaded 
- Also make the highligher a bit faster 
---

## Setup

```bash
cp .env.example .env          # add OPENAI_API_KEY + LLAMA_CLOUD_API_KEY
cd backend && pip install -r requirements.txt && uvicorn main:app --reload
cd frontend && npm install && npm run dev
# open http://localhost:5173
```

Pre-built index ships as `backend/ffu.db` — no indexing wait on first run.

**Note:** `ffu.db` is gitignored, so a fresh clone may show an empty app until you upload documents (drag-and-drop in the Documents panel) or obtain a pre-built index. If you're stuck after setup, [open an issue](https://github.com/MorrisSimons/ffu-analyzer/issues) or reach out to me on GitHub ([@MorrisSimons](https://github.com/MorrisSimons)).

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
