import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Chat } from './components/Chat'
import { DocumentList } from './components/DocumentList'
import { ExcelViewer } from './components/ExcelViewer'
import { LoginGate } from './components/LoginGate'
import { PdfViewer } from './components/PdfViewer'
import { References } from './components/References'
import { Timeline } from './components/Timeline'
import { checkSession, getDocuments, uploadDocuments } from './api'
import { isExcel } from './documentMeta'
import { loadHighlights } from './utils/highlightCache'
import { extractPageText } from './utils/pdfText'
import type { Citation, DocumentSummary, ViewerTarget } from './types'

function App() {
  const [documents, setDocuments] = useState<DocumentSummary[]>([])
  const [target, setTarget] = useState<ViewerTarget>(null)
  const [processing, setProcessing] = useState(false)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [rightView, setRightView] = useState<'chat' | 'references' | 'timeline'>(
    'chat',
  )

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
        if (result.failed?.length) {
          setError(`Could not index: ${result.failed.join(', ')}`)
        }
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

  const onOpenTimelineEvent = useCallback(
    (documentId: number, filename: string, page: number | null) => {
      setTarget({ documentId, filename, page: page ?? 1 })
    },
    [],
  )

  // References panel jumps within the currently open document — keep the doc,
  // just move the viewer to the cited page (and drop any stale highlight).
  const onJumpToReference = useCallback((page: number) => {
    setTarget((prev) =>
      prev ? { documentId: prev.documentId, filename: prev.filename, page } : prev,
    )
  }, [])

  const onOpenCitation = useCallback((
    citation: Citation,
    contextText?: string,
    question?: string,
  ) => {
    const requestId = citation.chunk_id

    // Spreadsheets open in the Excel viewer at the cited worksheet — no PDF.js
    // text layer or highlight round-trip needed.
    if (isExcel(citation.filename)) {
      setTarget({
        documentId: citation.document_id,
        filename: citation.filename,
        page: citation.page,
        highlightKey: requestId,
      })
      return
    }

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
          <h1>
            <span className="brand-accent">FFU</span> Analyzer
          </h1>
          <div className="sub">
            Agentisk AI för svenska upphandlingsdokument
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
        {target && isExcel(target.filename) ? (
          <ExcelViewer target={target} />
        ) : (
          <PdfViewer target={target} />
        )}
        <div className="chat-column">
          <div className="column-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={rightView === 'chat'}
              className={`column-tab${rightView === 'chat' ? ' active' : ''}`}
              onClick={() => setRightView('chat')}
            >
              Chat
            </button>
            <button
              role="tab"
              aria-selected={rightView === 'references'}
              className={`column-tab${rightView === 'references' ? ' active' : ''}`}
              onClick={() => setRightView('references')}
            >
              References
            </button>
            <button
              role="tab"
              aria-selected={rightView === 'timeline'}
              className={`column-tab${rightView === 'timeline' ? ' active' : ''}`}
              onClick={() => setRightView('timeline')}
            >
              Timeline
            </button>
          </div>
          <div className="column-stack">
            <div
              className="column-pane"
              style={{ display: rightView === 'chat' ? 'flex' : 'none' }}
            >
              <Chat
                hasIndex={documents.length > 0}
                documents={documents}
                onOpenCitation={onOpenCitation}
              />
            </div>
            {rightView === 'references' && (
              <div className="column-pane">
                <References
                  documentId={target?.documentId ?? null}
                  filename={target?.filename ?? null}
                  onJump={onJumpToReference}
                />
              </div>
            )}
            {rightView === 'timeline' && (
              <div className="column-pane">
                <Timeline
                  hasIndex={documents.length > 0}
                  onOpenEvent={onOpenTimelineEvent}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Root />)

function Root() {
  const [session, setSession] = useState<{
    authenticated: boolean
    required: boolean
  } | null>(null)

  useEffect(() => {
    checkSession()
      .then(setSession)
      .catch(() => setSession({ authenticated: false, required: true }))
  }, [])

  if (!session) {
    return <div className="login-screen login-loading">Loading…</div>
  }

  if (session.required && !session.authenticated) {
    return (
      <LoginGate
        onSuccess={() => setSession({ authenticated: true, required: true })}
      />
    )
  }

  return <App />
}
