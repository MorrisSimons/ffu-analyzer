/** Shared normalization for PDF text matching (PDF.js layer + getTextContent). */
export function normalizeCorpusText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function appendPdfChars(text: string, raw: string): string {
  let out = text
  for (const ch of raw) {
    if (ch === '\u00ad') continue
    if (/\s/.test(ch)) {
      if (out.endsWith(' ') || out.endsWith('\n')) continue
      out += ' '
    } else {
      out += ch
    }
  }
  return out
}

export function finalizePdfPageText(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').trim()
}
