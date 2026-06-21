"""Embed important project dates as metadata into each FFU PDF, using vision.

A vision model looks at every page image of each PDF in ``--src`` and extracts
the important project dates as structured records — ``{tag, name, date, page}`` —
using the six Timeline tags (Beslut, Deadline, Start, Utredning, Anbud, Övrigt),
plus the document's own primary date. A tagged copy is written to ``--dst`` with
these custom metadata keys added (the original ``/CreationDate`` is untouched):

    - ``/FFU_ImportantDates`` — JSON array of ``{tag, name, date, page}``
    - ``/FFU_DocumentDate``   — the PDF's own date in ISO 8601 (YYYY-MM-DD)

There are no offline/regex fallbacks: the vision model is the only source of
dates. Pages are rendered with PyMuPDF, batched into vision requests, and PDFs
are processed in parallel.

Usage:
    python embed_date_metadata.py                    # all PDFs, data/ -> data_tagged/
    python embed_date_metadata.py --limit 1          # just the first PDF
    python embed_date_metadata.py --workers 6        # more parallelism
    python embed_date_metadata.py --verify FILE      # print embedded metadata and exit
"""

from __future__ import annotations

import argparse
import base64
import json
import logging
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import pymupdf
from dotenv import load_dotenv
from pypdf import PdfReader, PdfWriter

logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger("embed_dates")

# Quiet non-fatal MuPDF render warnings (e.g. quirky structure trees).
pymupdf.TOOLS.mupdf_display_errors(False)

BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR.parent / ".env")

VISION_MODEL = os.environ.get("VISION_MODEL", os.environ.get("CHAT_MODEL", "gpt-5.5"))
REASONING_EFFORT = os.environ.get("REASONING_EFFORT", "low")
DEFAULT_SRC = BACKEND_DIR / "data"
DEFAULT_DST = BACKEND_DIR / "data_tagged"

# 150 DPI is plenty once the API downsamples to its tile grid; batching several
# page-images per call keeps the request count (and latency) down.
VISION_DPI = 150
VISION_BATCH = 4
VISION_WORKERS = 4
VISION_DETAIL = "high"

# The fixed tag taxonomy (mirrors the Timeline view).
TAGS = ["Beslut", "Deadline", "Start", "Utredning", "Anbud", "Övrigt"]

MONTHS_SV = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "maj": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "okt": 10, "nov": 11, "dec": 12,
    "januari": 1, "februari": 2, "mars": 3, "april": 4, "juni": 6,
    "juli": 7, "augusti": 8, "september": 9, "oktober": 10,
    "november": 11, "december": 12,
}
_MONTH_ALT = "|".join(sorted(MONTHS_SV, key=len, reverse=True))


def to_iso_date(text: str) -> str | None:
    """Normalize a date string returned by the model to ISO 8601.

    Returns ``YYYY-MM-DD`` when a day is known, otherwise ``YYYY-MM``. This only
    cleans up the model's own output (e.g. "15 mars 2024" -> "2024-03-15"); it
    never scans page text on its own.
    """
    if not text:
        return None

    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    if m:
        return f"{int(m[1]):04d}-{int(m[2]):02d}-{int(m[3]):02d}"

    m = re.search(rf"(\d{{1,2}})\s+({_MONTH_ALT})\s+(\d{{4}})", text, re.IGNORECASE)
    if m:
        mon = MONTHS_SV.get(m[2].lower())
        if mon:
            return f"{int(m[3]):04d}-{mon:02d}-{int(m[1]):02d}"

    m = re.search(rf"({_MONTH_ALT})\s+(\d{{4}})", text, re.IGNORECASE)
    if m:
        mon = MONTHS_SV.get(m[1].lower())
        if mon:
            return f"{int(m[2]):04d}-{mon:02d}"

    m = re.search(r"(\d{1,2})[./](\d{1,2})[./](\d{4})", text)
    if m:
        return f"{int(m[3]):04d}-{int(m[2]):02d}-{int(m[1]):02d}"

    m = re.search(r"(\d{4})-(\d{1,2})(?!\d)", text)
    if m and not re.search(r"\d{4}-\d{1,2}-\d{1,2}", text):
        return f"{int(m[1]):04d}-{int(m[2]):02d}"

    return None


