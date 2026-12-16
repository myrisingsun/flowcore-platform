import { getContour } from '../../../api/contour'
import type { RiskHeatmap } from '../../../api/riskAnalytics'
import regularUrl from '../../../assets/fonts/OpenSans_400Regular.ttf?url'
import semiboldUrl from '../../../assets/fonts/OpenSans_600SemiBold.ttf?url'
import {
  createPdf,
  drawLogo,
  fetchBytes,
  parseSvg,
  PDF_FONT,
  placeSvg,
  toBinaryString,
  withOffscreenHost,
} from '../../orgchart/pdf/pdfKit'
import { resolvedTheme } from '../../orgchart/theme'
import { heatmapMarkup, type HeatmapExportInfo } from './heatmapMarkup'
import { heatSize, wrapNotes } from './heatmap'

/**
 * Выгрузка тепловой карты в браузере (FR-S-07): PDF — векторный (svg2pdf.js + jsPDF, Open Sans
 * встроен, ADR-03), PNG — та же SVG через canvas (шрифт встроен в SVG). Отдельный чанк.
 */

const TITLE = 'Тепловая карта рисков'
const MARGIN = 28
const HEADER_H = 44

const stamp = () => new Date().toLocaleDateString('ru-RU').replace(/\//g, '.')
export const heatmapFileName = (ext: 'pdf' | 'png') =>
  `Тепловая_карта_рисков_${getContour() ?? 'contour'}_${stamp()}.${ext}`

export async function exportHeatmapPdf(
  data: RiskHeatmap,
  info: HeatmapExportInfo,
  /** логотип контура (спринт 31); `null` — скрыт */
  logoSrc: string | null,
  /** название сервиса — автор в свойствах PDF */
  creator: string,
): Promise<string> {
  const theme = resolvedTheme()
  const filename = heatmapFileName('pdf')
  const { doc, logo } = await createPdf('a4', TITLE, logoSrc, creator)
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const logoW = drawLogo(doc, logo, MARGIN, MARGIN)
  const textX = MARGIN + (logoW ? logoW + 24 : 0)
  doc.setFont(PDF_FONT, 'bold').setFontSize(14).setTextColor(theme.color('ink-900'))
  doc.text(TITLE, textX, MARGIN + 11)
  doc.setFont(PDF_FONT, 'normal').setFontSize(10).setTextColor(theme.color('grey-500'))
  doc.text(info.caption, textX, MARGIN + 25)
  doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.75)
  doc.line(MARGIN, MARGIN + HEADER_H - 12, pageW - MARGIN, MARGIN + HEADER_H - 12)

  const size = heatSize(false, wrapNotes(info.notes).length)
  const boxW = pageW - 2 * MARGIN
  const boxH = pageH - 2 * MARGIN - HEADER_H
  const scale = Math.min(boxW / size.width, boxH / size.height, 1)
  const width = size.width * scale
  const height = size.height * scale
  await withOffscreenHost((host) =>
    placeSvg(doc, host, parseSvg(heatmapMarkup(data, info, 'pdf')), {
      x: (pageW - width) / 2,
      y: MARGIN + HEADER_H,
      width,
      height,
    }),
  )
  doc.save(filename)
  return filename
}

async function fontFaces(): Promise<string> {
  const [regular, semibold] = await Promise.all([fetchBytes(regularUrl), fetchBytes(semiboldUrl)])
  const face = (bytes: Uint8Array, weight: number) =>
    `@font-face{font-family:'${PDF_FONT}';font-weight:${weight};` +
    `src:url(data:font/ttf;base64,${btoa(toBinaryString(bytes))}) format('truetype');}`
  return face(regular, 400) + face(semibold, 700)
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('svg'))
    image.src = url
  })
}

export async function exportHeatmapPng(
  data: RiskHeatmap,
  info: HeatmapExportInfo,
): Promise<string> {
  const filename = heatmapFileName('png')
  const svg = heatmapMarkup(data, info, 'png', await fontFaces())
  const { width, height } = heatSize(true, wrapNotes(info.notes).length)
  const svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const image = await loadImage(svgUrl)
    const ratio = 2
    const canvas = document.createElement('canvas')
    canvas.width = width * ratio
    canvas.height = height * ratio
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas')
    context.scale(ratio, ratio)
    context.drawImage(image, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('png')
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } finally {
    URL.revokeObjectURL(svgUrl)
  }
  return filename
}
