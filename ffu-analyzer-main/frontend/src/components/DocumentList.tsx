import { useMemo, useState, type DragEvent } from 'react'
import { categorizeDocuments, getDocumentTitle } from '../documentMeta'
import { UploadModal } from './UploadModal'
import type { DocumentSummary } from '../types'

type Props = {
  documents: DocumentSummary[]
  activeId: number | null
  onSelect: (doc: DocumentSummary) => void
  onUpload: (files: File[]) => void
  processing: boolean
}

const pdfsOnly = (list: FileList | null): File[] =>
  Array.from(list ?? []).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
  )

function UploadIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  )
}

export function DocumentList({
  documents,
  activeId,
  onSelect,
  onUpload,
  processing,
}: Props) {
  const [query, setQuery] = useState('')
  const [dragging, setDragging] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q
      ? documents.filter((d) => {
          const haystack = `${d.filename} ${getDocumentTitle(d.filename)}`.toLowerCase()
          return haystack.includes(q)
        })
      : documents
    return categorizeDocuments(filtered)
  }, [documents, query])

  const filteredCount = useMemo(
    () => [...grouped.values()].reduce((n, docs) => n + docs.length, 0),
    [grouped],
  )

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setDragging(false)
    if (processing) return
    const files = pdfsOnly(e.dataTransfer.files)
    if (files.length) onUpload(files)
  }

  return (
    <aside
      className={`panel${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        if (!processing) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={handleDrop}
    >
      <div className="panel-header">
        <div className="panel-title">
          <span>Documents</span>
          <span className="count-badge">{documents.length}</span>
        </div>
        <button
          type="button"
          className={`upload-btn${processing ? ' is-busy' : ''}`}
          title={processing ? 'Indexing in progress' : 'Upload PDF documents'}
          onClick={() => setUploadOpen(true)}
        >
          {processing ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Indexing…
            </>
          ) : (
            <>
              <UploadIcon />
              Upload PDF
            </>
          )}
        </button>
      </div>
      {processing && <div className="upload-progress" aria-hidden="true" />}
      <div className="doc-search">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search documents..."
        />
      </div>
      <div className="panel-body">
        {processing && documents.length === 0 ? (
          <div className="indexing-state">
            <span className="spinner spinner-lg" aria-hidden="true" />
            <p className="indexing-title">Indexing your PDFs…</p>
            <span className="indexing-sub">
              Extracting text and building the search index.
            </span>
          </div>
        ) : documents.length === 0 ? (
          <div className="empty">
            No documents yet.{' '}
            <button
              type="button"
              className="empty-link"
              onClick={() => setUploadOpen(true)}
            >
              Upload PDFs
            </button>{' '}
            or drag &amp; drop them here to index the tender package.
          </div>
        ) : filteredCount === 0 ? (
          <div className="empty">No matches</div>
        ) : (
          <div className="doc-groups">
            {[...grouped.entries()].map(([category, docs]) => (
              <section key={category.id} className="doc-group">
                <h3 className="doc-group-title">
                  {category.label}
                  <span className="count-badge">{docs.length}</span>
                </h3>
                <ul className="doc-list">
                  {docs.map((doc) => (
                    <li
                      key={doc.id}
                      className={`doc-item${activeId === doc.id ? ' active' : ''}`}
                      onClick={() => onSelect(doc)}
                      title={doc.filename}
                    >
                      <span className="doc-title">{doc.title}</span>
                      <span className="meta">
                        {doc.page_count} pages · {doc.chunk_count} chunks
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
      {dragging && (
        <div className="drop-overlay">
          <UploadIcon />
          <span>Drop PDFs to index</span>
        </div>
      )}
      <UploadModal
        open={uploadOpen}
        processing={processing}
        onClose={() => setUploadOpen(false)}
        onUpload={onUpload}
      />
    </aside>
  )
}
