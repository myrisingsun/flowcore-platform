import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BASE_SCALE, PAGE_MARGIN, PAPER_PT, type PaperFormat } from '../../orgchart/pdf/pages'
import {
  createPdf,
  drawLogo,
  parseSvg,
  PDF_FONT,
  placeSvg,
  SVG_NS,
  withOffscreenHost,
} from '../../orgchart/pdf/pdfKit'
import { wrap } from '../../orgchart/text'
import { resolvedTheme } from '../../orgchart/theme'
import { displayCode } from '../../processes/model'
import type { HighlightInfo, LegendScenario, ScenarioInfo } from '../captions'
import type { ModelGraph } from '../graph'
import type { ModelLayout } from '../layout'
import { ModelContent } from '../ModelSvg'
import type { LevelScenario } from '../scenario'
import type { ModelActive } from '../trace'
import { flowsAppendix, pointsAppendix, type AppendixInput } from './appendix'
import { LegendSvg } from './LegendSvg'
import { planSections } from './pages'
import { MODEL_PDF_TITLE, modelPdfFileName, overviewSheet, pdfDateText } from './sheet'
import { StubsSvg } from './StubsSvg'
import { TableSvg } from './TableSvg'
import { planTablePages, TABLE } from './tables'

export interface ModelPdfInput {
  /** уровень схемы, как на экране */
  graph: Pick<ModelGraph, 'tones' | 'nodes'>
  /** раскладка с действующими переключателями «Показывать на схеме» (с маркерами точек) */
  layout: ModelLayout
  /** активные узлы и стрелки подсветки; null — приглушения нет */
  active: ModelActive | null
  /** подсветка словами для колонтитула; null — подсветки нет */
  highlight: HighlightInfo | null
  /**
   * Сценарий (спринт 39): неактивные узлы и стрелки, счётчики — как на экране; с «Скрыть
   * неактивные» раскладка `layout` уже без них. null — выбора нет.
   */
  scenario?: LevelScenario | null
  /** сценарий словами для колонтитула; null — выбора нет */
  scenarioInfo?: ScenarioInfo | null
  /** для легенды: есть ли условия и выбор */
  legendScenario?: LegendScenario
  /** название контура — в колонтитул и имя файла */
  contour: string
  paper: PaperFormat
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
  /**
   * Состав (спринт 40): листы по участкам и приложения; обзорный лист — всегда. По умолчанию —
   * только обзорный лист.
   */
  parts?: ModelPdfParts
  /** данные приложений «Входы и выходы» и «Контрольные точки»; без них приложений нет */
  appendix?: AppendixInput | null
  date?: Date
}

export interface ModelPdfParts {
  sections: boolean
  appendices: boolean
}

/** Размер текста колонтитула, pt. */
const CAPTION_PT = 10
/** Отступ между схемой и легендой, pt (как у обзорного листа). */
const LEGEND_GAP = 10

/**
 * PDF схемы процессной модели (ADR-03, ADR-27, ADR-30): альбомные листы A3 или A2 — обзорный лист
 * (схема целиком, спринт 37), листы по участкам (колонки в читаемом масштабе,
 * стрелки между участками — заглушками с кодом, `planSections`) и приложения «Входы и выходы» и
 * «Контрольные точки» (SVG-таблицы, `planTablePages`). Всё — в текущем состоянии экрана:
 * подсветка (приглушение), сценарий, «Скрыть неактивные», переключатели вида. Без выбора узла и
 * стрелки: `ModelContent` статичен. svg2pdf.js + jsPDF, Open Sans встроен — кириллица остаётся
 * текстом. Колонтитул каждого листа: «Процессная модель», контур, подсветка и сценарий
 * словами (владелец, название точки, сценарий — свободные тексты, ADR-12, ADR-28, ADR-29), «Лист
 * N из M» и дата; легенда — на обзорном листе и первом листе участков. В имени файла — только
 * контур и дата.
 */
