import { useEffect, useMemo, useState } from 'react'
import { getTimeline } from '../api'
import { getDocumentTitle } from '../documentMeta'
import type { TimelineEvent } from '../types'

const MONTHS_SV = [
  'jan', 'feb', 'mar', 'apr', 'maj', 'jun',
  'jul', 'aug', 'sep', 'okt', 'nov', 'dec',
]

const MONTH_FULL =
  'januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december'

/** Find the first calendar date anywhere in a label and return it as a Date. */
function parseDate(str: string): Date | null {
  let m: RegExpMatchArray | null

  // ISO: 2024-03-15
  m = str.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3])

  // Swedish written with day: 15 mars 2024
  m = str.match(new RegExp(`(\\d{1,2})\\s+(${MONTH_FULL}|${MONTHS_SV.join('|')})\\s+(\\d{4})`, 'i'))
  if (m) {
    const mi = MONTHS_SV.indexOf(m[2].toLowerCase().slice(0, 3))
    if (mi >= 0) return new Date(+m[3], mi, +m[1])
  }

  // Swedish month + year without day: mars 2024
  m = str.match(new RegExp(`(${MONTH_FULL}|${MONTHS_SV.join('|')})\\s+(\\d{4})`, 'i'))
  if (m) {
    const mi = MONTHS_SV.indexOf(m[1].toLowerCase().slice(0, 3))
    if (mi >= 0) return new Date(+m[2], mi, 1)
  }

  // dd/mm/yyyy or dd.mm.yyyy
  m = str.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/)
  if (m) return new Date(+m[3], +m[2] - 1, +m[1])

  // yyyy-mm (not a full ISO date)
  m = str.match(/(\d{4})-(\d{1,2})(?!\d)/)
  if (m && !/(\d{4})-(\d{1,2})-(\d{1,2})/.test(str)) return new Date(+m[1], +m[2] - 1, 1)

  return null
}

function formatDate(d: Date): string {
  return `${d.getDate()} ${MONTHS_SV[d.getMonth()]} ${d.getFullYear()}`
}

type EventType =
  | 'decision'
  | 'deadline'
  | 'start'
  | 'investigation'
  | 'submission'
  | 'other'

function classifyDate(label: string): EventType {
  const l = label.toLowerCase()
  if (/beslut|antagen|tilldel|godkän|avtal/.test(l)) return 'decision'
  if (/senast|deadline|sista|färdigställ|slut|besiktning/.test(l)) return 'deadline'
  if (/start|entreprenad|uppstart|etabler|byggstart/.test(l)) return 'start'
  if (/fält|inventering|undersök|utred|avläsning|garanti/.test(l)) return 'investigation'
  if (/anbud|inlämn|mottagen|kompletter|inkom/.test(l)) return 'submission'
  return 'other'
}

const TYPE_META: Record<EventType, { dot: string; label: string }> = {
  decision: { dot: '#7c3aed', label: 'Beslut' },
  deadline: { dot: '#dc2626', label: 'Deadline' },
  start: { dot: '#2563eb', label: 'Start' },
  investigation: { dot: '#d97706', label: 'Utredning' },
  submission: { dot: '#16a34a', label: 'Anbud' },
  other: { dot: '#78716c', label: 'Övrigt' },
}

const DATE_TOKENS = new RegExp(
  [
    String.raw`\d{4}-\d{1,2}-\d{1,2}`,
    String.raw`\d{1,2}[./]\d{1,2}[./]\d{4}`,
    String.raw`\d{1,2}\s+(?:${MONTH_FULL})\s+\d{4}`,
    String.raw`(?:${MONTH_FULL})\s+\d{4}`,
  ].join('|'),
  'gi',
)

type ParsedEvent = TimelineEvent & {
  _date: Date
  _label: string | null
  _type: EventType
}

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
            const _date = parseDate(ev.date)
            if (!_date) return null
            const _label = ev.date.replace(DATE_TOKENS, '').replace(/\s+/g, ' ').trim()
            return { ...ev, _date, _label: _label || null, _type: classifyDate(ev.date) }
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
            <span className="spinner" /> Extracting key dates…
          </div>
        ) : error ? (
          <div className="empty">{error}</div>
        ) : !hasIndex ? (
          <div className="empty">Upload and index documents to build a timeline.</div>
        ) : events.length === 0 ? (
          <div className="empty">No project dates found in the indexed documents.</div>
        ) : (
          <div className="timeline">
            <div className="timeline-legend">
              {Object.values(TYPE_META).map((t) => (
                <span key={t.label} className="legend-item">
                  <span className="legend-dot" style={{ background: t.dot }} />
                  {t.label}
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
                      const meta = TYPE_META[ev._type]
                      return (
                        <button
                          key={`${ev.document_id}-${ev.date}-${i}`}
                          className="timeline-event"
                          onClick={() => onOpenEvent(ev.document_id, ev.filename, ev.page)}
                          title={`${ev.filename}${ev.page ? ` · s. ${ev.page}` : ''}`}
                        >
                          <span className="event-dot" style={{ background: meta.dot }} />
                          <span className="event-body">
                            <span className="event-top">
                              <span className="event-date">{formatDate(ev._date)}</span>
                              <span
                                className="event-type"
                                style={{ color: meta.dot, borderColor: meta.dot }}
                              >
                                {meta.label}
                              </span>
                            </span>
                            {ev._label && <span className="event-label">{ev._label}</span>}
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
