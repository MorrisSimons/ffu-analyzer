import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { documentFileUrl } from '../api'
import type { ViewerTarget } from '../types'
import { clearPdfHighlights, highlightExcerptInPage } from '../utils/pdfHighlight'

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
  const fileUrl = useMemo(
    () => (documentId ? documentFileUrl(documentId) : null),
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
    if (!pageRef.current || !target?.highlightText) return
    if (pageNumber !== target.page) {
      clearPdfHighlights(pageRef.current)
      return
    }

    const root = pageRef.current
    const text = target.highlightText

    const tryHighlight = () =>
      highlightExcerptInPage(root, text, target.contextText)

    if (tryHighlight()) return

    // Text layer can finish painting slightly after the success callback.
    requestAnimationFrame(() => {
      if (!tryHighlight()) {
        window.setTimeout(() => tryHighlight(), 100)
      }
    })
  }, [
    pageNumber,
    target?.highlightText,
    target?.contextText,
    target?.page,
    target?.highlightKey,
  ])

  useEffect(() => {
    applyHighlight()
  }, [applyHighlight])

  const onRenderTextLayerSuccess = useCallback(() => {
    applyHighlight()
  }, [applyHighlight])

  if (!target || !fileUrl) {
    // #region agent log
    fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'PdfViewer.tsx:empty',message:'Rendering empty viewer',data:{target,fileUrl,documentId},timestamp:Date.now(),hypothesisId:'H2'})}).catch(()=>{});
    // #endregion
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

  // #region agent log
  fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'PdfViewer.tsx:render',message:'Rendering PDF viewer',data:{documentId,pageNumber,numPages,loadError,fileUrl},timestamp:Date.now(),hypothesisId:'H4'})}).catch(()=>{});
  // #endregion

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
              file={fileUrl}
              onLoadSuccess={({ numPages: pages }) => {
                setNumPages(pages)
                // #region agent log
                fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'PdfViewer.tsx:onLoadSuccess',message:'PDF loaded',data:{documentId,pages,pageNumber},timestamp:Date.now(),hypothesisId:'H4'})}).catch(()=>{});
                // #endregion
              }}
              onLoadError={(err) => {
                setLoadError(`Failed to load PDF: ${err.message}`)
                // #region agent log
                fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'PdfViewer.tsx:onLoadError',message:'PDF load failed',data:{documentId,fileUrl,error:err.message},timestamp:Date.now(),hypothesisId:'H1'})}).catch(()=>{});
                // #endregion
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
