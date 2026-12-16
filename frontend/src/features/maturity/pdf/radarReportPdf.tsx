import type { jsPDF } from 'jspdf'
import { renderToStaticMarkup } from 'react-dom/server'
import { RadarSvg } from '../../../components/RadarChart'
import {
  MIN_RADAR_AXES,
  NOT_ASSESSED,
  radarViewBox,
  type RadarAxis,
  type RadarSeries,
  type RadarZone,
} from '../../../components/radar'
import { HEADER_H, PAGE_MARGIN } from '../../orgchart/pdf/pages'
import {
  createPdf,
  drawLogo,
  parseSvg,
  PDF_FONT,
  placeSvg,
  withOffscreenHost,
  type Logo,
} from '../../orgchart/pdf/pdfKit'
import { resolvedTheme, type ChartTheme } from '../../orgchart/theme'

export interface ReportColumn {
  title: string
  /** ширина, pt */
  w: number
  right?: boolean
}

/** Отчёт «паутинка + таблица осей» (зрелость процессов, ИТ-зрелость). */
export interface RadarReport {
  title: string
  filename: string
  /** путь «Все процессы» или «2.7 … › 2.7.3 …» — подпись колонтитула */
  caption: string
  contourName: string
  /** дата формирования (ДД.ММ.ГГГГ) */
  today: string
  /** строка общего показателя над диаграммой */
  summary: string
  axes: readonly RadarAxis[]
  series: readonly RadarSeries[]
  max: number
  /** нижний уровень шкалы (подписи делений) */
  min?: number
  /** концентрические зоны (ИТ-зрелость) */
  zones?: readonly RadarZone[]
  columns: readonly ReportColumn[]
  /** тексты ячеек по строкам, в порядке columns */
  rows: ReadonlyArray<readonly string[]>
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
}

const GAP = 16
const LEGEND_H = 22
const FONT_SIZE = 9
const LINE = 12
const ROW_PAD = 6

interface Row {
  cells: string[][]
  height: number
}

function drawHeader(
  doc: jsPDF,
  r: RadarReport,
  logo: Logo | null,
  theme: ChartTheme,
  index: number,
  total: number,
) {
  const pageW = doc.internal.pageSize.getWidth()
  const right = pageW - PAGE_MARGIN
  const logoW = drawLogo(doc, logo, PAGE_MARGIN, PAGE_MARGIN)
  const textX = PAGE_MARGIN + (logoW ? logoW + 24 : 0)
  doc.setFont(PDF_FONT, 'bold').setFontSize(14).setTextColor(theme.color('ink-900'))
  doc.text(r.title, textX, PAGE_MARGIN + 11)
  doc.setFont(PDF_FONT, 'normal').setFontSize(10).setTextColor(theme.color('grey-500'))
  doc.text(r.caption, textX, PAGE_MARGIN + 25)
  doc.setFont(PDF_FONT, 'bold').setFontSize(11).setTextColor(theme.color('ink-900'))
  doc.text(`Контур: ${r.contourName} · ${r.today}`, right, PAGE_MARGIN + 11, { align: 'right' })
  doc.setFont(PDF_FONT, 'normal').setFontSize(10).setTextColor(theme.color('grey-500'))
  doc.text(`Страница ${index + 1} из ${total}`, right, PAGE_MARGIN + 25, { align: 'right' })
  doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.75)
  doc.line(PAGE_MARGIN, PAGE_MARGIN + HEADER_H - 12, right, PAGE_MARGIN + HEADER_H - 12)
}

function drawRow(
  doc: jsPDF,
  columns: readonly ReportColumn[],
  cells: string[][],
  x: number,
  y: number,
  theme: ChartTheme,
  bold: boolean,
) {
  doc
    .setFont(PDF_FONT, bold ? 'bold' : 'normal')
    .setFontSize(FONT_SIZE)
    .setTextColor(theme.color(bold ? 'grey-500' : 'ink-900'))
  let cx = x
  columns.forEach((col, i) => {
    const tx = col.right ? cx + col.w - 12 : cx
    doc.text(cells[i], tx, y + FONT_SIZE + ROW_PAD / 2, {
      align: col.right ? 'right' : 'left',
      lineHeightFactor: LINE / FONT_SIZE,
    })
    cx += col.w
  })
}

