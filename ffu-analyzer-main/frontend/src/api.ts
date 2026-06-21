import type {
  Citation,
  DocumentReferences,
  DocumentSummary,
  ExcelWorkbook,
  TimelineEvent,
} from './types'

/** Vite dev proxies `/api` → backend; production static build hits routes directly. */
const API = import.meta.env.DEV ? '/api' : ''

const fetchOpts: RequestInit = { credentials: 'include' }

export type SessionInfo = {
  authenticated: boolean
  required: boolean
}

export async function checkSession(): Promise<SessionInfo> {
  const res = await fetch(`${API}/auth/session`, fetchOpts)
  if (!res.ok) throw new Error(`Session check failed (${res.status})`)
  return res.json()
}

export async function login(password: string): Promise<void> {
  const res = await fetch(`${API}/auth/login`, {
    ...fetchOpts,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  if (res.ok) return
  if (res.status === 429) {
    const retry = res.headers.get('Retry-After')
    throw new Error(
      retry
        ? `Too many attempts. Try again in ${retry}s.`
        : 'Too many attempts. Try again shortly.',
    )
  }
  throw new Error('Wrong password — try again.')
}

export async function getDocuments(): Promise<DocumentSummary[]> {
  const res = await fetch(`${API}/documents`, fetchOpts)
  if (!res.ok) throw new Error(`Failed to load documents (${res.status})`)
  return res.json()
}

export async function getExcelWorkbook(documentId: number): Promise<ExcelWorkbook> {
  let lastStatus = 0
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${API}/documents/${documentId}/excel`, fetchOpts)
    lastStatus = res.status
    if (res.ok) return res.json()
    if (attempt === 0 && (res.status === 502 || res.status === 503)) {
      await new Promise((r) => setTimeout(r, 1200))
      continue
    }
    break
  }
  throw new Error(`Failed to load spreadsheet (${lastStatus})`)
}

export async function getTimeline(): Promise<TimelineEvent[]> {
  const res = await fetch(`${API}/timeline`, fetchOpts)
  if (!res.ok) throw new Error(`Failed to load timeline (${res.status})`)
  return res.json()
}

export async function uploadDocuments(files: File[]): Promise<{
  status: string
  documents?: number
  chunks?: number
  message?: string
  failed?: string[]
}> {
  const form = new FormData()
  for (const file of files) form.append('files', file)
  const res = await fetch(`${API}/upload`, { ...fetchOpts, method: 'POST', body: form })
  if (!res.ok) throw new Error(`Upload failed (${res.status})`)
  return res.json()
}

export function documentFileUrl(documentId: number): string {
  return `${API}/documents/${documentId}/file`
}

export function pdfDocumentSource(documentId: number): {
  url: string
  withCredentials: true
} {
  return { url: documentFileUrl(documentId), withCredentials: true }
}

export async function getDocumentReferences(
  documentId: number,
): Promise<DocumentReferences> {
  const res = await fetch(`${API}/documents/${documentId}/references`, fetchOpts)
  if (!res.ok) throw new Error(`Failed to load references (${res.status})`)
  return res.json()
}

export async function getChunkContent(chunkId: number): Promise<string | null> {
  const res = await fetch(`${API}/chunks/${chunkId}`, fetchOpts)
  if (!res.ok) return null
  const data = (await res.json()) as { content?: string }
  return data.content ?? null
}

export async function fetchHighlights(body: {
  chunk_id: number
  context?: string
  question?: string
  page_text?: string
}): Promise<string[]> {
  const res = await fetch(`${API}/highlights`, {
    ...fetchOpts,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) return []
  const data = (await res.json()) as { spans?: string[] }
  return data.spans ?? []
}

export type StreamEvents = {
  onCitations?: (citations: Citation[]) => void
  onToken?: (token: string) => void
  onDone?: () => void
  onError?: (err: string) => void
}

export async function streamChat(
  message: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  handlers: StreamEvents,
  signal?: AbortSignal,
  documentIds: number[] = [],
): Promise<void> {
  const res = await fetch(`${API}/chat/stream`, {
    ...fetchOpts,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history, document_ids: documentIds }),
    signal,
  })
  if (!res.ok || !res.body) {
    handlers.onError?.(`Chat failed (${res.status})`)
    return
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let sep: number
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      const lines = raw.split('\n')
      let event = 'message'
      let data = ''
      for (const line of lines) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data += line.slice(5).trim()
      }
      if (!data) continue
      try {
        const parsed = JSON.parse(data)
        if (event === 'citations') handlers.onCitations?.(parsed)
        else if (event === 'token') handlers.onToken?.(parsed)
        else if (event === 'error') handlers.onError?.(parsed)
        else if (event === 'done') handlers.onDone?.()
      } catch {
        // ignore parse errors
      }
    }
  }
  handlers.onDone?.()
}
