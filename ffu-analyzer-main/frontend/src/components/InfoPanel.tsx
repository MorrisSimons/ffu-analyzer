import { useEffect, useState } from 'react'
import { getExtract } from '../api'
import type { Citation, ExtractField, ExtractRisk, ExtractSummary } from '../types'

type Props = {
  hasIndex: boolean
  onOpenCitation: (citation: Citation) => void
}

function fieldToCitation(field: ExtractField): Citation | null {
  if (!field.document_id || !field.filename || !field.page) return null
  return {
    index: 0,
    chunk_id: 0,
    document_id: field.document_id,
    filename: field.filename,
    page: field.page,
    excerpt: field.value || '',
    score: 0,
  }
}

function riskToCitation(risk: ExtractRisk): Citation | null {
  if (!risk.document_id || !risk.filename || !risk.page) return null
  return {
    index: 0,
    chunk_id: 0,
    document_id: risk.document_id,
    filename: risk.filename,
    page: risk.page,
    excerpt: risk.text,
    score: 0,
  }
}

function FieldRow({
  label,
  field,
  onOpen,
}: {
  label: string
  field: ExtractField | null | undefined
  onOpen: (c: Citation) => void
}) {
  if (!field?.value) {
    return (
      <div className="info-row">
        <span className="info-label">{label}</span>
        <span className="info-value muted">Not found in documents</span>
      </div>
    )
  }
  const cite = fieldToCitation(field)
  return (
    <div className="info-row">
      <span className="info-label">{label}</span>
      {cite ? (
        <button type="button" className="info-value info-link" onClick={() => onOpen(cite)}>
          {field.value}
          <span className="info-source">
            {field.filename} · p.{field.page}
          </span>
        </button>
      ) : (
        <span className="info-value">{field.value}</span>
      )}
    </div>
  )
}

export function InfoPanel({ hasIndex, onOpenCitation }: Props) {
  const [data, setData] = useState<ExtractSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!hasIndex) {
      setData(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    getExtract()
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [hasIndex])

  if (!hasIndex) return null

  return (
    <section className="info-panel">
      <div className="info-panel-header">
        <span>Key information</span>
        {loading && <span className="info-loading">Reading FFU…</span>}
      </div>
      <div className="info-panel-body">
        {error && <div className="info-error">{error}</div>}
        {loading && !data && (
          <div className="info-skeleton">
            <div className="sk-line" />
            <div className="sk-line short" />
            <div className="sk-line" />
          </div>
        )}
        {data?.status === 'ok' && (
          <>
            <FieldRow
              label="Deadline"
              field={data.submission_deadline}
              onOpen={onOpenCitation}
            />
            <FieldRow
              label="Authority"
              field={data.contracting_authority}
              onOpen={onOpenCitation}
            />
            <FieldRow
              label="Scope"
              field={data.project_summary}
              onOpen={onOpenCitation}
            />
            {data.key_risks && data.key_risks.length > 0 && (
              <div className="info-risks">
                <span className="info-label">Risks to verify</span>
                <ul>
                  {data.key_risks.map((risk, i) => {
                    const cite = riskToCitation(risk)
                    return (
                      <li key={i}>
                        {cite ? (
                          <button
                            type="button"
                            className="info-risk-link"
                            onClick={() => onOpenCitation(cite)}
                          >
                            {risk.text}
                          </button>
                        ) : (
                          risk.text
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </>
        )}
        {data?.status === 'empty' && (
          <div className="info-empty">{data.message}</div>
        )}
      </div>
    </section>
  )
}
