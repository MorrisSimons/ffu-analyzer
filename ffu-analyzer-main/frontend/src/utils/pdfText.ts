import { pdfjs } from 'react-pdf'
import { documentFileUrl } from '../api'

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

type TextItem = { str?: string; hasEOL?: boolean }

const docCache = new Map<number, ReturnType<typeof pdfjs.getDocument>>()
const pageTextCache = new Map<string, Promise<string>>()

function itemsToPageText(items: TextItem[]): string {
  let text = ''
  for (const item of items) {
    const raw = item.str ?? ''
    for (const ch of raw) {
      if (ch === '\u00ad') continue
      if (/\s/.test(ch)) {
        if (text.endsWith(' ') || text.endsWith('\n')) continue
        text += ' '
      } else {
        text += ch
      }
    }
    if (item.hasEOL) {
      text = text.replace(/ +$/, '') + '\n'
    }
  }
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').trim()
}

function getDocument(documentId: number) {
  let pending = docCache.get(documentId)
  if (!pending) {
    pending = pdfjs.getDocument(documentFileUrl(documentId))
    docCache.set(documentId, pending)
  }
  return pending.promise
}

/** Extract page text via PDF.js — same source as the rendered text layer. */
export async function extractPageText(
  documentId: number,
  page: number,
): Promise<string> {
  const key = `${documentId}:${page}`
  let pending = pageTextCache.get(key)
  if (!pending) {
    pending = (async () => {
      const doc = await getDocument(documentId)
      const pdfPage = await doc.getPage(page)
      const content = await pdfPage.getTextContent()
      return itemsToPageText(content.items as TextItem[])
    })()
    pageTextCache.set(key, pending)
  }
  return pending
}

export function clearPageTextCache(documentId?: number): void {
  if (documentId === undefined) {
    pageTextCache.clear()
    docCache.clear()
    return
  }
  for (const key of pageTextCache.keys()) {
    if (key.startsWith(`${documentId}:`)) pageTextCache.delete(key)
  }
  docCache.delete(documentId)
}