/** Легенда рядов и зон над диаграммой: образец + подпись. */
function drawLegend(doc: jsPDF, r: RadarReport, theme: ChartTheme, x: number, y: number) {
  const items: Array<{ label: string; fill: string; stroke: string; dash?: boolean }> = [
    ...r.series.map((s, i) => ({
      label: s.name,
      fill: i === 0 ? 'sand-400' : 'white',
      stroke: i === 0 ? 'graphite-700' : 'sky-300',
      dash: i > 0,
    })),
    ...(r.zones ?? []).map((z) => ({ label: z.label, fill: z.fill, stroke: z.stroke })),
  ]
  doc.setFont(PDF_FONT, 'normal').setFontSize(FONT_SIZE).setTextColor(theme.color('graphite-700'))
  let cx = x
  for (const item of items) {
    doc.setFillColor(theme.color(item.fill)).setDrawColor(theme.color(item.stroke))
    doc.setLineWidth(item.dash ? 1.5 : 1)
    if (item.dash) doc.setLineDashPattern([3, 2], 0)
    doc.rect(cx, y - 8, 14, 9, 'FD')
    doc.setLineDashPattern([], 0)
    doc.text(item.label, cx + 20, y)
    cx += 20 + doc.getTextWidth(item.label) + 24
  }
  const unassessed = r.axes.some((_, i) => r.series.every((s) => s.values[i] == null))
  if (unassessed) {
    doc.setFillColor(theme.color('white')).setDrawColor(theme.color('grey-500')).setLineWidth(1)
    doc.circle(cx + 4, y - 3.5, 3, 'FD')
    doc.text(NOT_ASSESSED, cx + 12, y)
  }
}

/**
 * PDF «паутинка + таблица» (ADR-03), A3 альбомная: на первом листе — общий показатель, легенда
 * и крупная паутинка (svg2pdf, векторно; на осях — коды); таблица осей с полными названиями —
 * со следующего листа на всю ширину. Колонтитул — как у органиграммы.
 */
export async function exportRadarReportPdf(
  r: RadarReport,
): Promise<{ filename: string; pages: number }> {
  const theme = resolvedTheme()
  const { doc, logo } = await createPdf('a3', r.title, r.logoSrc, r.creator)
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const top = PAGE_MARGIN + HEADER_H
  const bottom = pageH - PAGE_MARGIN
  const contentW = pageW - 2 * PAGE_MARGIN
  // колонки растягиваются на всю ширину листа пропорционально заданным
  const baseW = r.columns.reduce((sum, col) => sum + col.w, 0)
  const columns = r.columns.map((col) => ({ ...col, w: (col.w * contentW) / baseW }))
  const x0 = PAGE_MARGIN

  // Раскладка таблицы по листам (со второго)
  doc.setFont(PDF_FONT, 'normal').setFontSize(FONT_SIZE)
  const split = (text: string, w: number) => doc.splitTextToSize(text, w - 6) as string[]
  const rows: Row[] = r.rows.map((texts) => {
    const cells = columns.map((col, i) => (col.right ? [texts[i]] : split(texts[i], col.w)))
    return { cells, height: Math.max(...cells.map((c) => c.length)) * LINE + ROW_PAD }
  })
  const headRow = columns.map((col) => split(col.title, col.w))
  const headH = Math.max(...headRow.map((c) => c.length)) * LINE + ROW_PAD
  const tablePages: Row[][] = []
  let used = Infinity
  for (const row of rows) {
    if (used + row.height > bottom - top) {
      tablePages.push([])
      used = headH
    }
    tablePages[tablePages.length - 1].push(row)
    used += row.height
  }
  const total = 1 + tablePages.length

  await withOffscreenHost(async (host) => {
    // Лист 1: показатель, легенда, паутинка
    drawHeader(doc, r, logo, theme, 0, total)
    let y = top
    doc.setFont(PDF_FONT, 'bold').setFontSize(12).setTextColor(theme.color('ink-900'))
    doc.text(r.summary, PAGE_MARGIN, y + 12)
    y += 24
    if (r.axes.length >= MIN_RADAR_AXES) {
      drawLegend(doc, r, theme, PAGE_MARGIN, y + 10)
      y += LEGEND_H
    }
    const box = radarViewBox(r.axes, r.series.length)
    const scale = Math.min(contentW / box.width, (bottom - y - GAP) / box.height)
    const w = box.width * scale
    const markup = renderToStaticMarkup(
      <RadarSvg
        axes={r.axes}
        series={r.series}
        max={r.max}
        min={r.min}
        zones={r.zones}
        theme={theme}
        decorative
      />,
    )
    await placeSvg(doc, host, parseSvg(markup), {
      x: PAGE_MARGIN + (contentW - w) / 2,
      y: y + GAP / 2,
      width: w,
      height: box.height * scale,
    })

    // Листы 2…: таблица осей
    for (const [i, pageRows] of tablePages.entries()) {
      doc.addPage('a3', 'landscape')
      drawHeader(doc, r, logo, theme, i + 1, total)
      let ty = top
      drawRow(doc, columns, headRow, x0, ty, theme, true)
      ty += headH
      doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.5)
      doc.line(x0, ty, x0 + contentW, ty)
      for (const row of pageRows) {
        drawRow(doc, columns, row.cells, x0, ty, theme, false)
        ty += row.height
        doc.line(x0, ty, x0 + contentW, ty)
      }
    }
  })
  doc.save(r.filename)
  return { filename: r.filename, pages: total }
}
