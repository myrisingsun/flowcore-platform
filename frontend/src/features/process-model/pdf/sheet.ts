import {
  BASE_SCALE,
  HEADER_H,
  PAGE_MARGIN,
  PAPER_PT,
  type PaperFormat,
} from '../../orgchart/pdf/pages'
import { FS, textWidth } from '../../orgchart/text'
import type { BandTone } from '../../processes/layout'
import {
  highlightText,
  LEGEND_SAMPLES,
  legendBands,
  legendSamples,
  scenarioText,
  type HighlightInfo,
  type LegendBand,
  type LegendSampleInfo,
  type LegendSampleKind,
  type LegendScenario,
  type ScenarioInfo,
  TYPE_SAMPLE,
} from '../captions'
import type { ModelGraph } from '../graph'
import type { ModelLayout } from '../layout'

/**
 * Лист PDF схемы процессной модели (спринт 37, ADR-27): один альбомный лист — колонтитул, схема
 * уровня целиком, легенда сразу под схемой. Чистые функции: размеры, масштаб, имя файла.
 */

export const MODEL_PDF_TITLE = 'Процессная модель'
/** Строка подсветки в колонтитуле, pt. */
const HIGHLIGHT_LINE_H = 14
/** Отступ между схемой и легендой, pt. */
const LEGEND_GAP = 10

const two = (n: number): string => String(n).padStart(2, '0')

/** Дата в колонтитуле: «06.12.2026». */
export const pdfDateText = (date: Date): string =>
  `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}`

/**
 * Имя файла: `Процессная_модель-<контур>-<ДДММГГГГ>.pdf`. Только название контура и дата —
 * названия процессов и владельцы в имя файла не попадают.
 */
export function modelPdfFileName(contour: string, date: Date): string {
  const name = contour.trim().replace(/\s+/g, '_')
  return `Процессная_модель-${name}-${two(date.getDate())}${two(date.getMonth() + 1)}${date.getFullYear()}.pdf`
}

// ---------- легенда ----------

const LEGEND_ROW_H = 24
/** Между образцом и подписью; между элементами. */
const LEGEND_INNER = 8
const LEGEND_BETWEEN = 24

export interface LegendItem {
  /** левый верхний угол строки элемента, px легенды */
  x: number
  y: number
  /** размер образца */
  w: number
  h: number
  label: string
  band?: BandTone
  sample?: LegendSampleKind
}

export interface LegendLayout {
  items: LegendItem[]
  width: number
  height: number
  rowH: number
  /** от образца до подписи */
  gap: number
}

/**
 * Легенда листа: образцы цветов типов (узел в миниатюре), стрелок и (если есть на схеме) маркеров
 * точек в строку, с переносом по ширине `maxWidth` (px).
 */
export function legendLayout(
  bands: readonly LegendBand[],
  maxWidth: number,
  samples: readonly LegendSampleInfo[] = LEGEND_SAMPLES,
): LegendLayout {
  const source: Array<Omit<LegendItem, 'x' | 'y'>> = [
    ...bands.map(({ tone, label }) => ({
      w: TYPE_SAMPLE.w,
      h: TYPE_SAMPLE.h,
      label,
      band: tone,
    })),
    ...samples.map(({ kind, w, h, label }) => ({ w, h, label, sample: kind })),
  ]
  const items: LegendItem[] = []
  let x = 0
  let y = 0
  let width = 0
  for (const item of source) {
    // пояснение без рисунка — без отступа перед подписью
    const itemW = (item.w > 0 ? item.w + LEGEND_INNER : 0) + textWidth(item.label, FS.caption)
    if (x > 0 && x + itemW > maxWidth) {
      x = 0
      y += LEGEND_ROW_H
    }
    items.push({ ...item, x, y })
    width = Math.max(width, x + itemW)
    x += itemW + LEGEND_BETWEEN
  }
  return { items, width, height: y + LEGEND_ROW_H, rowH: LEGEND_ROW_H, gap: LEGEND_INNER }
}

// ---------- лист ----------

export interface ModelSheet {
  /** высота колонтитула, pt: со строками подсветки и сценария — выше */
  headerH: number
  /** область, в которую вписывается схема, pt */
  area: { x: number; y: number; w: number; h: number }
  /** масштаб схемы относительно 100 % (1 px = 0,75 pt): вся схема на листе, не больше 100 % */
  scale: number
  /** схема на листе, pt: под колонтитулом, по центру ширины */
  chart: { x: number; y: number; w: number; h: number }
  /** легенда, pt: сразу под схемой, у левого поля; `layout` — её элементы в px (100 %) */
  legend: { x: number; y: number; w: number; h: number; layout: LegendLayout }
}

/**
 * Раскладка листа: колонтитул, под ним схема, вписанная в область между колонтитулом и местом
 * легенды, под схемой — легенда в масштабе 100 %.
 */
export function planModelSheet(
  layout: { width: number; height: number },
  bands: readonly LegendBand[],
  paper: PaperFormat,
  /** строки подсветки и сценария в колонтитуле: число строк или есть ли одна */
  highlighted: boolean | number,
  /** образцы легенды после полос (`legendSamples`) */
  samples: readonly LegendSampleInfo[] = LEGEND_SAMPLES,
): ModelSheet {
  const [pw, ph] = PAPER_PT[paper]
  const w = pw - PAGE_MARGIN * 2
  const lines = typeof highlighted === 'number' ? highlighted : highlighted ? 1 : 0
  const headerH = HEADER_H + lines * HIGHLIGHT_LINE_H
  const legend = legendLayout(bands, w / BASE_SCALE, samples)
  const legendH = legend.height * BASE_SCALE
  const area = {
    x: PAGE_MARGIN,
    y: PAGE_MARGIN + headerH,
    w,
    h: ph - PAGE_MARGIN * 2 - headerH - LEGEND_GAP - legendH,
  }
  const scale = Math.min(
    1,
    area.w / (layout.width * BASE_SCALE || 1),
    area.h / (layout.height * BASE_SCALE || 1),
  )
  const chart = {
    x: area.x + (area.w - layout.width * BASE_SCALE * scale) / 2,
    y: area.y,
    w: layout.width * BASE_SCALE * scale,
    h: layout.height * BASE_SCALE * scale,
  }
  return {
    headerH,
    area,
    scale,
    chart,
    legend: {
      x: PAGE_MARGIN,
      y: chart.y + chart.h + LEGEND_GAP,
      w: legend.width * BASE_SCALE,
      h: legendH,
      layout: legend,
    },
  }
}

/**
 * Обзорный лист в текущем состоянии экрана: строки подсветки и сценария колонтитула и раскладка
 * листа (`planModelSheet`) — для выгрузки и подсказки окна «Выгрузить PDF».
 */
export function overviewSheet({
  graph,
  layout,
  highlight,
  scenarioInfo = null,
  legendScenario,
  paper,
}: {
  graph: Pick<ModelGraph, 'tones' | 'nodes'>
  layout: ModelLayout
  highlight: HighlightInfo | null
  scenarioInfo?: ScenarioInfo | null
  legendScenario?: LegendScenario
  paper: PaperFormat
}): { notes: string[]; sheet: ModelSheet } {
  const notes = [highlightText(highlight), scenarioText(scenarioInfo)].filter(
    (text): text is string => text !== null,
  )
  const sheet = planModelSheet(
    layout,
    legendBands(graph),
    paper,
    notes.length,
    legendSamples(layout, legendScenario),
  )
  return { notes, sheet }
}
