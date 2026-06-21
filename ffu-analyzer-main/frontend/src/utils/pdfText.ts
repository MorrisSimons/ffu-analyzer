import { pdfjs } from 'react-pdf'
import { pdfDocumentSource } from '../api'
import { appendPdfChars, finalizePdfPageText } from './pdfCorpus'

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

type TextItem = { str?: string; hasEOL?: boolean }

const docCache = new Map<number, ReturnType<typeof pdfjs.getDocument>>()
const pageTextCache = new Map<string, Promise<string>>()

function itemsToPageText(items: TextItem[]): string {
  let text = ''
  for (const item of items) {
    text = appendPdfChars(text, item.str ?? '')
    if (item.hasEOL) {
      text = text.replace(/ +$/, '') + '\n'
    }
  }
  return finalizePdfPageText(text)
}

function getDocument(documentId: number) {
  let pending = docCache.get(documentId)
  if (!pending) {
    pending = pdfjs.getDocument(pdfDocumentSource(documentId))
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
