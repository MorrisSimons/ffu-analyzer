import { normalizeCorpusText } from './pdfCorpus'

type SpanIndex = {
  normalized: string
  charSpanIndex: number[]
  spans: HTMLSpanElement[]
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

type MatchRange = {
  start: number
  end: number
}

function findExactRange(index: SpanIndex, text: string): MatchRange | null {
  const needle = normalizeCorpusText(text)
  if (needle.length < 6) return null

  const start = index.normalized.indexOf(needle)
  if (start === -1) return null

  return { start, end: start + needle.length }
}

/** Longest normalized substring of needle that exists in the page index. */
function findLongestSubRange(index: SpanIndex, text: string): MatchRange | null {
  const needle = normalizeCorpusText(text)
  if (needle.length < 6) return null

  for (let len = needle.length; len >= 6; len--) {
    for (let start = 0; start <= needle.length - len; start++) {
      const sub = needle.slice(start, start + len)
      const pos = index.normalized.indexOf(sub)
      if (pos !== -1) {
        return { start: pos, end: pos + len }
      }
    }
  }
  return null
}

function findRangeForSpan(index: SpanIndex, span: string): MatchRange | null {
  return findExactRange(index, span) ?? findLongestSubRange(index, span)
}

function spanIndicesForRange(
  charSpanIndex: number[],
  start: number,
  end: number,
): Set<number> {
  return new Set(charSpanIndex.slice(start, end))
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

/** Map model-selected verbatim quotes to rendered PDF spans (exact match only). */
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

  const allIndices = new Set<number>()

  for (const span of spans) {
    const range = findRangeForSpan(index, span)
    if (!range) continue
    spanIndicesForRange(index.charSpanIndex, range.start, range.end).forEach((i) =>
      allIndices.add(i),
    )
  }

  return applyIndices(pageRoot, index, allIndices)
}
