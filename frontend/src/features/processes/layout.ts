import { itLevelOf, itSystemsOf } from '../../api/it'
import { maturityOf, type ProcessNode } from '../../api/processes'
import { FS, wrap } from '../orgchart/text'
import { ALL_MAP_FIELDS, MAP_FIELD_LABELS, type MapFieldKey } from './mapFields'
import {
  COMPACT,
  displayCode,
  durationText,
  flatten,
  isDetailed,
  levelOf,
  triggerText,
  type MapDetails,
} from './model'

/** Раскладка карты: полоса на тип (уровень 0), колонки процессов уровня 1, стеки подпроцессов. */

export const MAP = {
  pad: 16,
  bandHeadH: 40,
  bandGap: 24,
  colW: 224,
  colGap: 16,
  /** колонок в ряду полосы; больше — перенос на следующий ряд */
  maxCols: 10,
  rowGap: 24,
  cardGap: 8,
  indent: 14,
  cardPad: 10,
  lh: 16,
  /** подробности: высота чипа, полосы рисков, отступы между строками */
  chipH: 20,
  barH: 6,
  lineGap: 4,
  /** ИТ-систем в карточке; остальные — «ещё K» */
  maxSystems: 3,
} as const

/** Риски процесса (с подпроцессами) по зонам — для подробного режима (любая роль). */
export interface RiskMark {
  total: number
  zones: { green: number; yellow: number; orange: number; red: number }
}

/** Строка блока подробностей; `y` — от верха карточки. */
export type DetailRow =
  | { kind: 'chips'; y: number; maturity: number | null; it: number | null }
  /** первая строка начинается с «Подпись: » */
  | { kind: 'field'; y: number; label: string; lines: string[] }
  | { kind: 'risks'; y: number; risk: RiskMark }

export interface MapOptions {
  /** номера полос (для страниц PDF) */
  only?: ReadonlySet<string>
  details?: MapDetails
  risks?: ReadonlyMap<string, RiskMark>
  /** «Поля на карте»: показываемые строки подробностей; по умолчанию — все */
  fields?: ReadonlySet<MapFieldKey>
}

export type BandTone = 'manage' | 'core' | 'support'

/** Цвета полос — только токены дизайн-кода. */
export const BAND_COLORS: Record<BandTone, { head: string; text: string }> = {
  manage: { head: 'graphite-700', text: 'white' },
  core: { head: 'sand-400', text: 'ink-900' },
  support: { head: 'sky-300', text: 'ink-900' },
}

export interface LCard {
  process: ProcessNode
  x: number
  y: number
  w: number
  h: number
  code: string
  nameLines: string[]
  /** подробности; null — компактная карточка */
  details: DetailRow[] | null
}

export interface LColumn {
  process: ProcessNode
  x: number
  y: number
  w: number
  h: number
  code: string
  nameLines: string[]
  ownerLines: string[]
  details: DetailRow[] | null
  /** верх блока подробностей (разделитель) от верха заголовка */
  detailsTop: number
  cards: LCard[]
}

export interface LBand {
  process: ProcessNode
  tone: BandTone
  title: string
  x: number
  y: number
  w: number
  h: number
  columns: LColumn[]
}

export interface MapLayout {
  width: number
  height: number
  bands: LBand[]
}

export function bandTone(p: ProcessNode, index: number): BandTone {
  const text = `${p.kind ?? ''} ${p.name}`.toLowerCase()
  if (text.includes('управлен')) return 'manage'
  if (text.includes('основн')) return 'core'
  if (text.includes('обеспеч')) return 'support'
  return (['manage', 'core', 'support'] as const)[index % 3]
}

const NO_RISKS: ReadonlyMap<string, RiskMark> = new Map()

interface Opts {
  details: MapDetails
  risks: ReadonlyMap<string, RiskMark>
  fields: ReadonlySet<MapFieldKey>
}

const bySort = (nodes: readonly ProcessNode[]) => [...nodes].sort((a, b) => a.sort - b.sort)

const FIELDS = ['owner', 'manager', 'methodologist', 'responsible_unit', 'business_unit'] as const

/** Блок подробностей с `top` (от верха карточки); пустые и скрытые поля не выводятся. */
function detailRows(
  p: ProcessNode,
  inner: number,
  top: number,
  risk: RiskMark | undefined,
  fields: ReadonlySet<MapFieldKey>,
): { rows: DetailRow[]; bottom: number } {
  const rows: DetailRow[] = []
  let y = top
  const maturity = fields.has('maturity') ? maturityOf(p) : null
  const it = fields.has('it') ? itLevelOf(p) : null
  if (maturity !== null || it !== null) {
    rows.push({ kind: 'chips', y, maturity, it })
    y += MAP.chipH + MAP.lineGap * 2
  }
  const field = (label: string, value: string, extra: string[] = []) => {
    const lines = [...wrap(`${label}: ${value}`, inner, FS.caption, false, 3), ...extra]
    rows.push({ kind: 'field', y, label, lines })
    y += lines.length * MAP.lh + MAP.lineGap
  }
  for (const key of FIELDS) {
    const value = p[key]?.trim()
    if (value && fields.has(key)) field(MAP_FIELD_LABELS[key], value)
  }
  const systems = fields.has('it_systems') ? itSystemsOf(p) : []
  if (systems.length > 0) {
    const rest = systems.length - MAP.maxSystems
    const names = systems.slice(0, MAP.maxSystems).map((s) => s.name)
    field(MAP_FIELD_LABELS.it_systems, names.join(', '), rest > 0 ? [`ещё ${rest}`] : [])
  }
  const duration = fields.has('duration') ? durationText(p) : null
  if (duration) field(MAP_FIELD_LABELS.duration, duration)
  const trigger = fields.has('trigger') ? triggerText(p) : null
  if (trigger) field(MAP_FIELD_LABELS.trigger, trigger)
  if (fields.has('risks') && risk && risk.total > 0) {
    rows.push({ kind: 'risks', y, risk })
    y += MAP.lh + MAP.barH + MAP.lineGap * 2
  }
  return { rows, bottom: y - MAP.lineGap }
}

