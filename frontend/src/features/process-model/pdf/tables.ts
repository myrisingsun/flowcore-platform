import { FS } from '../../orgchart/text'
import { measureText } from './measure'

/**
 * Таблицы приложений PDF процессной модели (спринт 40, ADR-30): раскладка по листам — чистая
 * функция. Высота строки — по переносу текста в самой высокой ячейке; строка целиком уходит на
 * следующий лист; шапка таблицы повторяется на каждом листе. Строка не делится между листами —
 * кроме строки выше целого листа: она начинается с нового листа и продолжается на следующих
 * частями по строкам текста (у частей — `part`), чтобы ничего не обрезать.
 */

/** Таблица приложения на листе, px (лист — в масштабе 100 %: 1 px = 0,75 pt). */
export const TABLE = {
  /** строка названия таблицы над шапкой */
  titleH: 30,
  size: FS.caption,
  lh: 16,
  padX: 8,
  padY: 6,
} as const

/** Доля ширины ячейки под перенос: небольшой запас на кернинг и округление при выводе в PDF. */
const WRAP_SLACK = 0.97

export interface TableColumn {
  title: string
  /** ширина столбца, px */
  width: number
}

export interface TableOptions {
  /** высота таблицы на листе (шапка и строки), px */
  height: number
  /** размер шрифта ячеек, px */
  size: number
  /** высота строки текста, px */
  lh: number
  /** поля ячейки по горизонтали и вертикали, px */
  padX: number
  padY: number
}

export interface PlacedRow {
  /** номер строки во входных данных */
  index: number
  /** верх строки от верха таблицы (под шапкой — `headerH`), px */
  y: number
  h: number
  /** строки текста по ячейкам */
  cells: string[][]
  /** строка выше листа разделена: номер части с 1 и число частей */
  part?: { n: number; of: number }
}

export interface TablePage {
  rows: PlacedRow[]
}

export interface TablePlan {
  /** шапка: строки текста по столбцам и высота */
  header: string[][]
  headerH: number
  /** не меньше одного листа: таблица без строк — лист с одной шапкой */
  pages: TablePage[]
}

/**
 * Перенос по словам по настоящей ширине текста (`measureText`): строка не шире `width`; слово
 * шире строки режется по знакам, при `hyphens` — сначала после дефиса. Ничего не отбрасывает.
 */
function wrapWords(
  text: string,
  width: number,
  size: number,
  bold: boolean,
  hyphens: boolean,
): string[] {
  const fits = (line: string) => measureText(line, size, bold) <= width
  const lines: string[] = []
  let current = ''
  for (const raw of text.trim().split(/\s+/).filter(Boolean)) {
    let word = raw
    while (!fits(word)) {
      // слово длиннее строки: самая длинная помещающаяся часть (не меньше одного знака)
      if (current) lines.push(current)
      current = ''
      const chars = [...word]
      let n = 1
      while (n < chars.length && fits(chars.slice(0, n + 1).join(''))) n += 1
      if (hyphens) n = chars.lastIndexOf('-', n - 1) + 1 || n
      lines.push(chars.slice(0, n).join(''))
      word = chars.slice(n).join('')
    }
    const next = current ? `${current} ${word}` : word
    if (fits(next)) current = next
    else {
      if (current) lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  return lines
}

/** Текст ячейки по строкам: явные переносы сохраняются, абзац переносится по словам целиком. */
export function cellLines(
  text: string,
  width: number,
  size: number,
  bold = false,
  hyphens = false,
): string[] {
  const lines = text.split(/\r?\n/).flatMap((paragraph) => {
    const wrapped = wrapWords(paragraph, width, size, bold, hyphens)
    return wrapped.length > 0 ? wrapped : ['']
  })
  // пустые строки по краям ячейки высоту не добавляют
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  while (lines.length > 1 && lines[0] === '') lines.shift()
  return lines
}

export function planTablePages(
  columns: readonly TableColumn[],
  rows: readonly (readonly string[])[],
  options: TableOptions,
): TablePlan {
  const { height, size, lh, padX, padY } = options
  // ширина текста — по глифам Open Sans (`measureText`), с небольшим запасом
  const linesOf = (texts: readonly string[], bold = false) =>
    columns.map((col, i) =>
      cellLines(texts[i] ?? '', (col.width - padX * 2) * WRAP_SLACK, size, bold),
    )
  const heightOf = (cells: string[][]) =>
    padY * 2 + lh * Math.max(1, ...cells.map((lines) => lines.length))

  const header = linesOf(
    columns.map((c) => c.title),
    true,
  )
  const headerH = heightOf(header)
  const body = Math.max(lh + padY * 2, height - headerH)
  /** строк текста в части строки, которая занимает целый лист */
  const perPart = Math.max(1, Math.floor((body - padY * 2) / lh))

  const pages: TablePage[] = [{ rows: [] }]
  let y = 0
  const current = () => pages[pages.length - 1]
  const newPage = () => {
    pages.push({ rows: [] })
    y = 0
  }
  rows.forEach((texts, index) => {
    const cells = linesOf(texts)
    const h = heightOf(cells)
    if (h <= body) {
      if (current().rows.length > 0 && y + h > body) newPage()
      current().rows.push({ index, y: headerH + y, h, cells })
      y += h
      return
    }
    // строка выше листа: части по `perPart` строк текста, каждая — с нового листа
    const total = Math.max(...cells.map((lines) => lines.length))
    const of = Math.ceil(total / perPart)
    for (let n = 0; n < of; n++) {
      if (current().rows.length > 0) newPage()
      const part = cells.map((lines) => lines.slice(n * perPart, (n + 1) * perPart))
      const ph = heightOf(part)
      current().rows.push({ index, y: headerH, h: ph, cells: part, part: { n: n + 1, of } })
      y = ph
    }
  })
  return { header, headerH, pages }
}
