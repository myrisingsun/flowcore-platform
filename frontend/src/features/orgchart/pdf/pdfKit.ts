import { jsPDF } from 'jspdf'
import { svg2pdf } from 'svg2pdf.js'
import regularUrl from '../../../assets/fonts/OpenSans_400Regular.ttf?url'
import semiboldUrl from '../../../assets/fonts/OpenSans_600SemiBold.ttf?url'

/** Общие части векторного PDF (ADR-03): шрифт Open Sans, логотип, вывод SVG через svg2pdf. */

export const PDF_FONT = 'Open Sans'
export const SVG_NS = 'http://www.w3.org/2000/svg'

export interface Logo {
  data: string
  w: number
  h: number
}

export async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Не удалось загрузить ${url}: ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * Логотип для PDF; не загрузился или не PNG (настройку сменили, нет роли) — PDF без логотипа,
 * экспорт не падает.
 */
async function fetchLogo(url: string): Promise<Uint8Array | null> {
  try {
    const bytes = await fetchBytes(url)
    const isPng = bytes.length >= 24 && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)
    return isPng ? bytes : null
  } catch {
    return null
  }
}

export function toBinaryString(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return out
}

/** Размеры PNG из заголовка IHDR — чтобы сохранить пропорции логотипа. */
function pngSize(bytes: Uint8Array): { w: number; h: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  return { w: view.getUint32(16), h: view.getUint32(20) }
}

/**
 * Документ jsPDF (альбомный, pt) со встроенным Open Sans и логотипом контура (спринт 31):
 * `logoSrc` — адрес PNG (стандартный или своё изображение, сервер хранит PNG); `null` — скрыт.
 */
export async function createPdf(
  paper: 'a4' | 'a3' | 'a2',
  title: string,
  logoSrc: string | null,
  /** автор документа в свойствах PDF — название сервиса */
  creator: string,
): Promise<{ doc: jsPDF; logo: Logo | null }> {
  const [regular, semibold, logoBytes] = await Promise.all([
    fetchBytes(regularUrl),
    fetchBytes(semiboldUrl),
    logoSrc ? fetchLogo(logoSrc) : Promise.resolve(null),
  ])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: paper, compress: true })
  doc.addFileToVFS('OpenSans-Regular.ttf', btoa(toBinaryString(regular)))
  doc.addFileToVFS('OpenSans-SemiBold.ttf', btoa(toBinaryString(semibold)))
  doc.addFont('OpenSans-Regular.ttf', PDF_FONT, 'normal')
  doc.addFont('OpenSans-SemiBold.ttf', PDF_FONT, 'bold')
  doc.setProperties({ title, creator })
  const logo = logoBytes
    ? {
        data: `data:image/png;base64,${btoa(toBinaryString(logoBytes))}`,
        ...pngSize(logoBytes),
      }
    : null
  return { doc, logo }
}

/** Логотип в левом верхнем углу; возвращает ширину (pt), скрытый логотип — 0. */
export function drawLogo(doc: jsPDF, logo: Logo | null, x: number, y: number, h = 22): number {
  if (!logo) return 0
  const w = (h * logo.w) / logo.h
  doc.addImage(logo.data, 'PNG', x, y, w, h)
  return w
}

/**
 * Выводит SVG-разметки на страницы: svg2pdf читает вычисленные стили,
 * поэтому SVG временно помещается в документ (вне экрана).
 */
export async function withOffscreenHost<T>(run: (host: HTMLElement) => Promise<T>): Promise<T> {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none'
  document.body.appendChild(host)
  try {
    return await run(host)
  } finally {
    host.remove()
  }
}

/**
 * Символы, недопустимые в XML: разметка с таким символом (например, из текста, загруженного из
 * Excel) не разбирается, и выгрузка падает.
 */
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g

export function parseSvg(markup: string): SVGSVGElement {
  return new DOMParser().parseFromString(markup.replace(XML_ILLEGAL_RE, ''), 'image/svg+xml')
    .documentElement as unknown as SVGSVGElement
}

export async function placeSvg(
  doc: jsPDF,
  host: HTMLElement,
  element: SVGSVGElement,
  box: { x: number; y: number; width: number; height: number },
): Promise<void> {
  host.appendChild(element)
  try {
    await svg2pdf(element, doc, box)
  } finally {
    host.removeChild(element)
  }
}
