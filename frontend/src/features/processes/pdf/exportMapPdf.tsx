import { renderToStaticMarkup } from 'react-dom/server'
import type { ProcessNode } from '../../../api/processes'
import { BASE_SCALE, HEADER_H, PAGE_MARGIN, type PaperFormat } from '../../orgchart/pdf/pages'
import {
  createPdf,
  drawLogo,
  parseSvg,
  PDF_FONT,
  placeSvg,
  SVG_NS,
  withOffscreenHost,
} from '../../orgchart/pdf/pdfKit'
import { resolvedTheme } from '../../orgchart/theme'
import { MapContent } from '../MapSvg'
import { mapPdfFileName, planMapPages, type MapMode } from './pages'

export const MAP_TITLE = 'Карта ключевых бизнес-процессов'

/**
 * Векторный PDF карты процессов (ADR-03): svg2pdf.js + jsPDF, Open Sans встроен —
 * кириллица остаётся текстом и ищется в файле. Режим (`mode`) — как на экране: компактно,
 * подробно или с раскрытыми процессами.
 */
export async function exportProcessMapPdf(
  tree: readonly ProcessNode[],
  paper: PaperFormat,
  mode: MapMode,
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null,
  /** название сервиса — автор в свойствах PDF */
  creator: string,
): Promise<{ filename: string; pages: number }> {
  const pages = planMapPages(tree, paper, mode)
  const theme = resolvedTheme()
  const filename = mapPdfFileName(paper)
  const { doc, logo } = await createPdf(paper, MAP_TITLE, logoSrc, creator)
  const pageW = doc.internal.pageSize.getWidth()
  const right = pageW - PAGE_MARGIN

  await withOffscreenHost(async (host) => {
    for (const [i, page] of pages.entries()) {
      if (i > 0) doc.addPage(paper, 'landscape')
      const logoW = drawLogo(doc, logo, PAGE_MARGIN, PAGE_MARGIN)
      const textX = PAGE_MARGIN + (logoW ? logoW + 24 : 0)
      doc.setFont(PDF_FONT, 'bold').setFontSize(14).setTextColor(theme.color('ink-900'))
      doc.text(MAP_TITLE, textX, PAGE_MARGIN + 11)
      doc.setFont(PDF_FONT, 'normal').setFontSize(10).setTextColor(theme.color('grey-500'))
      doc.text(page.caption, textX, PAGE_MARGIN + 25)
      doc.text(`Страница ${i + 1} из ${pages.length}`, right, PAGE_MARGIN + 25, { align: 'right' })
      doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.75)
      doc.line(PAGE_MARGIN, PAGE_MARGIN + HEADER_H - 12, right, PAGE_MARGIN + HEADER_H - 12)

      const { layout } = page
      const markup = renderToStaticMarkup(
        <svg
          xmlns={SVG_NS}
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
        >
          <MapContent layout={layout} theme={theme} />
        </svg>,
      )
      const width = layout.width * BASE_SCALE * page.scale
      const height = layout.height * BASE_SCALE * page.scale
      await placeSvg(doc, host, parseSvg(markup), {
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
