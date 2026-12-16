import type { jsPDF } from 'jspdf'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OrgChartRoot, OrgMatrixLink } from '../../../api/orgchart'
import { fmtDate, fmtDelta, fmtUnits } from '../../requests/format'
import { ChartContent } from '../ChartSvg'
import { MATRIX_LEGEND, matrixPaths } from '../matrix'
import { type ChartTheme, resolvedTheme } from '../theme'
import { occupied, type Counts, type Mode } from '../model'
import { wrap } from '../text'
import {
  BASE_SCALE,
  HEADER_H,
  PAGE_MARGIN,
  pdfFileName,
  planDocument,
  sheetTotals,
  SUMMARY,
  type ChartPage,
  type PageSpec,
  type PaperFormat,
  type SummaryPage,
} from './pages'
import {
  createPdf,
  drawLogo,
  parseSvg,
  PDF_FONT as FONT,
  placeSvg,
  SVG_NS,
  withOffscreenHost,
  type Logo,
} from './pdfKit'

export interface ExportOptions {
  root: OrgChartRoot
  mode: Mode
  paper: PaperFormat
  structureDate: string | null
  /** «Факт» или «Расчёт: запрос …, версия …» — для колонтитула */
  modeLabel: string
  withOverview: boolean
  showNames: boolean
  /** почта и телефон под ФИО — текстом, без ссылок (переключатель «Контакты», ADR-16) */
  showContacts?: boolean
  /** блоков в ряду на листах департаментов (выбор «В ряд»); по умолчанию — по формату листа */
  columns?: number
  /** матричные связи (переключатель включён): пунктир и подписи на листах департаментов */
  matrix?: OrgMatrixLink[]
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
}

export interface ExportResult {
  filename: string
  pages: number
}

/** Зазор между подписью листа и «Страница i из n». */
const HEADER_GAP = 16
/**
 * Легенда линий своей строкой, если не помещается в строку подписи: шрифт мельче, базовая
 * линия — под линией шапки, над схемой (высота шапки HEADER_H не меняется).
 */
const LEGEND_LINE = { size: 8, y: HEADER_H - 3 } as const

/** Строка в ширину `width` текущим шрифтом: длиннее — обрезается с «…». */
function fitText(doc: jsPDF, text: string, width: number): string {
  if (doc.getTextWidth(text) <= width) return text
  let n = text.length
  while (n > 0 && doc.getTextWidth(`${text.slice(0, n).trimEnd()}…`) > width) n -= 1
  return `${text.slice(0, n).trimEnd()}…`
}

function drawHeader(
  doc: jsPDF,
  page: PageSpec,
  index: number,
  total: number,
  o: ExportOptions,
  logo: Logo | null,
  ink: string,
  muted: string,
  line: string,
) {
  const pageW = doc.internal.pageSize.getWidth()
  const logoW = drawLogo(doc, logo, PAGE_MARGIN, PAGE_MARGIN)

  const textX = PAGE_MARGIN + (logoW ? logoW + 24 : 0)
  doc.setFont(FONT, 'bold').setFontSize(14).setTextColor(ink)
  doc.text(
    `Управленческая структура на ${o.structureDate ? fmtDate(o.structureDate) : 'дату не указана'}`,
    textX,
    PAGE_MARGIN + 11,
  )

  const right = pageW - PAGE_MARGIN
  doc.setFont(FONT, 'bold').setFontSize(11).setTextColor(ink)
  doc.text(sheetTotals(page.summary), right, PAGE_MARGIN + 11, { align: 'right' })
  doc.setFont(FONT, 'normal').setFontSize(10).setTextColor(muted)
  const pageLabel = `Страница ${index + 1} из ${total}`
  doc.text(pageLabel, right, PAGE_MARGIN + 25, { align: 'right' })

  // подпись листа — до номера страницы (длинная — с «…»); легенда линий на листах с пунктиром
  // матричного подчинения — в той же строке, а если не помещается — своей строкой целиком
  const room = right - doc.getTextWidth(pageLabel) - HEADER_GAP - textX
  const caption = `${page.caption} · Численность: ${o.modeLabel}`
  const legend = page.kind === 'chart' && page.matrix ? MATRIX_LEGEND : ''
  const inline = !!legend && doc.getTextWidth(`${caption} · ${legend}`) <= room
  doc.text(fitText(doc, inline ? `${caption} · ${legend}` : caption, room), textX, PAGE_MARGIN + 25)
  if (legend && !inline) {
    doc.setFontSize(LEGEND_LINE.size)
    doc.text(legend, textX, PAGE_MARGIN + LEGEND_LINE.y)
  }

  doc.setDrawColor(line).setLineWidth(0.75)
  doc.line(PAGE_MARGIN, PAGE_MARGIN + HEADER_H - 12, right, PAGE_MARGIN + HEADER_H - 12)
}

