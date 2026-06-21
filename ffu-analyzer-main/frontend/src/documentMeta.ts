import type { DocumentSummary } from './types'

export type DocumentCategory = {
  id: string
  label: string
  sortOrder: number
}

export type CategorizedDocument = DocumentSummary & {
  title: string
  category: DocumentCategory
}

const CATEGORIES: Record<string, DocumentCategory> = {
  '09': { id: '09', label: 'AF — Administrative provisions', sortOrder: 1 },
  kfu: { id: 'kfu', label: 'KFU — Revisions', sortOrder: 2 },
  '10': { id: '10', label: 'Mängdbeskrivning', sortOrder: 3 },
  '12': { id: '12', label: 'Ritningsförteckning', sortOrder: 4 },
  '13': { id: '13', label: 'Bilagor', sortOrder: 5 },
  other: { id: 'other', label: 'Other', sortOrder: 99 },
}

const SECTION_PREFIX = /^(\d{1,2})\.(\d+)/
const KFU_PREFIX = /^kfu\s*(\d+)/i
const DOC_EXTENSION = /\.(pdf|xlsx|xlsm|xls)$/i

const UPLOAD_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
])

export type FileKind = 'pdf' | 'excel'

export function isExcel(filename: string): boolean {
  return /\.(xlsx|xlsm|xls)$/i.test(filename)
}

export function getFileKind(filename: string): FileKind {
  return isExcel(filename) ? 'excel' : 'pdf'
}

/** PDF and Excel files are the supported upload types. */
export function filterSupportedFiles(list: FileList | null): File[] {
  return Array.from(list ?? []).filter(
    (f) => UPLOAD_MIME_TYPES.has(f.type) || DOC_EXTENSION.test(f.name),
  )
}

export function getDocumentCategory(filename: string): DocumentCategory {
  const kfuMatch = filename.match(KFU_PREFIX)
  if (kfuMatch) return CATEGORIES.kfu

  const sectionMatch = filename.match(SECTION_PREFIX)
  if (sectionMatch) {
    const major = sectionMatch[1]
    return CATEGORIES[major] ?? CATEGORIES.other
  }

  return CATEGORIES.other
}

export function getDocumentTitle(filename: string): string {
  let title = filename.replace(DOC_EXTENSION, '').trim()
  title = title.replace(/^\d{1,2}\.\d+\s*[-–—]?\s*/, '')
  title = title.replace(/^kfu\s*\d+\s*[-–—]?\s*/i, '')
  return title.trim() || filename.replace(DOC_EXTENSION, '')
}

function getSortKey(filename: string): [number, number, number, string] {
  const sectionMatch = filename.match(SECTION_PREFIX)
  if (sectionMatch) {
    return [
      0,
      parseInt(sectionMatch[1], 10),
      parseInt(sectionMatch[2], 10),
      filename.toLowerCase(),
    ]
  }

  const kfuMatch = filename.match(KFU_PREFIX)
  if (kfuMatch) {
    return [1, parseInt(kfuMatch[1], 10), 0, filename.toLowerCase()]
  }

  return [2, 0, 0, filename.toLowerCase()]
}

export function categorizeDocuments(
  documents: DocumentSummary[],
): Map<DocumentCategory, CategorizedDocument[]> {
  const enriched = documents.map((doc) => ({
    ...doc,
    title: getDocumentTitle(doc.filename),
    category: getDocumentCategory(doc.filename),
  }))

  enriched.sort((a, b) => {
    const ka = getSortKey(a.filename)
    const kb = getSortKey(b.filename)
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1
    }
    return 0
  })

  const grouped = new Map<DocumentCategory, CategorizedDocument[]>()
  for (const doc of enriched) {
    const list = grouped.get(doc.category) ?? []
    list.push(doc)
    grouped.set(doc.category, list)
  }

  return new Map(
    [...grouped.entries()].sort(
      ([a], [b]) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label),
    ),
  )
}