export async function exportModelPdf({
  graph,
  layout,
  active,
  highlight,
  scenario = null,
  scenarioInfo = null,
  legendScenario,
  contour,
  paper,
  logoSrc,
  creator,
  parts = { sections: false, appendices: false },
  appendix = null,
  date = new Date(),
}: ModelPdfInput): Promise<{ filename: string }> {
  const theme = resolvedTheme()
  const filename = modelPdfFileName(contour, date)
  const { notes, sheet } = overviewSheet({
    graph,
    layout,
    highlight,
    scenarioInfo,
    legendScenario,
    paper,
  })
  const sections = parts.sections ? planSections(layout, sheet.area, sheet.scale) : []
  // таблицы — в масштабе 100 % по ширине области листа, под колонтитулом
  const [, ph] = PAPER_PT[paper]
  const tableW = sheet.area.w / BASE_SCALE
  const tableH = (ph - PAGE_MARGIN * 2 - sheet.headerH) / BASE_SCALE
  const tables =
    parts.appendices && appendix
      ? [flowsAppendix(appendix), pointsAppendix(appendix)].map((table) => {
          const columns = table.columns.map((col) => ({
            title: col.title,
            width: col.share * tableW,
          }))
          const plan = planTablePages(
            columns,
            table.rows.map((row) => row.cells),
            {
              height: tableH - TABLE.titleH,
              size: TABLE.size,
              lh: TABLE.lh,
              padX: TABLE.padX,
              padY: TABLE.padY,
            },
          )
          const muted = new Set(table.rows.flatMap((row, i) => (row.muted ? [i] : [])))
          return { table, columns, plan, muted }
        })
      : []
  const total = 1 + sections.length + tables.reduce((sum, { plan }) => sum + plan.pages.length, 0)

  const { doc, logo } = await createPdf(paper, MODEL_PDF_TITLE, logoSrc, creator)
  const pageW = doc.internal.pageSize.getWidth()
  const right = pageW - PAGE_MARGIN
  const dateText = pdfDateText(date)
  // длинный заголовок и подсветка — в одну строку с многоточием
  const line = (text: string, width: number) => wrap(text, width, CAPTION_PT, false, 1)[0] ?? ''
  let page = 0
  /** Новый лист с колонтитулом; `part` — участок или приложение после контура. */
  const header = (part: string | null) => {
    page += 1
    if (page > 1) doc.addPage(paper, 'landscape')
    const logoW = drawLogo(doc, logo, PAGE_MARGIN, PAGE_MARGIN)
    const textX = PAGE_MARGIN + (logoW ? logoW + 24 : 0)
    doc.setFont(PDF_FONT, 'bold').setFontSize(14).setTextColor(theme.color('ink-900'))
    doc.text(MODEL_PDF_TITLE, textX, PAGE_MARGIN + 11)
    doc.setFont(PDF_FONT, 'normal').setFontSize(CAPTION_PT).setTextColor(theme.color('grey-500'))
    doc.text(
      line(part ? `${contour} · ${part}` : contour, right - textX - 90),
      textX,
      PAGE_MARGIN + 25,
    )
    doc.text(dateText, right, PAGE_MARGIN + 25, { align: 'right' })
    doc.setTextColor(theme.color('ink-900'))
    notes.forEach((note, i) =>
      doc.text(line(note, right - textX), textX, PAGE_MARGIN + 39 + i * 14),
    )
    doc.setTextColor(theme.color('grey-500'))
    doc.text(`Лист ${page} из ${total}`, right, PAGE_MARGIN + 11, { align: 'right' })
    doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.75)
    doc.line(PAGE_MARGIN, PAGE_MARGIN + sheet.headerH - 12, right, PAGE_MARGIN + sheet.headerH - 12)
  }

  const svg = (width: number, height: number, content: ReactElement) =>
    parseSvg(
      renderToStaticMarkup(
        <svg xmlns={SVG_NS} width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          {content}
        </svg>,
      ),
    )
  const codes = new Map(layout.nodes.map((n) => [n.number, displayCode(n.process)]))
  await withOffscreenHost(async (host) => {
    const { chart, legend } = sheet
    const legendSvg = svg(
      legend.layout.width,
      legend.layout.height,
      <LegendSvg legend={legend.layout} theme={theme} />,
    )
    header(null)
    await placeSvg(
      doc,
      host,
      svg(
        layout.width,
        layout.height,
        <ModelContent layout={layout} theme={theme} active={active} scenario={scenario} />,
      ),
      { x: chart.x, y: chart.y, width: chart.w, height: chart.h },
    )
    await placeSvg(doc, host, legendSvg, {
      x: legend.x,
      y: legend.y,
      width: legend.w,
      height: legend.h,
    })

    for (const section of sections) {
      header(`Участок ${section.n} из ${sections.length}`)
      const { layout: part, scale } = section
      const w = part.width * BASE_SCALE * scale
      const h = part.height * BASE_SCALE * scale
      const box = { x: sheet.area.x + (sheet.area.w - w) / 2, y: sheet.area.y, width: w, height: h }
      await placeSvg(
        doc,
        host,
        svg(
          part.width,
          part.height,
          <>
            <ModelContent
              layout={part}
              theme={theme}
              active={active}
              scenario={scenario}
              codes={codes}
            />
            <StubsSvg stubs={section.stubs} theme={theme} active={active} scenario={scenario} />
          </>,
        ),
        box,
      )
      if (section.n === 1)
        await placeSvg(
          doc,
          host,
          svg(
            legend.layout.width,
            legend.layout.height,
            <LegendSvg legend={legend.layout} theme={theme} />,
          ),
          { x: legend.x, y: box.y + h + LEGEND_GAP, width: legend.w, height: legend.h },
        )
    }

    for (const { table, columns, plan, muted } of tables) {
      for (const [i, tablePage] of plan.pages.entries()) {
        header(`Приложение «${table.title}»`)
        await placeSvg(
          doc,
          host,
          svg(
            tableW,
            tableH,
            <TableSvg
              title={table.title}
              continued={i > 0}
              columns={columns}
              plan={plan}
              page={tablePage}
              muted={muted}
              empty={table.empty}
              width={tableW}
              theme={theme}
            />,
          ),
          {
            x: PAGE_MARGIN,
            y: PAGE_MARGIN + sheet.headerH,
            width: sheet.area.w,
            height: tableH * BASE_SCALE,
          },
        )
      }
    }
  })
  doc.save(filename)
  return { filename }
}
