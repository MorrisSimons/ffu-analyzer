import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { pdfDocumentSource } from '../api'
import type { ViewerTarget } from '../types'
import { clearPdfHighlights, highlightSpansInPage } from '../utils/pdfHighlight'

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

type Props = {
  target: ViewerTarget
}

export function PdfViewer({ target }: Props) {
  const [numPages, setNumPages] = useState(0)
  const [pageNumber, setPageNumber] = useState(1)
  const [loadError, setLoadError] = useState<string | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)

  const documentId = target?.documentId ?? null
  const fileSource = useMemo(
    () => (documentId ? pdfDocumentSource(documentId) : null),
    [documentId],
  )

  useEffect(() => {
    if (!target) return
    setPageNumber(target.page)
  }, [target?.documentId, target?.page])

  useEffect(() => {
    if (!documentId) return
    setNumPages(0)
    setLoadError(null)
  }, [documentId])

  const applyHighlight = useCallback(() => {
    if (!pageRef.current || !target) return
    if (pageNumber !== target.page) {
      clearPdfHighlights(pageRef.current)
      return
    }

    const root = pageRef.current
    if (target.highlightPending || !target.highlightSpans?.length) return

    const tryHighlight = () => highlightSpansInPage(root, target.highlightSpans!)

    if (tryHighlight()) return

    const delays = [0, 50, 150, 350, 700, 1200]
    for (const delay of delays) {
      window.setTimeout(() => tryHighlight(), delay)
    }
  }, [
    pageNumber,
    target?.highlightSpans,
    target?.page,
    target?.highlightKey,
    target?.highlightPending,
  ])

  useEffect(() => {
    applyHighlight()
  }, [applyHighlight])

  const onRenderTextLayerSuccess = useCallback(() => {
    applyHighlight()
  }, [applyHighlight])

  if (!target || !fileSource) {
    return (
      <section className="panel viewer">
        <div className="panel-header">PDF viewer</div>
        <div className="viewer-body">
          <div className="viewer-empty">
            Select a document, or click a citation to open the source.
          </div>
        </div>
      </section>
    )
  }

  const clampPage = (next: number) =>
    Math.max(1, Math.min(numPages || target.page, next))

  return (
    <section className="panel viewer">
      <div className="panel-header">
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            marginRight: 12,
          }}
          title={target.filename}
        >
          {target.filename}
        </span>
        <div className="pdf-controls">
          {target.highlightPending && (
            <span className="highlight-status">Locating…</span>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setPageNumber((p) => clampPage(p - 1))}
            disabled={pageNumber <= 1}
          >
            ‹
          </button>
          <input
            type="number"
            value={pageNumber}
            min={1}
            max={numPages || target.page}
            onChange={(e) => setPageNumber(clampPage(Number(e.target.value) || 1))}
          />
          <span>/ {numPages || '…'}</span>
          <button
            type="button"
            className="btn"
            onClick={() => setPageNumber((p) => clampPage(p + 1))}
            disabled={!numPages || pageNumber >= numPages}
          >
            ›
          </button>
        </div>
      </div>
      <div className="viewer-body">
        {loadError ? (
          <div className="viewer-empty">{loadError}</div>
        ) : (
          <div ref={pageRef} className="pdf-page-wrap">
            <Document
              key={documentId}
              file={fileSource}
              onLoadSuccess={({ numPages: pages }) => {
                setNumPages(pages)
              }}
              onLoadError={(err) => {
                setLoadError(`Failed to load PDF: ${err.message}`)
              }}
              loading={<div className="viewer-empty">Loading PDF…</div>}
              className="pdf-doc"
            >
              <Page
                pageNumber={pageNumber}
                width={680}
                renderAnnotationLayer={false}
                renderTextLayer
                onRenderTextLayerSuccess={onRenderTextLayerSuccess}
              />
            </Document>
          </div>
        )}
      </div>
    </section>
  )
}
