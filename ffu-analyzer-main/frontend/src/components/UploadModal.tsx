import { useEffect, useRef, useState, type DragEvent } from 'react'
import { filterSupportedFiles } from '../documentMeta'

type Props = {
  open: boolean
  processing: boolean
  onClose: () => void
  onUpload: (files: File[]) => void
}

export function UploadModal({ open, processing, onClose, onUpload }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)

  // Close once an upload that we started has finished indexing.
  useEffect(() => {
    if (busy && !processing) {
      setBusy(false)
      onClose()
    }
  }, [busy, processing, onClose])

  // Close on Escape (unless an upload is in flight).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !processing) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, processing, onClose])

  // Reset transient state whenever the modal is reopened.
  useEffect(() => {
    if (!open) {
      setDragging(false)
      setBusy(false)
    }
  }, [open])

  if (!open) return null

  const submit = (files: File[]) => {
    if (!files.length || processing) return
    setBusy(true)
    onUpload(files)
  }

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault()
    setDragging(false)
    submit(filterSupportedFiles(e.dataTransfer.files))
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!processing) onClose()
      }}
    >
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Upload documents"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>Upload documents</h2>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            disabled={processing}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <button
          type="button"
          className={`dropzone${dragging ? ' dragging' : ''}${processing ? ' busy' : ''}`}
          onClick={() => !processing && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            if (!processing) setDragging(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
          }}
          onDrop={handleDrop}
          disabled={processing}
        >
          {processing ? (
            <>
              <span className="spinner spinner-lg" aria-hidden="true" />
              <span className="dropzone-title">Indexing your documents…</span>
              <span className="dropzone-sub">
                Extracting text and building the search index.
              </span>
            </>
          ) : (
            <>
              <svg
                className="dropzone-icon"
                width="40"
                height="40"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span className="dropzone-title">Drag &amp; drop PDF or Excel files here</span>
              <span className="dropzone-sub">or click to browse your files</span>
            </>
          )}
        </button>

        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.xlsx,.xlsm,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          multiple
          hidden
          disabled={processing}
          onChange={(e) => {
            const files = filterSupportedFiles(e.target.files)
            e.target.value = ''
            submit(files)
          }}
        />

        <p className="modal-hint">PDF and Excel (.xlsx) files are supported.</p>
      </div>
    </div>
  )
}
