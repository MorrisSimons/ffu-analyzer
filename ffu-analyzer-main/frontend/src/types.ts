export type DocumentSummary = {
  id: number
  filename: string
  page_count: number
  chunk_count: number
}

export type Citation = {
  index: number
  chunk_id: number
  document_id: number
  filename: string
  page: number
  excerpt: string
  content?: string
  score: number
}

export type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
  citations?: Citation[]
  taggedDocs?: { id: number; filename: string }[]
}

export type ViewerTarget = {
  documentId: number
  filename: string
  page: number
  highlightText?: string
  contextText?: string
  highlightSpans?: string[]
  highlightPending?: boolean
  highlightKey?: number
} | null
