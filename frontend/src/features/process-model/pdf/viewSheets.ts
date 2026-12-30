import { BASE_SCALE, PAGE_MARGIN, PAPER_PT, type PaperFormat } from '../../orgchart/pdf/pages'
import { FS } from '../../orgchart/text'
import type { ModelRole } from '../structure'
import { measureText } from './measure'
import { cellLines } from './tables'

/**
 * Листы PDF сетки «Этапы и гейты» и матрицы RACI (спринт 62, ADR-47, ADR-48): общие размеры, набор
 * столбцов на лист, строка отметок с переносом, легенда. Чистые функции; единица — px листа в масштабе
 * 100 % (1 px = 0,75 pt): самый мелкий текст, `--fs-label`, — 8,25 pt.
 */

export type SheetView = 'stages' | 'raci'

export const VIEW_TITLES: Record<SheetView, string> = {
  stages: 'Этапы и гейты',
  raci: 'Матрица RACI',
}

const two = (n: number): string => String(n).padStart(2, '0')

/** Имя файла: `<Вид>-<контур>-<ДДММГГГГ>.pdf` — как у графа, без ФИО и названия сценария. */
export function viewPdfFileName(view: SheetView, contour: string, date: Date): string {
  const name = (text: string) => text.trim().replace(/\s+/g, '_')
  return `${name(VIEW_TITLES[view])}-${name(contour)}-${two(date.getDate())}${two(date.getMonth() + 1)}${date.getFullYear()}.pdf`
}

/** Строка колонтитула, pt; справа всегда три строки: лист, дата, столбцы листа. */
export const CAPTION = { size: 10, lh: 14, right: 190 } as const

export interface SheetArea {
  /** высота колонтитула, pt */
  headerH: number
  /** место под колонтитулом, px */
  w: number
  h: number
}

/** `lines` — строк колонтитула под заголовком. */
export function sheetArea(paper: PaperFormat, lines: number): SheetArea {
  const [pw, ph] = PAPER_PT[paper]
  const headerH = 30 + CAPTION.lh * Math.max(2, lines)
  return {
    headerH,
    w: (pw - PAGE_MARGIN * 2) / BASE_SCALE,
    h: (ph - PAGE_MARGIN * 2 - headerH) / BASE_SCALE,
  }
}

/** Столбцы листа: с `from` по `to` включительно, от 0. */
export interface ColumnSet {
  from: number
  to: number
}

/** Столбцы — поровну на листы; ширина — одна на все листы. */
export function columnSets(
  count: number,
  width: number,
  min: number,
  max = Infinity,
): { sets: ColumnSet[]; width: number } {
  if (count === 0) return { sets: [{ from: 0, to: -1 }], width: 0 }
  const fit = Math.max(1, Math.floor(width / min))
  const size = Math.ceil(count / Math.ceil(count / fit))
  const sets: ColumnSet[] = []
  for (let from = 0; from < count; from += size)
    sets.push({ from, to: Math.min(count, from + size) - 1 })
  return { sets, width: Math.min(max, width / size) }
}

/** «Этапы 1–6 из 12»; все столбцы на листе — null. */
export const setText = (label: string, { from, to }: ColumnSet, count: number): string | null =>
  to - from + 1 >= count
    ? null
    : `${label} ${from === to ? from + 1 : `${from + 1}–${to + 1}`} из ${count}`

/** Текст по строкам: слово шире строки делится после дефиса, без него — по знакам. */
export const textLines = (text: string, width: number, size: number, bold = false): string[] =>
  cellLines(text, width, size, bold, true)

// ---------- отметки строкой ----------

/** Отметка в строке: код, метка роли, плашка, рамка, ромб гейта. */
export interface Mark {
  kind: 'text' | 'role' | 'chip' | 'frame' | 'gate'
  text: string
  role?: ModelRole
  struck?: boolean
}

export interface PlacedMark extends Mark {
  /** от начала строки */
  x: number
  w: number
}

export const MARK = { gap: 6, pad: 5, diamond: 8, lh: 18 } as const

const extra = (kind: Mark['kind']) =>
  kind === 'text' ? 0 : kind === 'gate' ? MARK.diamond + 3 : MARK.pad * 2

export const markSize = (kind: Mark['kind']): number =>
  kind === 'text' || kind === 'gate' ? FS.caption : FS.label

/** Отметки по строкам: не поместилась — на следующую, шире строки — частями. Ничего не отбрасывает. */
export function markLines(marks: readonly Mark[], width: number): PlacedMark[][] {
  const lines: PlacedMark[][] = []
  let x = Infinity
  for (const mark of marks)
    for (const text of textLines(mark.text, width - extra(mark.kind), markSize(mark.kind))) {
      const w = measureText(text, markSize(mark.kind)) + extra(mark.kind)
      if (x + w > width) {
        lines.push([])
        x = 0
      }
      lines[lines.length - 1].push({ ...mark, text, x, w })
      x += w + MARK.gap
    }
  return lines
}

// ---------- легенда ----------

export type KeySample =
  | { kind: 'role'; role: ModelRole }
  | { kind: 'letter'; role: ModelRole }
  | { kind: 'line'; tone: 'transfer' | 'own' | 'off' }
  | { kind: 'mark'; mark: Mark }
  | { kind: 'below' | 'dim' | 'struck' }

export interface KeyItem {
  sample: KeySample
  text: string
}

export interface PlacedKey extends KeyItem {
  x: number
  y: number
  /** ширина образца */
  w: number
}

const KEY = { row: 24, gap: 6, between: 20, bottom: 8 } as const

const sampleWidth = (sample: KeySample): number => {
  if (sample.kind === 'line') return 36
  if (sample.kind === 'mark')
    return measureText(sample.mark.text, markSize(sample.mark.kind)) + extra(sample.mark.kind)
  return sample.kind === 'role' ? 34 : sample.kind === 'letter' ? 20 : 26
}

/** «Как читать» — над таблицей каждого листа: отдельный лист понятен без остальных. */
export function keyLayout(
  items: readonly KeyItem[],
  width: number,
): { items: PlacedKey[]; h: number } {
  let x = 0
  let y = 0
  const placed = items.map((item) => {
    const w = sampleWidth(item.sample)
    const full = w + KEY.gap + measureText(item.text, FS.caption)
    if (x > 0 && x + full > width) {
      x = 0
      y += KEY.row
    }
    const at = { ...item, x, y, w }
    x += full + KEY.between
    return at
  })
  return { items: placed, h: y + KEY.row + KEY.bottom }
}

export const KEY_TEXT = { gap: KEY.gap, row: KEY.row } as const

// ---------- таблицы после сетки ----------

/**
 * Таблицы подряд: первая — под последним листом, если помещается целиком, иначе с нового. `sheet` — 0
 * у этого последнего листа, дальше — новые.
 */
export function stackBlocks(
  heights: readonly number[],
  height: number,
  used: number,
  gap: number,
): { sheet: number; y: number }[] {
  let sheet = 0
  let y = used
  return heights.map((h) => {
    if (y > 0 && y + gap + h > height) {
      sheet += 1
      y = 0
    }
    const at = { sheet, y: y > 0 ? y + gap : 0 }
    y = at.y + h
    return at
  })
}
