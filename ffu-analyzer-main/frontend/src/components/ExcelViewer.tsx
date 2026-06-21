import { useEffect, useState } from 'react'
import { getExcelWorkbook } from '../api'
import type { ExcelWorkbook, ViewerTarget } from '../types'

type Props = {
  target: ViewerTarget
}

const workbookCache = new Map<number, Promise<ExcelWorkbook>>()

function loadWorkbook(documentId: number): Promise<ExcelWorkbook> {
  let pending = workbookCache.get(documentId)
  if (!pending) {
    pending = getExcelWorkbook(documentId)
    workbookCache.set(documentId, pending)
  }
  return pending
}

export function ExcelViewer({ target }: Props) {
  const [workbook, setWorkbook] = useState<ExcelWorkbook | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeSheet, setActiveSheet] = useState(1)

  const documentId = target?.documentId ?? null

  useEffect(() => {
    if (documentId == null) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setWorkbook(null)
    loadWorkbook(documentId)
      .then((wb) => {
        if (!cancelled) {
          setWorkbook(wb)
          setLoading(false)
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError((e as Error).message)
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [documentId])

  // A citation's page number is its worksheet index, so open that sheet.
  useEffect(() => {
    setActiveSheet(Math.max(1, target?.page ?? 1))
  }, [target?.documentId, target?.page, target?.highlightKey])

  const sheetCount = workbook?.sheets.length ?? 0
  const clampedActive = sheetCount
    ? Math.min(Math.max(1, activeSheet), sheetCount)
    : activeSheet
  const sheet = workbook?.sheets[clampedActive - 1] ?? null

  if (!target) {
    return (
      <section className="panel viewer">
        <div className="panel-header">Document viewer</div>
        <div className="viewer-body">
          <div className="viewer-empty">
            Select a document, or click a citation to open the source.
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="panel viewer excel-viewer">
      <div className="panel-header excel-header">
        <span className="excel-filename" title={target.filename}>
          {target.filename}
        </span>
        {sheet && (
          <span className="excel-sheet-meta">
            {sheet.rows.length} row{sheet.rows.length === 1 ? '' : 's'}
            {sheet.truncated ? ' · truncated' : ''}
          </span>
        )}
      </div>
      {workbook && workbook.sheets.length > 0 && (
        <div className="excel-tabs" role="tablist">
          {workbook.sheets.map((s) => (
            <button
              key={s.page}
              type="button"
              role="tab"
              aria-selected={s.page === clampedActive}
              className={`excel-tab${s.page === clampedActive ? ' active' : ''}`}
              onClick={() => setActiveSheet(s.page)}
              title={s.name}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="excel-body">
        {loading ? (
          <div className="viewer-empty">Loading spreadsheet…</div>
        ) : error ? (
          <div className="viewer-empty">{error}</div>
        ) : !sheet ? (
          <div className="viewer-empty">This workbook has no readable sheets.</div>
        ) : sheet.rows.length === 0 ? (
          <div className="viewer-empty">This sheet is empty.</div>
        ) : (
          <table className="excel-table">
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={r}>
                  <td className="excel-rownum">{r + 1}</td>
                  {row.map((cell, c) => (
                    <td key={c}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
