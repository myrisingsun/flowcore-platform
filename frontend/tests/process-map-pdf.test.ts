import { describe, expect, it, vi } from 'vitest'
import { exportProcessMapPdf } from '../src/features/processes/pdf/exportMapPdf'
import { processTreeFixture, withDetails } from './fixtures/processes'

/**
 * PDF карты (спринт 34): листы строятся без обработчиков — в SVG нет кнопок «+», переключателей
 * и других элементов управления экрана. jsPDF и svg2pdf подменены: записывается разметка листов.
 */
const pdf = vi.hoisted(() => {
  const sheets: string[] = []
  const doc: Record<string, unknown> = new Proxy(
    { internal: { pageSize: { getWidth: () => 1190.55, getHeight: () => 841.89 } } },
    {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        if (prop === 'then') return undefined
        return () => receiver
      },
    },
  )
  return { sheets, doc }
})

vi.mock('../src/features/orgchart/pdf/pdfKit', () => ({
  PDF_FONT: 'Open Sans',
  SVG_NS: 'http://www.w3.org/2000/svg',
  createPdf: async () => ({ doc: pdf.doc, logo: null }),
  drawLogo: () => 0,
  withOffscreenHost: async (run: (host: HTMLElement) => Promise<unknown>) =>
    run(document.createElement('div')),
  parseSvg: (markup: string) => markup,
  placeSvg: async (_doc: unknown, _host: unknown, svg: string) => {
    pdf.sheets.push(svg)
  },
}))

describe('PDF карты процессов: без кнопок экрана', () => {
  it('компактно и подробно — в листах есть процессы, но нет «+» и переключателей', async () => {
    for (const mode of [{}, { details: { all: true, except: new Set<string>() } }]) {
      pdf.sheets.length = 0
      await exportProcessMapPdf(withDetails(processTreeFixture()), 'a3', mode, null, 'Синт-Сервис')
      expect(pdf.sheets.length).toBeGreaterThan(0)
      for (const svg of pdf.sheets) {
        expect(svg).toContain('data-process')
        expect(svg).not.toContain('data-add')
        expect(svg).not.toContain('data-toggle')
        expect(svg).not.toContain('role="button"')
        expect(svg).not.toContain('Добавить')
      }
    }
  })
})
