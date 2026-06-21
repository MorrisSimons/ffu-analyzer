import { fetchHighlights } from '../api'

const cache = new Map<string, Promise<string[]>>()

export function highlightCacheKey(body: {
  chunk_id: number
  context?: string
  question?: string
  page_text?: string
}): string {
  const pageText = body.page_text ?? ''
  const pageSig = pageText
    ? `${pageText.length}:${pageText.slice(0, 128)}:${pageText.slice(-128)}`
    : ''
  return `${body.chunk_id}\0${body.context ?? ''}\0${body.question ?? ''}\0${pageSig}`
}

export function loadHighlights(body: {
  chunk_id: number
  context?: string
  question?: string
  page_text?: string
}): Promise<string[]> {
  const key = highlightCacheKey(body)
  let pending = cache.get(key)
  if (!pending) {
    pending = fetchHighlights(body)
    cache.set(key, pending)
  }
  return pending
}

export function prefetchHighlights(body: {
  chunk_id: number
  context?: string
  question?: string
  page_text?: string
}): Promise<string[]> {
  return loadHighlights(body)
}