# --- vision extraction --------------------------------------------------------

_VISION_PROMPT = (
    "Du är en byggadministratör som GRANSKAR sidbilder från svenska "
    "förfrågningsunderlag (FFU) och bygghandlingar. Läs varje sidbild noggrant — "
    "inklusive titelfält, stämplar, tabeller och handskrivna noteringar — och "
    "extrahera VIKTIGA projektdatum som strukturerad data.\n\n"
    "Klassificera varje datum med EXAKT en av dessa taggar. Välj ALLTID den mest "
    "specifika kategorin — undvik 'Övrigt':\n"
    "- \"Beslut\": beslut, tilldelning, godkännande, avtalstecknande, dispens\n"
    "- \"Deadline\": sista dag, deadline, färdigställande, slutbesiktning, vite\n"
    "- \"Start\": byggstart, entreprenadstart, etablering, uppstart, arbetsstart\n"
    "- \"Utredning\": utredning, fältarbete, inventering, provtagning, mätning, garantitid\n"
    "- \"Anbud\": anbudstid, anbudsinlämning, sista anbudsdag, frågor under anbudstid\n"
    "- \"Övrigt\": ENDAST ett viktigt projektdatum som omöjligt passar de fem ovan\n\n"
    "Regler:\n"
    "- 'name': en BESKRIVANDE text om VAD datumet avser, t.ex. \"Sista anbudsdag\", "
    "\"Byggstart\", \"Slutbesiktning\", \"Garantitid slut\". Max 6 ord.\n"
    "- ANVÄND ALDRIG datumet, ett årtal eller en siffra som 'name'. "
    "Om du inte kan beskriva vad datumet betyder med ord — HOPPA ÖVER det.\n"
    "- Var SELEKTIV: ta bara med datum som är riktiga projekthändelser eller "
    "tidsfrister. Ta INTE med vardagliga tabelldatum, referensår eller datum utan "
    "tydlig betydelse. Hellre få säkra datum än många osäkra.\n"
    "- Prioritera kontrakts- och projektmilstolpar: anbud, beslut, byggstart, "
    "färdigställande, besiktning, garanti.\n"
    "- Lista INTE varje enskild upprepad mätning eller avläsning för sig. "
    "Sammanfatta sådana till EN post (t.ex. \"Grundvattenmätningar\"), eller ta "
    "bara med start- och slutdatum.\n"
    "- 'date': det faktiska datumet i ISO-format YYYY-MM-DD (eller YYYY-MM om dag saknas).\n"
    "- Hitta inte på datum. Ta bara med RIKTIGA kalenderdatum (en dag och/eller "
    "månad tillsammans med ett årtal) som faktiskt syns på sidan.\n"
    "- KRITISKT: Dokument-, ritnings- och artikelnummer är INTE datum. T.ex. "
    "\"M-10.2-2001\", \"Z-51.1-2014\", \"4021-FA-42.6-01252\", \"M-16.1-2001\" — de "
    "avslutande siffrorna är löpnummer, INTE årtal. Ignorera dem helt.\n"
    "- Förväxla aldrig mängder, koder, sidnummer, belopp eller måttangivelser med datum.\n"
    "- Ignorera revideringsdatum och ritningsdatum i titelfält som inte är projektmilstolpar.\n"
    "- 'page': sidnumret från [SIDA N]-etiketten som hör till bilden där datumet syns.\n"
    "- 'document_date': dokumentets egna daterings-/dokumentdatum i ISO-format om det "
    "syns, annars null.\n"
    "- Svara ENBART med giltig JSON i formatet "
    '{"document_date": "YYYY-MM-DD"|null, "events": '
    '[{"tag": "...", "name": "...", "date": "...", "page": N}, ...]}'
)


