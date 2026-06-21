import { memo, useMemo, type MouseEvent, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import type { Citation } from '../types'

type Props = {
  content: string
  citations?: Citation[]
  onOpenCitation: (citation: Citation, contextText?: string) => void
}

function childText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children).trim()
  }
  if (Array.isArray(children)) {
    return children.map(childText).join('').trim()
  }
  return ''
}

function citationIndexFromHref(
  href: string | undefined,
  children: ReactNode,
): number | null {
  if (href?.startsWith('#cite-')) {
    const index = Number(href.slice(6))
    return Number.isFinite(index) ? index : null
  }
  if (href?.startsWith('cite:')) {
    const index = Number(href.slice(5))
    return Number.isFinite(index) ? index : null
  }
  const text = childText(children)
  if ((!href || href === '' || href === '#') && /^\d+$/.test(text)) {
    return Number(text)
  }
  return null
}

function lineContext(content: string, citeIndex: number): string | undefined {
  for (const line of content.split('\n')) {
    if (
      line.includes(`[#cite-${citeIndex}]`) ||
      line.includes(`[${citeIndex}](#cite-${citeIndex})`) ||
      line.includes(`[${citeIndex}]`)
    ) {
      const cleaned = line
        .replace(new RegExp(`\\[${citeIndex}\\]\\(#cite-${citeIndex}\\)`, 'g'), '')
        .replace(new RegExp(`\\[${citeIndex}\\]`, 'g'), '')
        .replace(/^[-*•]\s*/, '')
        .replace(/\*\*/g, '')
        .replace(/^[^:]+:\s*/, (prefix) => {
          const label = prefix.replace(/:\s*$/, '').trim()
          return label.length <= 40 ? '' : prefix
        })
        .trim()
      if (cleaned.length >= 20) return cleaned
    }
  }
  return undefined
}
function preprocessCitationLinks(content: string): string {
  // Use hash links — react-markdown strips non-http schemes like cite:
  return content.replace(/\[(\d+)\](?!\()/g, '[$1](#cite-$1)')
}

export const CitedMarkdown = memo(function CitedMarkdown({
  content,
  citations,
  onOpenCitation,
}: Props) {
  const processed = useMemo(() => preprocessCitationLinks(content), [content])

  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const citeIndex = citationIndexFromHref(href, children)
        if (citeIndex !== null) {
          const cite = citations?.find((c) => c.index === citeIndex)
          if (cite) {
            return (
              <button
                type="button"
                className="inline-citation"
                onClick={(e) => {
                  e.preventDefault()
                  // #region agent log
                  fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'CitedMarkdown.tsx:cite.click',message:'Citation button clicked',data:{citeIndex,href:href??null,document_id:cite.document_id,page:cite.page},timestamp:Date.now(),hypothesisId:'H7',runId:'post-fix-2'})}).catch(()=>{});
                  // #endregion
                  onOpenCitation(
                    cite,
                    lineContext(processed, citeIndex) ??
                      lineContext(content, citeIndex),
                  )
                }}
                title={`${cite.filename} · p.${cite.page}`}
              >
                {citeIndex}
              </button>
            )
          }
          return (
            <span className="inline-citation-missing">[{citeIndex}]</span>
          )
        }

        return (
          <a
            href={href}
            className="md-link"
            onClick={(e: MouseEvent<HTMLAnchorElement>) => {
              e.preventDefault()
              // #region agent log
              fetch('http://127.0.0.1:7524/ingest/cc5a99cc-f95c-4f82-87bd-a7b52e597ff7',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'47a8df'},body:JSON.stringify({sessionId:'47a8df',location:'CitedMarkdown.tsx:md-link.click',message:'Markdown link clicked',data:{href:href??null},timestamp:Date.now(),hypothesisId:'H6',runId:'post-fix-2'})}).catch(()=>{});
              // #endregion
              if (href && /^https?:\/\//i.test(href)) {
                window.open(href, '_blank', 'noopener,noreferrer')
              }
            }}
          >
            {children}
          </a>
        )
      },
    }),
    [citations, content, onOpenCitation, processed],
  )

  return (
    <div className="cited-markdown">
      <ReactMarkdown components={components}>{processed}</ReactMarkdown>
    </div>
  )
})
