function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

type SpanIndex = {
  normalized: string
  charSpanIndex: number[]
  spans: HTMLSpanElement[]
}

function getTextSpans(textLayer: HTMLElement): HTMLSpanElement[] {
  return Array.from(
    textLayer.querySelectorAll('span[role="presentation"], span'),
  ) as HTMLSpanElement[]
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
  const needle = normalizeText(text)
  if (needle.length < 8) return null

  const start = index.normalized.indexOf(needle)
  if (start === -1) return null

  return { start, end: start + needle.length }
}

function spanIndicesForRange(
  charSpanIndex: number[],
  start: number,
  end: number,
): Set<number> {
  return new Set(charSpanIndex.slice(start, end))
}

export function clearPdfHighlights(pageRoot: HTMLElement): void {
  pageRoot
    .querySelectorAll('.textLayer span.pdf-text-highlight')
    .forEach((el) => el.classList.remove('pdf-text-highlight'))
}

function scrollToFirstHighlight(pageRoot: HTMLElement): void {
  const viewerBody = pageRoot.closest('.viewer-body')
  const first = pageRoot.querySelector(
    '.textLayer span.pdf-text-highlight',
  ) as HTMLElement | null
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
  const textLayer = pageRoot.querySelector('.react-pdf__Page__textContent')
  if (!(textLayer instanceof HTMLElement) || !spans.length) return false

  clearPdfHighlights(pageRoot)

  const textSpans = getTextSpans(textLayer)
  if (!textSpans.length) return false

  const index = buildSpanIndex(textSpans)
  if (!index.normalized) return false

  const allIndices = new Set<number>()

  for (const span of spans) {
    const range = findExactRange(index, span)
    if (!range) continue
    spanIndicesForRange(index.charSpanIndex, range.start, range.end).forEach((i) =>
      allIndices.add(i),
    )
  }

  return applyIndices(pageRoot, index, allIndices)
}