def render_pages(src: Path, dpi: int, max_pages: int) -> list[tuple[int, bytes]]:
    """Render each page to PNG bytes with PyMuPDF."""
    doc = pymupdf.open(str(src))
    out: list[tuple[int, bytes]] = []
    for i, page in enumerate(doc, start=1):
        if max_pages and i > max_pages:
            break
        pix = page.get_pixmap(dpi=dpi)
        out.append((i, pix.tobytes("png")))
    doc.close()
    return out


def _data_url(png: bytes) -> str:
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


def _vision_call(client, model: str, detail: str,
                 batch: list[tuple[int, bytes]]) -> dict:
    content: list[dict] = [
        {"type": "text", "text": "Granska följande sidbilder och extrahera datum."}
    ]
    for page_no, png in batch:
        content.append({"type": "text", "text": f"[SIDA {page_no}]"})
        content.append(
            {"type": "image_url",
             "image_url": {"url": _data_url(png), "detail": detail}}
        )
    # Reasoning models (gpt-5*, o-series) reject `temperature`; classic models keep it.
    extra: dict = {}
    if model.lower().startswith(("gpt-5", "o1", "o3", "o4")):
        if model.lower().startswith("gpt-5"):
            extra["reasoning_effort"] = REASONING_EFFORT
    else:
        extra["temperature"] = 0
    resp = client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": _VISION_PROMPT},
            {"role": "user", "content": content},
        ],
        response_format={"type": "json_object"},
        **extra,
    )
    return json.loads(resp.choices[0].message.content or "{}")


