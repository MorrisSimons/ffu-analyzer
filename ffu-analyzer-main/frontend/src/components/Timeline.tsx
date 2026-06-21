import { useEffect, useMemo, useState } from 'react'
import { getTimeline } from '../api'
import { getDocumentTitle } from '../documentMeta'
import type { TimelineEvent } from '../types'

const MONTHS_SV = [
  'jan', 'feb', 'mar', 'apr', 'maj', 'jun',
  'jul', 'aug', 'sep', 'okt', 'nov', 'dec',
]

// Dates are embedded in the PDFs as ISO strings (YYYY-MM-DD or YYYY-MM) by the
// vision tagger, so the frontend just parses ISO — no natural-language parsing.
function parseISO(iso: string): { date: Date; hasDay: boolean } | null {
  const m = iso.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/)
  if (!m) return null
  const year = +m[1]
  const month = +m[2] - 1
  if (month < 0 || month > 11) return null
  if (m[3]) return { date: new Date(year, month, +m[3]), hasDay: true }
  return { date: new Date(year, month, 1), hasDay: false }
}

function formatDate(d: Date, hasDay: boolean): string {
  const md = `${MONTHS_SV[d.getMonth()]} ${d.getFullYear()}`
  return hasDay ? `${d.getDate()} ${md}` : md
}

// The six tags are assigned by the vision model; map each to a dot color.
const TAG_META: Record<string, { dot: string }> = {
  Beslut: { dot: '#7c3aed' },
  Deadline: { dot: '#dc2626' },
  Start: { dot: '#2563eb' },
  Utredning: { dot: '#d97706' },
  Anbud: { dot: '#16a34a' },
  Övrigt: { dot: '#78716c' },
}
const FALLBACK_DOT = '#78716c'

type ParsedEvent = TimelineEvent & { _date: Date; _hasDay: boolean }

type Props = {
  hasIndex: boolean
  onOpenEvent: (documentId: number, filename: string, page: number | null) => void
}

export function Timeline({ hasIndex, onOpenEvent }: Props) {
  const [events, setEvents] = useState<ParsedEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!hasIndex) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    getTimeline()
      .then((data) => {
        if (cancelled) return
        const parsed = data
          .map((ev): ParsedEvent | null => {
            const iso = parseISO(ev.date)
            if (!iso) return null
            return { ...ev, _date: iso.date, _hasDay: iso.hasDay }
          })
          .filter((ev): ev is ParsedEvent => ev !== null)
          // Newest at the top, earliest ("början") at the bottom.
          .sort((a, b) => b._date.getTime() - a._date.getTime())
        setEvents(parsed)
      })
      .catch((e) => !cancelled && setError((e as Error).message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [hasIndex])

  const groups = useMemo(() => {
    const out: { key: string; label: string; events: ParsedEvent[] }[] = []
    let lastKey = ''
    for (const ev of events) {
      const key = `${ev._date.getFullYear()}-${ev._date.getMonth()}`
      if (key !== lastKey) {
        const month = MONTHS_SV[ev._date.getMonth()]
        out.push({
          key,
          label: `${month.charAt(0).toUpperCase() + month.slice(1)} ${ev._date.getFullYear()}`,
          events: [],
        })
        lastKey = key
      }
      out[out.length - 1].events.push(ev)
    }
    return out
  }, [events])

  const docCount = useMemo(
    () => new Set(events.map((e) => e.document_id)).size,
    [events],
  )

  const legendTags = useMemo(() => {
    const present = new Set(events.map((e) => e.tag))
    return Object.keys(TAG_META).filter((t) => present.has(t))
  }, [events])

  return (
    <section className="panel">
      <div className="panel-header">
        <span>Timeline</span>
        {events.length > 0 && (
          <span className="count-badge" title={`${events.length} dates across ${docCount} documents`}>
            {events.length} · {docCount} dok
          </span>
        )}
      </div>
      <div className="panel-body">
        {loading ? (
          <div className="empty">
            <span className="spinner" /> Loading dates…
          </div>
        ) : error ? (
          <div className="empty">{error}</div>
        ) : !hasIndex ? (
          <div className="empty">Upload and index documents to build a timeline.</div>
        ) : events.length === 0 ? (
          <div className="empty">No tagged dates found in the documents.</div>
        ) : (
          <div className="timeline">
            <div className="timeline-legend">
              {legendTags.map((tag) => (
                <span key={tag} className="legend-item">
                  <span className="legend-dot" style={{ background: TAG_META[tag].dot }} />
                  {tag}
                </span>
              ))}
            </div>

            <div className="timeline-track">
              {groups.map((group) => (
                <div key={group.key} className="timeline-group">
                  <div className="timeline-month">
                    <span className="month-node" />
                    <span className="month-label">{group.label}</span>
                  </div>

                  <div className="timeline-events">
                    {group.events.map((ev, i) => {
                      const dot = TAG_META[ev.tag]?.dot ?? FALLBACK_DOT
                      return (
                        <button
                          key={`${ev.document_id}-${ev.date}-${ev.name}-${i}`}
                          className="timeline-event"
                          onClick={() => onOpenEvent(ev.document_id, ev.filename, ev.page)}
                          title={`${ev.filename}${ev.page ? ` · s. ${ev.page}` : ''}`}
                        >
                          <span className="event-dot" style={{ background: dot }} />
                          <span className="event-body">
                            <span className="event-top">
                              <span className="event-date">
                                {formatDate(ev._date, ev._hasDay)}
                              </span>
                              <span
                                className="event-type"
                                style={{ color: dot, borderColor: dot }}
                              >
                                {ev.tag}
                              </span>
                            </span>
                            {ev.name && <span className="event-label">{ev.name}</span>}
                            <span className="event-source">
                              {getDocumentTitle(ev.filename)}
                              {ev.page && <span className="event-page">s. {ev.page}</span>}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
