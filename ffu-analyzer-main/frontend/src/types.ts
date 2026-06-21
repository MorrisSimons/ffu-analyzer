export type DocumentSummary = {
  id: number
  filename: string
  page_count: number
  chunk_count: number
}

export type ExcelSheet = {
  name: string
  page: number
  rows: string[][]
  truncated: boolean
}

export type ExcelWorkbook = {
  filename: string
  sheets: ExcelSheet[]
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

export type DocumentReference = {
  code: string
  kind: 'drawing' | 'standard'
  pages: number[]
}

export type DocumentReferences = {
  document_id: number
  filename: string
  references: DocumentReference[]
  total: number
}

export type TimelineEvent = {
  tag: string
  name: string
  date: string // ISO 8601: YYYY-MM-DD or YYYY-MM
  page: number | null
  document_id: number
  filename: string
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
