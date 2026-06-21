import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Chat } from './components/Chat'
import { DocumentList } from './components/DocumentList'
import { PdfViewer } from './components/PdfViewer'
import { getDocuments, uploadDocuments } from './api'
import { loadHighlights } from './utils/highlightCache'
import { extractPageText } from './utils/pdfText'
import type { Citation, DocumentSummary, ViewerTarget } from './types'

function App() {
  const [documents, setDocuments] = useState<DocumentSummary[]>([])
  const [target, setTarget] = useState<ViewerTarget>(null)
  const [processing, setProcessing] = useState(false)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string | null>(null)

  const refreshDocuments = useCallback(async () => {
    try {
      const docs = await getDocuments()
      setDocuments(docs)
      return docs
    } catch (e) {
      setError((e as Error).message)
      return []
    }
  }, [])

  useEffect(() => {
    refreshDocuments()
  }, [refreshDocuments])

  const onUpload = async (files: File[]) => {
    if (!files.length || processing) return
    setProcessing(true)
    setError(null)
    setStatus(`Indexing ${files.length} file${files.length === 1 ? '' : 's'}...`)
    try {
      const result = await uploadDocuments(files)
      if (result.status === 'ok') {
        setStatus(`Indexed ${result.documents} document${result.documents === 1 ? '' : 's'}, ${result.chunks} chunks`)
      } else {
        setStatus('')
        setError(result.message || 'Upload failed')
      }
      await refreshDocuments()
    } catch (e) {
      setError((e as Error).message)
      setStatus('')
    } finally {
      setProcessing(false)
    }
  }

  const onSelectDocument = useCallback((doc: DocumentSummary) => {
    setTarget((prev) => {
      if (prev?.documentId === doc.id && prev.page === 1) return prev
      return { documentId: doc.id, filename: doc.filename, page: 1 }
    })
  }, [])

  const onOpenCitation = useCallback((
    citation: Citation,
    contextText?: string,
    question?: string,
  ) => {
    const requestId = citation.chunk_id

    setTarget({
      documentId: citation.document_id,
      filename: citation.filename,
      page: citation.page,
      contextText,
      highlightKey: requestId,
      highlightPending: true,
    })

    void (async () => {
      try {
        const page_text = await extractPageText(citation.document_id, citation.page)
        const spans = await loadHighlights({
          chunk_id: citation.chunk_id,
          context: contextText,
          question,
          page_text,
        })
        setTarget((prev) => {
          if (prev?.highlightKey !== requestId) return prev
          return {
            ...prev,
            highlightSpans: spans.length ? spans : undefined,
            highlightPending: false,
          }
        })
      } catch {
        setTarget((prev) => {
          if (prev?.highlightKey !== requestId) return prev
          return { ...prev, highlightPending: false }
        })
      }
    })()
  }, [])

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>FFU Analyzer</h1>
          <div className="sub">
            Cited Q&amp;A over Swedish tender documents
          </div>
        </div>
        <div className="header-actions">
          <span className="status">{status}</span>
        </div>
      </header>
      {error && <div className="error-banner">{error}</div>}
      <div className="layout">
        <DocumentList
          documents={documents}
          activeId={target?.documentId ?? null}
          onSelect={onSelectDocument}
          onUpload={onUpload}
          processing={processing}
        />
        <PdfViewer target={target} />
        <div className="chat-column">
          <Chat
            hasIndex={documents.length > 0}
            documents={documents}
            onOpenCitation={onOpenCitation}
          />
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
