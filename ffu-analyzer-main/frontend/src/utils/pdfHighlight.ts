const STOP_WORDS = new Set([
  'som',
  'och',
  'för',
  'ska',
  'vid',
  'det',
  'den',
  'der',
  'med',
  'till',
  'från',
  'eller',
  'alla',
  'vara',
  'inte',
  'efter',
  'innan',
  'under',
  'över',
  'the',
  'and',
  'for',
  'that',
  'with',
])

function stripMarkdown(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\|.*\|$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`+/g, '')
    .replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1')
    .replace(/_{1,2}([^_]+)_{1,2}/g, '$1')
}

function normalizeText(text: string): string {
  return stripMarkdown(text)
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function significantWords(text: string): string[] {
  return normalizeText(text)
    .split(' ')
    .filter((word) => word.length >= 5 && !STOP_WORDS.has(word))
}

function wordOverlapScore(a: string, b: string): number {
  const wordsA = significantWords(a)
  if (!wordsA.length) return 0
  const wordsB = new Set(significantWords(b))
  let overlap = 0
  for (const word of wordsA) {
    if (wordsB.has(word)) overlap++
  }
  return overlap / wordsA.length
}

function splitSentences(text: string): string[] {
  return stripMarkdown(text)
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 25)
}

function splitSections(text: string): string[] {
  const stripped = stripMarkdown(text)
  const parts = stripped
    .split(/\n\s*\n+/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 25)

  const sections: string[] = []
  for (const part of parts) {
    sections.push(part)
    for (const sentence of splitSentences(part)) {
      sections.push(sentence)
    }
  }
  return sections
}

function pickTargetText(chunkText: string, contextText?: string): string {
  const context = contextText?.trim()
  if (!context) return chunkText

  let best = context
  let bestScore = 0

  for (const section of splitSections(chunkText)) {
    const score = wordOverlapScore(context, section)
    if (score > bestScore) {
      bestScore = score
      best = section
    }
  }

  if (bestScore >= 0.35) return best

  for (const sentence of splitSentences(context)) {
    const score = wordOverlapScore(sentence, chunkText)
    if (score > bestScore) {
      bestScore = score
      best = sentence
    }
  }

  return best
}

function buildNeedles(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []

  const needles = new Set<string>([trimmed])
  for (const section of splitSections(trimmed)) needles.add(section)
  for (const sentence of splitSentences(trimmed)) needles.add(sentence)

  return [...needles].sort((a, b) => b.length - a.length)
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

function buildSpanIndex(spans: HTMLSpanElement[]): SpanIndex {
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
  score: number
}

function scoreNeedleMatch(
  needle: string,
  normalized: string,
  start: number,
  end: number,
): number {
  const matched = normalized.slice(start, end)
  const needleWords = significantWords(needle)
  if (!needleWords.length) return 0

  let overlap = 0
  for (const word of needleWords) {
    if (matched.includes(word)) overlap++
  }

  const overlapRatio = overlap / needleWords.length
  const lengthBonus = Math.min(end - start, 400) / 400
  return overlapRatio * 0.85 + lengthBonus * 0.15
}

function findBestRange(index: SpanIndex, needles: string[]): MatchRange | null {
  let best: MatchRange | null = null

  for (const needle of needles) {
    const normalizedNeedle = normalizeText(needle)
    if (normalizedNeedle.length < 25) continue

    let searchFrom = 0
    while (searchFrom < index.normalized.length) {
      const start = index.normalized.indexOf(normalizedNeedle, searchFrom)
      if (start === -1) break

      const end = start + normalizedNeedle.length
      const score = scoreNeedleMatch(needle, index.normalized, start, end)
      if (!best || score > best.score) {
        best = { start, end, score }
      }
      searchFrom = start + 1
    }
  }

  if (best && best.score >= 0.55) return best

  const queryWords = significantWords(needles[0] ?? '')
  if (queryWords.length >= 3) {
    const pdfWords = index.normalized.split(' ').filter(Boolean)
    let bestWindow: MatchRange | null = null

    for (let i = 0; i < pdfWords.length; i++) {
      const maxLen = Math.min(pdfWords.length - i, queryWords.length + 10)
      for (let len = Math.max(4, queryWords.length - 2); len <= maxLen; len++) {
        const window = pdfWords.slice(i, i + len).join(' ')
        const overlap = wordOverlapScore(needles[0], window)
        if (overlap < 0.5) continue

        const prefix = pdfWords.slice(0, i).join(' ')
        const start = prefix.length + (i > 0 ? 1 : 0)
        const end = start + window.length

        if (!bestWindow || overlap > bestWindow.score) {
          bestWindow = { start, end, score: overlap }
        }
      }
    }

    if (bestWindow && (!best || bestWindow.score > best.score)) {
      best = bestWindow
    }
  }

  return best && best.score >= 0.5 ? best : null
}

function spanIndicesForRange(
  charSpanIndex: number[],
  start: number,
  end: number,
): Set<number> {
  return new Set(charSpanIndex.slice(start, end))
}

function clearOverlayHighlights(pageRoot: HTMLElement): void {
  pageRoot.querySelectorAll('.pdf-highlight-layer').forEach((el) => el.remove())
}

function clearSpanHighlights(pageRoot: HTMLElement): void {
  pageRoot
    .querySelectorAll('.textLayer span.pdf-text-highlight')
    .forEach((el) => el.classList.remove('pdf-text-highlight'))
}

export function clearPdfHighlights(pageRoot: HTMLElement): void {
  clearSpanHighlights(pageRoot)
  clearOverlayHighlights(pageRoot)
}

function groupSpanBoxes(spans: HTMLSpanElement[], indices: Set<number>) {
  const boxes: DOMRect[] = []
  const textLayer = spans[0]?.closest('.textLayer')
  if (!textLayer) return boxes

  const layerRect = textLayer.getBoundingClientRect()
  const lineMap = new Map<number, DOMRect[]>()

  indices.forEach((spanIndex) => {
    const span = spans[spanIndex]
    if (!span?.textContent?.trim()) return
    const rect = span.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const top = Math.round(rect.top - layerRect.top)
    const bucket = lineMap.get(top) ?? []
    bucket.push(
      new DOMRect(
        rect.left - layerRect.left,
        rect.top - layerRect.top,
        rect.width,
        rect.height,
      ),
    )
    lineMap.set(top, bucket)
  })

  for (const lineRects of lineMap.values()) {
    lineRects.sort((a, b) => a.left - b.left)
    let current = lineRects[0]
    for (let i = 1; i < lineRects.length; i++) {
      const next = lineRects[i]
      if (next.left <= current.right + 4) {
        const right = Math.max(current.right, next.right)
        const bottom = Math.max(current.bottom, next.bottom)
        current = new DOMRect(
          current.left,
          current.top,
          right - current.left,
          bottom - current.top,
        )
      } else {
        boxes.push(current)
        current = next
      }
    }
    boxes.push(current)
  }

  return boxes
}

function renderOverlayHighlights(
  pageRoot: HTMLElement,
  spans: HTMLSpanElement[],
  indices: Set<number>,
): HTMLElement | null {
  const textLayer = pageRoot.querySelector('.textLayer')
  if (!(textLayer instanceof HTMLElement)) return null

  clearOverlayHighlights(pageRoot)

  const layer = document.createElement('div')
  layer.className = 'pdf-highlight-layer'
  textLayer.appendChild(layer)

  for (const box of groupSpanBoxes(spans, indices)) {
    const mark = document.createElement('div')
    mark.className = 'pdf-highlight-box'
    mark.style.left = `${box.x - 2}px`
    mark.style.top = `${box.y - 1}px`
    mark.style.width = `${box.width + 4}px`
    mark.style.height = `${box.height + 2}px`
    layer.appendChild(mark)
  }

  return layer
}

function applyMatch(index: SpanIndex, range: MatchRange): boolean {
  const indices = spanIndicesForRange(index.charSpanIndex, range.start, range.end)
  if (!indices.size) return false

  indices.forEach((spanIndex) => {
    index.spans[spanIndex].classList.add('pdf-text-highlight')
  })

  return true
}

export function highlightExcerptInPage(
  pageRoot: HTMLElement,
  chunkText: string,
  contextText?: string,
): boolean {
  const textLayer = pageRoot.querySelector('.react-pdf__Page__textContent')
  if (!(textLayer instanceof HTMLElement) || !chunkText.trim()) return false

  clearPdfHighlights(pageRoot)

  const spans = getTextSpans(textLayer)
  if (!spans.length) return false

  const index = buildSpanIndex(spans)
  if (!index.normalized) return false

  const targetText = pickTargetText(chunkText, contextText)
  const needles = buildNeedles(targetText)
  const range = findBestRange(index, needles)
  if (!range) return false

  const indices = spanIndicesForRange(index.charSpanIndex, range.start, range.end)
  if (!applyMatch(index, range)) return false

  renderOverlayHighlights(pageRoot, index.spans, indices)

  const viewerBody = pageRoot.closest('.viewer-body')
  const firstBox = pageRoot.querySelector('.pdf-highlight-box') as HTMLElement | null
  if (viewerBody && firstBox) {
    const bodyRect = viewerBody.getBoundingClientRect()
    const boxRect = firstBox.getBoundingClientRect()
    viewerBody.scrollTo({
      top:
        viewerBody.scrollTop +
        (boxRect.top - bodyRect.top) -
        viewerBody.clientHeight / 3,
      behavior: 'smooth',
    })
  }

  return true
}
