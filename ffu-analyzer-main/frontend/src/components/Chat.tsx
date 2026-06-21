import {
  ChangeEvent,
  FormEvent,
  KeyboardEvent,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { streamChat } from '../api'
import { prefetchHighlights } from '../utils/highlightCache'
import { citedContext } from '../utils/citationContext'
import { getDocumentTitle, isExcel } from '../documentMeta'
import { extractPageText } from '../utils/pdfText'
import type { ChatMessage, Citation, DocumentSummary } from '../types'
import { CitedMarkdown } from './CitedMarkdown'

type Props = {
  hasIndex: boolean
  documents: DocumentSummary[]
  onOpenCitation: (
    citation: Citation,
    contextText?: string,
    question?: string,
  ) => void
}

const SUGGESTED_PROMPTS = [
  'Vilka krav gäller för belysning?',
  'What are the key deadlines and milestones?',
  'Summarize the geotechnical risks.',
]

const MENTION_RE = /(?:^|\s)@([^\s@]*)$/

export const Chat = memo(function Chat({ hasIndex, documents, onOpenCitation }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [taggedDocs, setTaggedDocs] = useState<DocumentSummary[]>([])
  const [mention, setMention] = useState<{ query: string } | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const mentionMatches = useMemo(() => {
    if (!mention) return []
    const q = mention.query.toLowerCase()
    return documents
      .filter((d) => !taggedDocs.some((t) => t.id === d.id))
      .filter((d) =>
        `${d.filename} ${getDocumentTitle(d.filename)}`.toLowerCase().includes(q),
      )
      .slice(0, 8)
  }, [mention, documents, taggedDocs])

  useEffect(() => {
    setMentionIdx(0)
  }, [mention?.query])

  useEffect(() => {
    if (streaming) return
    const last = messages[messages.length - 1]
    if (last?.role !== 'assistant' || !last.citations?.length) return

    const userQuestion = messages
      .slice(0, -1)
      .reverse()
      .find((m) => m.role === 'user')?.content

    for (const citation of last.citations) {
      // Spreadsheets have no PDF text layer; the Excel viewer highlights cells
      // client-side, so skip the PDF.js prefetch for those citations.
      if (isExcel(citation.filename)) continue
      void extractPageText(citation.document_id, citation.page).then((page_text) =>
        prefetchHighlights({
          chunk_id: citation.chunk_id,
          context: citedContext(last.content, citation.index) ?? citation.excerpt,
          question: userQuestion,
          page_text,
        }),
      )
    }
  }, [streaming, messages])

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    }
  }, [messages, streaming])

  const addTag = (doc: DocumentSummary) => {
    // Strip the trailing "@query" token, preserving a leading space if present.
    setInput((prev) => prev.replace(MENTION_RE, (full) => (full.startsWith(' ') ? ' ' : '')))
    setTaggedDocs((prev) => (prev.some((d) => d.id === doc.id) ? prev : [...prev, doc]))
    setMention(null)
    inputRef.current?.focus()
  }

  const removeTag = (id: number) =>
    setTaggedDocs((prev) => prev.filter((d) => d.id !== id))

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    setInput(value)
    const caret = e.target.selectionStart ?? value.length
    const match = value.slice(0, caret).match(MENTION_RE)
    setMention(match ? { query: match[1] } : null)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (mention && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIdx((i) => (i + 1) % mentionMatches.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        addTag(mentionMatches[mentionIdx])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMention(null)
        return
      }
    }
    if (e.key === 'Backspace' && input === '' && taggedDocs.length > 0) {
      setTaggedDocs((prev) => prev.slice(0, -1))
    }
  }

  const sendMessage = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || streaming || !hasIndex) return
    setInput('')
    setMention(null)
    const pinned = taggedDocs
    setTaggedDocs([])
    const userMessage: ChatMessage = {
      role: 'user',
      content: trimmed,
      taggedDocs: pinned.map((d) => ({ id: d.id, filename: d.filename })),
    }
    const history = messages.map(({ role, content }) => ({ role, content }))
    setMessages((m) => [
      ...m,
      userMessage,
      { role: 'assistant', content: '', citations: [] },
    ])
    setStreaming(true)
    try {
      await streamChat(
        trimmed,
        history,
        {
          onCitations: (citations) =>
            setMessages((m) => {
              const last = m[m.length - 1]
              if (last?.role !== 'assistant') return m
              const updated = [...m]
              updated[updated.length - 1] = { ...last, citations }
              return updated
            }),
          onToken: (token) =>
            setMessages((m) => {
              const last = m[m.length - 1]
              if (last?.role !== 'assistant') return m
              const updated = [...m]
              updated[updated.length - 1] = {
                ...last,
                content: last.content + token,
              }
              return updated
            }),
          onError: (err) =>
            setMessages((m) => {
              const last = m[m.length - 1]
              if (last?.role !== 'assistant') return m
              const updated = [...m]
              updated[updated.length - 1] = {
                ...last,
                content: (last.content || '') + `\n\n_Error: ${err}_`,
              }
              return updated
            }),
        },
        undefined,
        pinned.map((d) => d.id),
      )
    } finally {
      setStreaming(false)
    }
  }

  const send = (e: FormEvent) => {
    e.preventDefault()
    void sendMessage(input)
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <span>Chat</span>
        {messages.length > 0 && (
          <button
            className="btn"
            style={{ padding: '3px 9px', fontSize: 12 }}
            onClick={() => setMessages([])}
            disabled={streaming}
          >
            Clear
          </button>
        )}
      </div>
      <div className="panel-body chat-body" ref={bodyRef}>
        {messages.length === 0 ? (
          <div className="empty">
            {hasIndex
              ? 'Ask anything about the FFU package. Answers cite the source documents.'
              : 'Upload PDFs in the Documents panel to index the tender package.'}
            {hasIndex && (
              <div className="prompt-suggestions">
                <span className="prompt-suggestions-label">Try:</span>
                <div className="prompt-buttons">
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="prompt-btn"
                      disabled={streaming}
                      onClick={() => void sendMessage(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          messages.map((message, i) => {
            const userQuestion = messages
              .slice(0, i)
              .reverse()
              .find((m) => m.role === 'user')?.content

            return (
            <div key={i} className={`message ${message.role}`}>
              <div className="message-bubble">
                {message.role === 'assistant' && !message.content && streaming ? (
                  <span className="thinking">Thinking...</span>
                ) : message.role === 'assistant' ? (
                  <CitedMarkdown
                    content={message.content || ' '}
                    citations={message.citations}
                    onOpenCitation={(citation, contextText) =>
                      onOpenCitation(
                        citation,
                        contextText ??
                          citedContext(message.content, citation.index),
                        userQuestion,
                      )
                    }
                  />
                ) : (
                  <>
                    {message.taggedDocs && message.taggedDocs.length > 0 && (
                      <div className="msg-tagged-docs">
                        {message.taggedDocs.map((d) => (
                          <span key={d.id} className="doc-chip doc-chip-sm" title={d.filename}>
                            @{getDocumentTitle(d.filename)}
                          </span>
                        ))}
                      </div>
                    )}
                    {message.content}
                  </>
                )}
              </div>
              {message.citations && message.citations.length > 0 && (
                <div className="citations">
                  <span className="citations-label">Sources</span>
                  {message.citations.map((c) => (
                    <button
                      key={c.chunk_id}
                      type="button"
                      className="citation"
                      onClick={(e) => {
                        e.preventDefault()
                        onOpenCitation(
                          c,
                          citedContext(message.content, c.index),
                          userQuestion,
                        )
                      }}
                      title={c.excerpt}
                    >
                      <span className="num">{c.index}</span>
                      <span className="name">
                        {c.filename} · p.{c.page}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            )
          })
        )}
      </div>
      <form className="chat-form" onSubmit={send}>
        <div className="chat-input-wrap">
          {taggedDocs.length > 0 && (
            <div className="tagged-docs">
              {taggedDocs.map((d) => (
                <span key={d.id} className="doc-chip" title={d.filename}>
                  <span className="doc-chip-name">@{getDocumentTitle(d.filename)}</span>
                  <button
                    type="button"
                    className="doc-chip-x"
                    aria-label={`Remove ${d.filename}`}
                    onClick={() => removeTag(d.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {mention && mentionMatches.length > 0 && (
            <ul className="mention-dropdown" role="listbox">
              {mentionMatches.map((d, i) => (
                <li
                  key={d.id}
                  role="option"
                  aria-selected={i === mentionIdx}
                  className={`mention-item${i === mentionIdx ? ' active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    addTag(d)
                  }}
                  onMouseEnter={() => setMentionIdx(i)}
                >
                  <span className="mention-name">{getDocumentTitle(d.filename)}</span>
                  <span className="mention-file">{d.filename}</span>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={inputRef}
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder={
              hasIndex
                ? 'Ask anything… (@ to attach a doc)'
                : 'Index documents to enable chat'
            }
            disabled={!hasIndex || streaming}
          />
        </div>
        <button
          className="btn btn-primary"
          type="submit"
          disabled={!hasIndex || streaming || !input.trim()}
        >
          Send
        </button>
      </form>
    </section>
  )
})
