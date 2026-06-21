import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Chat } from './components/Chat'
import { DocumentList } from './components/DocumentList'
import { PdfViewer } from './components/PdfViewer'
import { getDocuments, getChunkContent, uploadDocuments } from './api'
import type { Citation, DocumentSummary, ViewerTarget } from './types'

function App() {
  const mountCount = useRef(0)
  const [documents, setDocuments] = useState<DocumentSummary[]>([])
  const [target, setTarget] = useState<ViewerTarget>(null)
  const [processing, setProcessing] = useState(false)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    mountCount.current += 1
    // #region agent log
    fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'main.tsx:App.mount',message:'App mounted',data:{mountCount:mountCount.current},timestamp:Date.now(),hypothesisId:'H3'})}).catch(()=>{});
    // #endregion

    const onWindowError = (event: ErrorEvent) => {
      // #region agent log
      fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'main.tsx:window.error',message:'Uncaught window error',data:{message:event.message,filename:event.filename,lineno:event.lineno},timestamp:Date.now(),hypothesisId:'H5'})}).catch(()=>{});
      // #endregion
    }
    window.addEventListener('error', onWindowError)
    return () => window.removeEventListener('error', onWindowError)
  }, [])

  useEffect(() => {
    // #region agent log
    fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'main.tsx:target.effect',message:'Target state changed',data:{target},timestamp:Date.now(),hypothesisId:'H2'})}).catch(()=>{});
    // #endregion
  }, [target])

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

  const onOpenCitation = useCallback((citation: Citation, contextText?: string) => {
    // #region agent log
    fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'main.tsx:onOpenCitation',message:'Citation click handler',data:{document_id:citation.document_id,page:citation.page,filename:citation.filename,index:citation.index,types:{document_id:typeof citation.document_id,page:typeof citation.page}},timestamp:Date.now(),hypothesisId:'H1'})}).catch(()=>{});
    // #endregion

    const setViewerTarget = (highlightText: string) => {
      setTarget((prev) => {
        if (
          prev?.documentId === citation.document_id &&
          prev.page === citation.page &&
          prev.highlightKey === citation.chunk_id &&
          prev.highlightText === highlightText &&
          prev.contextText === contextText
        ) {
          return prev
        }
        return {
          documentId: citation.document_id,
          filename: citation.filename,
          page: citation.page,
          highlightText,
          contextText,
          highlightKey: citation.chunk_id,
        }
      })
    }

    const highlightText = citation.content || citation.excerpt
    setViewerTarget(highlightText)

    if (!citation.content) {
      void getChunkContent(citation.chunk_id).then((content) => {
        if (content) setViewerTarget(content)
      })
    }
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
          <Chat hasIndex={documents.length > 0} onOpenCitation={onOpenCitation} />
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
