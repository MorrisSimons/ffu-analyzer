import { FormEvent, memo, useEffect, useRef, useState } from 'react'
import { streamChat } from '../api'
import { citedContext } from '../utils/citationContext'
import { prefetchHighlights } from '../utils/highlightCache'
import { extractPageText } from '../utils/pdfText'
import type { ChatMessage, Citation } from '../types'
import { CitedMarkdown } from './CitedMarkdown'

type Props = {
  hasIndex: boolean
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

export const Chat = memo(function Chat({ hasIndex, onOpenCitation }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (streaming) return
    const last = messages[messages.length - 1]
    if (last?.role !== 'assistant' || !last.citations?.length) return

    const userQuestion = messages
      .slice(0, -1)
      .reverse()
      .find((m) => m.role === 'user')?.content

    for (const citation of last.citations) {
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

  const sendMessage = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || streaming || !hasIndex) return
    setInput('')
    const userMessage: ChatMessage = { role: 'user', content: trimmed }
    const history = messages.map(({ role, content }) => ({ role, content }))
    setMessages((m) => [
      ...m,
      userMessage,
      { role: 'assistant', content: '', citations: [] },
    ])
    setStreaming(true)
    try {
      await streamChat(trimmed, history, {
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
      })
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
                  message.content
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
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            hasIndex ? 'Ask about the FFU documents...' : 'Index documents to enable chat'
          }
          disabled={!hasIndex || streaming}
        />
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
