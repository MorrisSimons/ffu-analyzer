import { useMemo, useState, type DragEvent } from 'react'
import {
  categorizeDocuments,
  filterSupportedFiles,
  getDocumentTitle,
  getFileKind,
  type FileKind,
} from '../documentMeta'
import { UploadModal } from './UploadModal'
import type { DocumentSummary } from '../types'

type Props = {
  documents: DocumentSummary[]
  activeId: number | null
  onSelect: (doc: DocumentSummary) => void
  onUpload: (files: File[]) => void
  processing: boolean
}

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
  const [typeFilter, setTypeFilter] = useState<FileKind | 'all'>('all')
  const [dragging, setDragging] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = documents.filter((d) => {
      if (typeFilter !== 'all' && getFileKind(d.filename) !== typeFilter) return false
      if (!q) return true
      const haystack = `${d.filename} ${getDocumentTitle(d.filename)}`.toLowerCase()
      return haystack.includes(q)
    })
    return categorizeDocuments(filtered)
  }, [documents, query, typeFilter])

  const filteredCount = useMemo(
    () => [...grouped.values()].reduce((n, docs) => n + docs.length, 0),
    [grouped],
  )

  const typeCounts = useMemo(() => {
    let excel = 0
    for (const d of documents) if (getFileKind(d.filename) === 'excel') excel += 1
    return { all: documents.length, pdf: documents.length - excel, excel }
  }, [documents])

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setDragging(false)
    if (processing) return
    const files = filterSupportedFiles(e.dataTransfer.files)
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
          title={processing ? 'Indexing in progress' : 'Upload PDF or Excel documents'}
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
              Upload file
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
      {documents.length > 0 && (
        <div className="doc-filters" role="group" aria-label="Filter by file type">
          {(
            [
              ['all', 'All', typeCounts.all],
              ['pdf', 'PDF', typeCounts.pdf],
              ['excel', 'Excel', typeCounts.excel],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              className={`doc-filter${typeFilter === value ? ' active' : ''}`}
              aria-pressed={typeFilter === value}
              onClick={() => setTypeFilter(value)}
            >
              {label}
              <span className="doc-filter-count">{count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="panel-body">
        {processing && documents.length === 0 ? (
          <div className="indexing-state">
            <span className="spinner spinner-lg" aria-hidden="true" />
            <p className="indexing-title">Indexing your documents…</p>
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
              Upload files
            </button>{' '}
            or drag &amp; drop PDF or Excel files here to index the tender package.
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
                  {docs.map((doc) => {
                    const kind = getFileKind(doc.filename)
                    return (
                      <li
                        key={doc.id}
                        className={`doc-item${activeId === doc.id ? ' active' : ''}`}
                        onClick={() => onSelect(doc)}
                        title={doc.filename}
                      >
                        <span className="doc-title">{doc.title}</span>
                        <span className="meta">
                          <span className={`doc-type ${kind}`}>
                            {kind === 'excel' ? 'Excel' : 'PDF'}
                          </span>
                          <span className="meta-dot">·</span>
                          {doc.page_count} {kind === 'excel' ? 'sheets' : 'pages'}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
      {dragging && (
        <div className="drop-overlay">
          <UploadIcon />
          <span>Drop files to index</span>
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