def vision_extract(client, src: Path, dpi: int, batch_size: int,
                   model: str, detail: str, max_pages: int) -> dict:
    """Render the PDF and read every page with a vision model, batched."""
    pages = render_pages(src, dpi, max_pages)
    events: list[dict] = []
    doc_date = None
    for i in range(0, len(pages), batch_size):
        try:
            raw = _vision_call(client, model, detail, pages[i:i + batch_size])
        except Exception as e:  # noqa: BLE001 — skip a bad batch, keep the rest
            logger.warning("  %s: vision batch %d failed: %s", src.name, i // batch_size, e)
            continue
        events.extend(raw.get("events", []) or [])
        if not doc_date and raw.get("document_date"):
            doc_date = raw["document_date"]
    return {"document_date": doc_date, "events": events}


# --- normalization ------------------------------------------------------------

def normalize(raw: dict) -> tuple[str | None, list[dict]]:
    """Validate/clean the model output into (document_date_iso, events)."""
    doc_date = to_iso_date(str(raw.get("document_date") or ""))

    events: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for ev in raw.get("events", []):
        if not isinstance(ev, dict):
            continue
        iso = to_iso_date(str(ev.get("date") or ""))
        if not iso:
            continue
        name = re.sub(r"\s+", " ", str(ev.get("name") or "").strip())[:60]
        # Reject junk names that are just the date or a number echoed back —
        # require at least a few real letters of description.
        if len(re.sub(r"[^A-Za-zÅÄÖåäö]", "", name)) < 3:
            continue
        tag = ev.get("tag") if ev.get("tag") in TAGS else "Övrigt"
        page = ev.get("page")
        try:
            page = int(page) if page is not None else None
        except (TypeError, ValueError):
            page = None
        key = (name.lower(), iso)
        if key in seen:
            continue
        seen.add(key)
        events.append({"tag": tag, "name": name, "date": iso, "page": page})

    events.sort(key=lambda e: e["date"])
    return doc_date, events


# --- metadata write -----------------------------------------------------------

def embed(src: Path, dst: Path, doc_date: str | None, events: list[dict]) -> None:
    """Clone *src* into *dst*, preserving existing metadata, adding FFU keys."""
    reader = PdfReader(str(src))
    writer = PdfWriter(clone_from=reader)

    writer.add_metadata(
        {
            "/FFU_ImportantDates": json.dumps(events, ensure_ascii=False),
            "/FFU_DocumentDate": doc_date or "",
            "/FFU_DateCount": str(len(events)),
            "/FFU_TaggedBy": "ffu-analyzer vision date tagger v2",
        }
    )
    dst.parent.mkdir(parents=True, exist_ok=True)
    with open(dst, "wb") as fh:
        writer.write(fh)


def verify(path: Path) -> None:
    md = PdfReader(str(path)).metadata or {}
    print(f"\n{path.name}")
    print(f"  /CreationDate (kept):  {md.get('/CreationDate')}")
    print(f"  /FFU_DocumentDate:     {md.get('/FFU_DocumentDate')}")
    print(f"  /FFU_DateCount:        {md.get('/FFU_DateCount')}")
    try:
        dates = json.loads(md.get("/FFU_ImportantDates") or "[]")
    except json.JSONDecodeError:
        dates = []
    for d in dates:
        page = f"s.{d.get('page')}" if d.get("page") else "s.?"
        print(f"    [{d.get('tag'):<9}] {d.get('date')}  {d.get('name')}  ({page})")


# --- driver -------------------------------------------------------------------

def process(src: Path, dst: Path, args, client) -> int:
    raw = vision_extract(client, src, args.dpi, args.batch,
                         args.vision_model, args.detail, args.max_pages)
    doc_date, events = normalize(raw)
    embed(src, dst, doc_date, events)
    logger.info("  %-58s %2d dates  doc_date=%s", src.name[:58], len(events),
                doc_date or "—")
    return len(events)


def main() -> int:
    ap = argparse.ArgumentParser(description="Embed FFU date metadata into PDFs (vision).")
    ap.add_argument("--src", type=Path, default=DEFAULT_SRC)
    ap.add_argument("--dst", type=Path, default=DEFAULT_DST)
    ap.add_argument("--limit", type=int, default=0, help="process only the first N PDFs")
    ap.add_argument("--workers", type=int, default=VISION_WORKERS)
    ap.add_argument("--dpi", type=int, default=VISION_DPI, help="vision render DPI")
    ap.add_argument("--batch", type=int, default=VISION_BATCH,
                    help="page-images per vision request")
    ap.add_argument("--max-pages", type=int, default=0, dest="max_pages",
                    help="cap pages per document (0 = all)")
    ap.add_argument("--vision-model", default=VISION_MODEL, dest="vision_model")
    ap.add_argument("--detail", default=VISION_DETAIL, choices=["high", "low", "auto"])
    ap.add_argument("--verify", type=Path, help="print embedded metadata for a PDF and exit")
    args = ap.parse_args()

    if args.verify:
        verify(args.verify)
        return 0

    pdfs = sorted(args.src.glob("*.pdf"))
    if args.limit:
        pdfs = pdfs[: args.limit]
    if not pdfs:
        logger.error("No PDFs found in %s", args.src)
        return 1

    from openai import OpenAI

    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        logger.error("OPENAI_API_KEY not set")
        return 1
    client = OpenAI(api_key=key)

    logger.info("Embedding date metadata (vision, model=%s): %d PDFs  %s -> %s",
                args.vision_model, len(pdfs), args.src, args.dst)

    workers = max(1, args.workers)
    total = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(process, pdf, args.dst / pdf.name, args, client): pdf
                for pdf in pdfs}
        for fut in as_completed(futs):
            try:
                total += fut.result()
            except Exception as e:  # noqa: BLE001 — keep going on a bad file
                logger.warning("  %-58s FAILED: %s", futs[fut].name[:58], e)

    logger.info("Done. %d dates embedded across %d PDFs -> %s", total, len(pdfs), args.dst)
    return 0


if __name__ == "__main__":
    sys.exit(main())
