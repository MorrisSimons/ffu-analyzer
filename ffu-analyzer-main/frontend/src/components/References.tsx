import { useEffect, useMemo, useState } from 'react'
import { getDocumentReferences } from '../api'
import { getDocumentTitle } from '../documentMeta'
import type { DocumentReference } from '../types'

const KIND_LABELS: Record<string, string> = {
  drawing: 'Ritningar & dokument',
  standard: 'Standarder',
}
// Display order for the grouped sections.
const KIND_ORDER = ['drawing', 'standard']

type Props = {
  documentId: number | null
  filename: string | null
  onJump: (page: number) => void
}

export function References({ documentId, filename, onJump }: Props) {
  const [refs, setRefs] = useState<DocumentReference[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (documentId == null) {
      setRefs([])
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setQuery('')
    getDocumentReferences(documentId)
      .then((data) => !cancelled && setRefs(data.references))
      .catch((e) => !cancelled && setError((e as Error).message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [documentId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? refs.filter((r) => r.code.toLowerCase().includes(q)) : refs
  }, [refs, query])

  const groups = useMemo(() => {
    const byKind = new Map<string, DocumentReference[]>()
    for (const r of filtered) {
      const list = byKind.get(r.kind) ?? []
      list.push(r)
      byKind.set(r.kind, list)
    }
    return KIND_ORDER.filter((k) => byKind.has(k)).map((k) => ({
      kind: k,
      label: KIND_LABELS[k] ?? k,
      items: byKind.get(k)!,
    }))
  }, [filtered])

  return (
    <section className="panel">
      <div className="panel-header">
        <span>References</span>
        {refs.length > 0 && (
          <span className="count-badge" title={`${refs.length} references detected`}>
            {refs.length}
          </span>
        )}
      </div>
      <div className="panel-body">
        {documentId == null ? (
          <div className="empty">
            Open a document to see the drawings and standards it references.
          </div>
        ) : loading ? (
          <div className="empty">
            <span className="spinner" /> Scanning references…
          </div>
        ) : error ? (
          <div className="empty">{error}</div>
        ) : refs.length === 0 ? (
          <div className="empty">
            No drawing or standard references found in this document.
          </div>
        ) : (
          <div className="refs">
            {filename && (
              <div className="refs-source">
                <span className="refs-source-label">References in</span>
                <span className="refs-source-doc" title={filename}>
                  {getDocumentTitle(filename)}
                </span>
              </div>
            )}
            <div className="doc-search refs-search">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter codes…"
              />
            </div>
            {groups.length === 0 ? (
              <div className="empty">No codes match “{query}”.</div>
            ) : (
              groups.map((g) => (
                <section key={g.kind} className="refs-group">
                  <h3 className="refs-group-title">
                    {g.label}
                    <span className="count-badge">{g.items.length}</span>
                  </h3>
                  <ul className="refs-list">
                    {g.items.map((r) => (
                      <li key={`${r.kind}:${r.code}`} className="ref-item">
                        <button
                          type="button"
                          className="ref-code"
                          title={`Jump to page ${r.pages[0]}`}
                          onClick={() => onJump(r.pages[0])}
                        >
                          {r.code}
                        </button>
                        <span className="ref-pages">
                          {r.pages.map((p) => (
                            <button
                              key={p}
                              type="button"
                              className="ref-page"
                              title={`Go to page ${p}`}
                              onClick={() => onJump(p)}
                            >
                              s.{p}
                            </button>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  )
}