/** Столбцы чисел сводки; «Расчёт» — с объектом и прирост (только в режиме расчёта). */
function summaryColumns(mode: Mode): Array<[string, (c: Counts) => string]> {
  const columns: Array<[string, (c: Counts) => string]> = [
    ['Штат', (c) => fmtUnits(c.staff)],
    ['Занято', (c) => fmtUnits(occupied(c))],
    ['Вакансий', (c) => fmtUnits(c.vacancies)],
  ]
  if (mode === 'calc')
    columns.push([
      'Расчёт',
      (c) => `${fmtUnits(c.withObject)}${c.delta !== 0 ? ` (${fmtDelta(c.delta)})` : ''}`,
    ])
  return columns
}

/** Таблица «Сводка» средствами jsPDF (text, line) шрифтом Open Sans; заголовок — на каждом листе. */
function drawSummary(doc: jsPDF, page: SummaryPage, mode: Mode, theme: ChartTheme) {
  const left = PAGE_MARGIN
  const right = doc.internal.pageSize.getWidth() - PAGE_MARGIN
  const columns = summaryColumns(mode)
  // ширина названия: до первого столбца чисел с зазором в отступ уровня
  const nameW = right - left - columns.length * SUMMARY.colW - SUMMARY.indent
  const colRight = (i: number) => right - (columns.length - 1 - i) * SUMMARY.colW
  const ink = theme.color('ink-900')
  const muted = theme.color('grey-500')
  const line = theme.color('grey-300')
  let y = PAGE_MARGIN + HEADER_H

  doc.setFont(FONT, 'bold').setFontSize(SUMMARY.fontSize).setTextColor(muted)
  doc.text('Подразделение', left, y + SUMMARY.headH - 10)
  columns.forEach(([title], i) =>
    doc.text(title, colRight(i), y + SUMMARY.headH - 10, { align: 'right' }),
  )
  y += SUMMARY.headH
  doc.setDrawColor(ink).setLineWidth(0.75)
  doc.line(left, y, right, y)

  for (const row of page.rows) {
    const strong = row.kind !== 'block'
    // строка департамента и компании отделена линией, блоки — без линий
    if (row.kind !== 'block' && y > PAGE_MARGIN + HEADER_H + SUMMARY.headH) {
      doc.setDrawColor(line).setLineWidth(0.5)
      doc.line(left, y, right, y)
    }
    const base = y + SUMMARY.rowH - 5
    const x = left + row.level * SUMMARY.indent
    const width = nameW - row.level * SUMMARY.indent
    doc
      .setFont(FONT, strong ? 'bold' : 'normal')
      .setFontSize(SUMMARY.fontSize)
      .setTextColor(ink)
    doc.text(wrap(row.name, width, SUMMARY.fontSize, strong, 1)[0], x, base)
    columns.forEach(([, value], i) =>
      doc.text(value(row.counts), colRight(i), base, { align: 'right' }),
    )
    y += SUMMARY.rowH
  }
}

function pageSvg(page: ChartPage, o: ExportOptions): SVGSVGElement {
  const { layout } = page
  const markup = renderToStaticMarkup(
    <svg
      xmlns={SVG_NS}
      width={layout.width}
      height={layout.height}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      // скобка пунктира у правого столбца выходит за край схемы — svg2pdf её не обрезает
      overflow={page.matrix ? 'visible' : undefined}
    >
      <ChartContent
        layout={layout}
        theme={resolvedTheme()}
        mode={o.mode}
        showNames={o.showNames}
        matrix={page.matrix && matrixPaths(layout, page.matrix)}
      />
    </svg>,
  )
  return parseSvg(markup)
}

/**
 * Векторный PDF схемы на клиенте (ADR-03): svg2pdf.js + jsPDF, шрифт Open Sans встроен из assets.
 * Текст остаётся текстом; ФИО попадают в файл только при `showNames`, почта и телефон —
 * только при `showContacts` (текстом, без ссылок). Первые листы — таблица «Сводка».
 */
export async function exportOrgchartPdf(o: ExportOptions): Promise<ExportResult> {
  const pages = planDocument({ ...o, showContacts: o.showNames && !!o.showContacts })
  const theme = resolvedTheme()
  const filename = pdfFileName(o.structureDate, o.mode)
  const { doc, logo } = await createPdf(
    o.paper,
    filename.replace(/\.pdf$/, ''),
    o.logoSrc,
    o.creator,
  )
  const pageW = doc.internal.pageSize.getWidth()

  await withOffscreenHost(async (host) => {
    for (const [i, page] of pages.entries()) {
      if (i > 0) doc.addPage(o.paper, 'landscape')
      drawHeader(
        doc,
        page,
        i,
        pages.length,
        o,
        logo,
        theme.color('ink-900'),
        theme.color('grey-500'),
        theme.color('grey-300'),
      )
      if (page.kind === 'summary') {
        drawSummary(doc, page, o.mode, theme)
        continue
      }
      const width = page.layout.width * BASE_SCALE * page.scale
      const height = page.layout.height * BASE_SCALE * page.scale
      await placeSvg(doc, host, pageSvg(page, o), {
        x: (pageW - width) / 2,
        y: PAGE_MARGIN + HEADER_H,
        width,
        height,
      })
    }
  })
  doc.save(filename)
  return { filename, pages: pages.length }
}
