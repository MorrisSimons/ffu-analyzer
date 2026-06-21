function cleanCitedLine(line: string, citeIndex: number): string {
  return line
    .replace(new RegExp(`\\[${citeIndex}\\]\\(#cite-${citeIndex}\\)`, 'g'), '')
    .replace(new RegExp(`\\[${citeIndex}\\]`, 'g'), '')
    .replace(/^[-*•]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/^[^:]+:\s*/, (prefix) => {
      const label = prefix.replace(/:\s*$/, '').trim()
      return label.length <= 40 ? '' : prefix
    })
    .trim()
}

export function citedContext(content: string, citeIndex: number): string | undefined {
  for (const line of content.split('\n')) {
    if (
      line.includes(`[${citeIndex}](#cite-${citeIndex})`) ||
      line.includes(`[${citeIndex}]`)
    ) {
      const cleaned = cleanCitedLine(line, citeIndex)
      if (cleaned.length >= 20) return cleaned
    }
  }
  return undefined
}