/** Отступ от разделителя до первой строки подробностей. */
const DETAIL_GAP = 8

function cardsOf(column: ProcessNode, x: number, top: number, opts: Opts): LCard[] {
  const cards: LCard[] = []
  let y = top
  // подпроцессы уровня ≥ 2 в порядке дерева, отступ — по уровню (`levelOf`)
  for (const child of bySort(column.children)) {
    for (const p of flatten([child])) {
      const indent = Math.max(0, levelOf(p) - 2) * MAP.indent
      const w = MAP.colW - indent
      const inner = w - MAP.cardPad * 2
      const open = isDetailed(opts.details, p.number)
      const nameLines = wrap(p.name, inner, FS.caption, false, open ? 6 : 3)
      let h = MAP.cardPad * 2 + MAP.lh * (1 + nameLines.length)
      let details: DetailRow[] | null = null
      if (open) {
        const risk = opts.risks.get(p.number)
        const block = detailRows(p, inner, h - MAP.cardPad + DETAIL_GAP, risk, opts.fields)
        details = block.rows
        if (block.rows.length > 0) h = block.bottom + MAP.cardPad
      }
      cards.push({ process: p, x: x + indent, y, w, h, code: displayCode(p), nameLines, details })
      y += h + MAP.cardGap
    }
  }
  return cards
}

function columnHead(p: ProcessNode, opts: Opts) {
  const inner = MAP.colW - MAP.cardPad * 2
  const open = isDetailed(opts.details, p.number)
  const nameLines = wrap(p.name, inner, FS.table, true, open ? 6 : 3)
  // код 18 px + наименование
  const detailsTop = MAP.cardPad + 24 + nameLines.length * 17 + 6
  if (!open) {
    // владелец в компактном заголовке — тоже по «Полям на карте»
    const ownerLines = opts.fields.has('owner')
      ? wrap(`Владелец: ${p.owner?.trim() || '—'}`, inner, FS.caption, false, 2)
      : []
    const h = detailsTop + ownerLines.length * MAP.lh + MAP.cardPad
    return { nameLines, ownerLines, details: null, detailsTop, h }
  }
  const risk = opts.risks.get(p.number)
  const block = detailRows(p, inner, detailsTop + DETAIL_GAP, risk, opts.fields)
  return {
    nameLines,
    ownerLines: [],
    details: block.rows,
    detailsTop,
    h: (block.rows.length > 0 ? block.bottom : detailsTop) + MAP.cardPad,
  }
}

/**
 * Строит раскладку по дереву процессов; высоты карточек и колонок — с учётом раскрытых
 * подробностей (`details`), полосы пересчитываются. `only` — номера полос (страницы PDF).
 */
export function buildMapLayout(tree: readonly ProcessNode[], options: MapOptions = {}): MapLayout {
  const { only } = options
  const opts: Opts = {
    details: options.details ?? COMPACT,
    risks: options.risks ?? NO_RISKS,
    fields: options.fields ?? ALL_MAP_FIELDS,
  }
  const types = bySort(tree).filter((t) => !only || only.has(t.number))
  const maxCols = Math.max(1, ...types.map((t) => Math.min(MAP.maxCols, t.children.length)))
  const width = MAP.pad * 2 + maxCols * MAP.colW + (maxCols - 1) * MAP.colGap
  const bands: LBand[] = []
  let y = 0

  types.forEach((type, index) => {
    const cols = bySort(type.children)
    const columns: LColumn[] = []
    let rowTop = y + MAP.bandHeadH + MAP.pad
    for (let start = 0; start < Math.max(cols.length, 1); start += MAP.maxCols) {
      const row = cols.slice(start, start + MAP.maxCols)
      const heads = row.map((p) => columnHead(p, opts))
      const headH = Math.max(0, ...heads.map((h) => h.h))
      let rowBottom = rowTop + headH
      row.forEach((p, i) => {
        const x = MAP.pad + i * (MAP.colW + MAP.colGap)
        const cards = cardsOf(p, x, rowTop + headH + MAP.cardGap, opts)
        const last = cards[cards.length - 1]
        rowBottom = Math.max(rowBottom, last ? last.y + last.h : rowTop + headH)
        columns.push({
          process: p,
          x,
          y: rowTop,
          w: MAP.colW,
          h: headH,
          code: displayCode(p),
          nameLines: heads[i].nameLines,
          ownerLines: heads[i].ownerLines,
          details: heads[i].details,
          detailsTop: heads[i].detailsTop,
          cards,
        })
      })
      rowTop = rowBottom + MAP.rowGap
    }
    const bottom = rowTop - MAP.rowGap + MAP.pad
    bands.push({
      process: type,
      tone: bandTone(type, index),
      title: type.name || type.kind || type.number,
      x: 0,
      y,
      w: width,
      h: Math.max(bottom - y, MAP.bandHeadH + MAP.pad * 2),
      columns,
    })
    y += bands[bands.length - 1].h + MAP.bandGap
  })

  return { width, height: Math.max(0, y - MAP.bandGap), bands }
}

export function countCards(layout: MapLayout): number {
  return layout.bands.reduce(
    (sum, b) => sum + b.columns.reduce((s, c) => s + 1 + c.cards.length, 0),
    0,
  )
}
