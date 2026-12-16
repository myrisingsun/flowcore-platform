/** Размеры шрифта схемы = токены --fs-* (в SVG нужны числа, а не var()). */
export const FS = { label: 11, caption: 12, table: 13, body: 14 } as const

/** Оценка ширины строки Open Sans (кириллица): без canvas, чтобы раскладка была детерминированной. */
export function textWidth(text: string, size: number, bold = false): number {
  return text.length * size * (bold ? 0.6 : 0.55)
}

/** Перенос по словам в `maxWidth` не более `maxLines` строк; хвост заменяется многоточием. */
export function wrap(
  text: string,
  maxWidth: number,
  size: number,
  bold: boolean,
  maxLines: number,
): string[] {
  const perLine = Math.max(4, Math.floor(maxWidth / (size * (bold ? 0.6 : 0.55))))
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  let truncated = false
  for (const raw of words) {
    let word = raw
    while (word.length > perLine) {
      // слово длиннее строки: режем жёстко
      if (current) {
        lines.push(current)
        current = ''
      }
      lines.push(word.slice(0, perLine))
      word = word.slice(perLine)
    }
    const next = current ? `${current} ${word}` : word
    if (next.length <= perLine) current = next
    else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  if (lines.length > maxLines) {
    truncated = true
    lines.length = maxLines
  }
  if (truncated) {
    const last = lines[maxLines - 1]
    lines[maxLines - 1] = `${last.length >= perLine ? last.slice(0, perLine - 1) : last}…`
  }
  return lines
}

/** Символы, после которых можно перенести строку без пробелов (адрес почты). */
const TOKEN_BREAKS = '@.-_'

/**
 * Перенос строки без пробелов (адрес почты) в `maxWidth`: после последнего из `@ . - _`
 * в пределах строки, иначе посимвольно. Ничего не отбрасывает: части в сумме дают исходную строку.
 */
export function wrapToken(text: string, maxWidth: number, size: number): string[] {
  const perLine = Math.max(1, Math.floor(maxWidth / (size * 0.55)))
  const parts: string[] = []
  let rest = text
  while (rest.length > perLine) {
    const head = rest.slice(0, perLine)
    const at = Math.max(...[...TOKEN_BREAKS].map((ch) => head.lastIndexOf(ch)))
    const cut = at >= 0 ? at + 1 : perLine
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) parts.push(rest)
  return parts
}
