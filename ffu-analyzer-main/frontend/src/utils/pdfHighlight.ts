import { normalizeCorpusText } from './pdfCorpus'

type SpanIndex = {
  normalized: string
  charSpanIndex: number[]
  spans: HTMLSpanElement[]
}

type MatchRange = {
  start: number
  end: number
}

function getTextLayer(pageRoot: HTMLElement): HTMLElement | null {
  const layer = pageRoot.querySelector('.textLayer')
  if (layer instanceof HTMLElement) return layer
  const legacy = pageRoot.querySelector('.react-pdf__Page__textContent')
  return legacy instanceof HTMLElement ? legacy : null
}

function getTextSpans(textLayer: HTMLElement): HTMLSpanElement[] {
  const spans = Array.from(
    textLayer.querySelectorAll('span[role="presentation"]'),
  ) as HTMLSpanElement[]
  if (spans.length) return spans
  return Array.from(textLayer.querySelectorAll('span')) as HTMLSpanElement[]
}

export function buildSpanIndex(spans: HTMLSpanElement[]): SpanIndex {
  let normalized = ''
  const charSpanIndex: number[] = []

  for (let spanIndex = 0; spanIndex < spans.length; spanIndex++) {
    // PDF.js emits a separate text-layer span per line/run, with no whitespace
    // of its own at the boundary. Treat that gap as a space so a quote that
    // wraps across a line break ("...skall" + "en lokal...") still matches
    // instead of seeing the glued "...skallen lokal...".
    if (normalized && !normalized.endsWith(' ')) {
      normalized += ' '
      charSpanIndex.push(spanIndex - 1)
    }

    const raw = spans[spanIndex].textContent || ''
    for (const ch of raw) {
      if (ch === '\u00ad') continue
      if (/\s/.test(ch)) {
        if (normalized.endsWith(' ')) continue
        normalized += ' '
        charSpanIndex.push(spanIndex)
      } else {
        normalized += ch.toLowerCase()
        charSpanIndex.push(spanIndex)
      }
    }
  }

  return { normalized, charSpanIndex, spans }
}

/**
 * Start offset of each sentence in `normalized`, terminated by the text length.
 * A break is `.`/`!`/`?` followed by whitespace; Swedish decimals (`0,5`) and
 * dotted codes (`0.5-1.0`, `AFB.31`) have no trailing space so they don't split.
 */
function sentenceBoundaries(normalized: string): number[] {
  const starts = [0]
  const re = /[.!?]\s/g
  let m: RegExpExecArray | null
  while ((m = re.exec(normalized))) {
    starts.push(m.index + m[0].length)
  }
  if (starts[starts.length - 1] !== normalized.length) {
    starts.push(normalized.length)
  }
  return starts
}

/** Range [sentenceStart, sentenceEnd) of the sentence containing `pos`. */
function enclosingSentence(boundaries: number[], pos: number): MatchRange {
  const clamped = Math.max(0, Math.min(pos, boundaries[boundaries.length - 1] - 1))
  let k = 0
  for (let i = 0; i < boundaries.length - 1; i++) {
    if (boundaries[i] <= clamped) k = i
    else break
  }
  return { start: boundaries[k], end: boundaries[k + 1] }
}

/** Grow [start, end) outward to cover the whole sentence(s) it touches. */
function snapToSentences(
  boundaries: number[],
  start: number,
  end: number,
): MatchRange {
  // No detectable sentence structure (e.g. a table page) — keep the raw region
  // rather than swallowing the entire page as one "sentence".
  if (boundaries.length <= 2) return { start, end }
  const first = enclosingSentence(boundaries, start)
  const last = enclosingSentence(boundaries, end - 1)
  return { start: first.start, end: Math.max(last.end, end) }
}

/**
 * Find where `text` sits in the rendered page. Returns the page region the quote
 * occupies (not a trimmed substring): exact when possible, otherwise the longest
 * surviving run of the quote is used as an anchor and the quote's full length is
 * projected back onto the page from it. This tolerates hyphenation, ligatures,
 * and soft hyphens introduced by PDF text extraction.
 */
function locateFootprint(index: SpanIndex, text: string): MatchRange | null {
  const needle = normalizeCorpusText(text)
  if (needle.length < 6) return null

  const exact = index.normalized.indexOf(needle)
  if (exact !== -1) return { start: exact, end: exact + needle.length }

  const minAnchor = Math.max(12, Math.floor(needle.length * 0.25))
  let anchor: { needleStart: number; pageStart: number } | null = null
  for (let len = needle.length; len >= minAnchor && !anchor; len--) {
    for (let s = 0; s + len <= needle.length; s++) {
      const pos = index.normalized.indexOf(needle.slice(s, s + len))
      if (pos !== -1) {
        anchor = { needleStart: s, pageStart: pos }
        break
      }
    }
  }
  if (!anchor) return null

  const start = Math.max(0, anchor.pageStart - anchor.needleStart)
  const end = Math.min(index.normalized.length, start + needle.length)
  return { start, end }
}

export function clearPdfHighlights(pageRoot: HTMLElement): void {
  const layer = getTextLayer(pageRoot)
  if (!layer) return
  layer
    .querySelectorAll('span.pdf-text-highlight')
    .forEach((el) => el.classList.remove('pdf-text-highlight'))
}

function scrollToFirstHighlight(pageRoot: HTMLElement): void {
  const viewerBody = pageRoot.closest('.viewer-body')
  const layer = getTextLayer(pageRoot)
  const first = layer?.querySelector('span.pdf-text-highlight') as HTMLElement | null
  if (viewerBody && first) {
    const bodyRect = viewerBody.getBoundingClientRect()
    const boxRect = first.getBoundingClientRect()
    viewerBody.scrollTo({
      top:
        viewerBody.scrollTop +
        (boxRect.top - bodyRect.top) -
        viewerBody.clientHeight / 3,
      behavior: 'smooth',
    })
  }
}

function applyIndices(
  pageRoot: HTMLElement,
  index: SpanIndex,
  allIndices: Set<number>,
): boolean {
  if (!allIndices.size) return false

  allIndices.forEach((spanIndex) => {
    index.spans[spanIndex].classList.add('pdf-text-highlight')
  })

  scrollToFirstHighlight(pageRoot)
  return true
}

/**
 * Highlight the source sentence(s) for each model-selected quote. The quote is
 * located fuzzily, then expanded to whole sentences so a highlight always reads
 * as a complete statement rather than a clipped mid-sentence fragment.
 */
export function highlightSpansInPage(
  pageRoot: HTMLElement,
  spans: string[],
): boolean {
  const textLayer = getTextLayer(pageRoot)
  if (!textLayer || !spans.length) return false

  clearPdfHighlights(pageRoot)

  const textSpans = getTextSpans(textLayer)
  if (!textSpans.length) return false

  const index = buildSpanIndex(textSpans)
  if (!index.normalized) return false

  const boundaries = sentenceBoundaries(index.normalized)
  const allIndices = new Set<number>()

  for (const span of spans) {
    const footprint = locateFootprint(index, span)
    if (!footprint) continue
    const { start, end } = snapToSentences(boundaries, footprint.start, footprint.end)
    for (const i of index.charSpanIndex.slice(start, end)) {
      allIndices.add(i)
    }
  }

  return applyIndices(pageRoot, index, allIndices)
}
