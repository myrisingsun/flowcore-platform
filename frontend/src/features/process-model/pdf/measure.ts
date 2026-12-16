import { GLYPH_CHARS, GLYPH_REGULAR, GLYPH_SEMIBOLD } from './glyphWidths'

/**
 * Ширина строки Open Sans по ширинам глифов шрифта (`glyphWidths.ts`, из таблиц самого шрифта):
 * прописные и широкие буквы («Ш», «Ж», «М») шире строчных — оценка `textWidth` (0,55 кегля на
 * знак) их занижает. Детерминированно, без canvas. Неизвестный символ — по ширине самого широкого глифа: перенос
 * с запасом, а не выход за ячейку.
 */

const index = new Map([...GLYPH_CHARS].map((ch, i) => [ch, i]))
const WIDEST = { regular: Math.max(...GLYPH_REGULAR), bold: Math.max(...GLYPH_SEMIBOLD) }

export function measureText(text: string, size: number, bold = false): number {
  const table = bold ? GLYPH_SEMIBOLD : GLYPH_REGULAR
  const fallback = bold ? WIDEST.bold : WIDEST.regular
  let total = 0
  for (const ch of text) {
    const i = index.get(ch)
    total += i === undefined ? fallback : table[i]
  }
  return (total * size) / 1000
}
