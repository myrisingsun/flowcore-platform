import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAGE_MARGIN } from '../src/features/orgchart/pdf/pages'
import { createPdf } from '../src/features/orgchart/pdf/pdfKit'
import { exportRadarReportPdf, type RadarReport } from '../src/features/maturity/pdf/radarReportPdf'
import { exportProcessMapPdf, MAP_TITLE } from '../src/features/processes/pdf/exportMapPdf'
import { exportHeatmapPdf } from '../src/features/risk/analytics/heatmapExport'
import { processTreeFixture } from './fixtures/processes'
import { heatmapFixture } from './fixtures/riskAnalytics'

/**
 * Логотип контура в PDF (спринт 31): настоящий createPdf с подменённым jsPDF — записываются
 * вызовы addImage и text; шрифты и логотип отдаёт заглушка fetch.
 */
const pdf = vi.hoisted(() => {
  const state = {
    images: [] as unknown[][],
    texts: [] as Array<{ text: string; x: number }>,
    properties: [] as Array<Record<string, string>>,
  }
  class FakePdf {
    internal = { pageSize: { getWidth: () => 1190.55, getHeight: () => 841.89 } }
    constructor() {
      return new Proxy(this, {
        get(target, prop, receiver) {
          if (prop in target) return Reflect.get(target, prop, receiver)
          if (prop === 'then') return undefined
          if (prop === 'setProperties')
            return (props: Record<string, string>) => {
              state.properties.push(props)
              return receiver
            }
          if (prop === 'addImage') return (...args: unknown[]) => state.images.push(args)
          if (prop === 'text')
            return (text: string | string[], x: number) => {
              state.texts.push({ text: String(text), x })
              return receiver
            }
          if (prop === 'splitTextToSize') return (text: string) => [text]
          if (prop === 'getTextWidth') return (text: string) => text.length * 5
          return () => receiver
        },
      })
    }
  }
  return { state, FakePdf }
})

vi.mock('jspdf', () => ({ jsPDF: pdf.FakePdf }))
vi.mock('svg2pdf.js', () => ({ svg2pdf: vi.fn(async () => undefined) }))

const CREATOR = 'Синт-Сервис'
const LOGO_SRC = '/api/v1/branding/developer/logo.png?v=1'

/** PNG-заголовок 200×44: сигнатура и IHDR достаточно для размеров. */
function pngBytes(w = 200, h = 44): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, w)
  view.setUint32(20, h)
  return bytes
}

/** Шрифты — любые байты; логотип — ответ `logo`. */
function stubFetch(logo: () => Response) {
  const fetchMock = vi.fn(async (url: string) =>
    url.includes('logo.png') ? logo() : new Response(new Uint8Array([1, 2, 3])),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const pngResponse = () => new Response(pngBytes(), { headers: { 'Content-Type': 'image/png' } })

beforeEach(() => {
  pdf.state.images = []
  pdf.state.texts = []
  pdf.state.properties = []
})

afterEach(() => vi.unstubAllGlobals())

describe('createPdf: логотип не загрузился', () => {
  it('404 (настройку сменили) — PDF без логотипа, без ошибки', async () => {
    stubFetch(() => new Response(JSON.stringify({ detail: 'нет' }), { status: 404 }))
    await expect(createPdf('a4', 'Тест', LOGO_SRC, CREATOR)).resolves.toMatchObject({ logo: null })
  })

  it('ответ не PNG — PDF без логотипа', async () => {
    stubFetch(() => new Response('{"detail":"нет"}'))
    await expect(createPdf('a4', 'Тест', LOGO_SRC, CREATOR)).resolves.toMatchObject({ logo: null })
  })

  it('сеть недоступна для логотипа — PDF без логотипа', async () => {
    stubFetch(() => {
      throw new TypeError('network')
    })
    await expect(createPdf('a4', 'Тест', LOGO_SRC, CREATOR)).resolves.toMatchObject({ logo: null })
  })

  it('PNG — размеры из заголовка', async () => {
    stubFetch(pngResponse)
    const { logo } = await createPdf('a4', 'Тест', LOGO_SRC, CREATOR)
    expect(logo).toMatchObject({ w: 200, h: 44 })
  })

  it('автор документа — название сервиса, а не прежний бренд', async () => {
    stubFetch(pngResponse)
    await createPdf('a4', 'Тест', null, 'Синт-Сервис')
    expect(pdf.state.properties).toEqual([{ title: 'Тест', creator: 'Синт-Сервис' }])
  })

  it('шрифт не загрузился — понятная ошибка', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 })),
    )
    await expect(createPdf('a4', 'Тест', null, CREATOR)).rejects.toThrow(/Не удалось загрузить/)
  })
})

const radarReport = (logoSrc: string | null): RadarReport => ({
  title: 'Зрелость процессов',
  filename: 'Зрелость.pdf',
  caption: 'Все процессы',
  contourName: 'Застройщик',
  today: '04.12.2026',
  summary: 'Общий уровень: 2,5',
  axes: ['1', '2', '3'].map((code) => ({ key: code, code, name: `Процесс ${code}` })),
  series: [{ name: 'Текущий', values: [1, 2, 3] }],
  max: 5,
  columns: [
    { title: 'Процесс', w: 300 },
    { title: 'Уровень', w: 80, right: true },
  ],
  rows: [['Процесс 1', '1']],
  logoSrc,
  creator: CREATOR,
})

const exports: Array<{
  name: string
  title: string
  run: (logoSrc: string | null) => Promise<unknown>
}> = [
  {
    name: 'карта процессов',
    title: MAP_TITLE,
    run: (logoSrc) => exportProcessMapPdf(processTreeFixture(), 'a3', {}, logoSrc, CREATOR),
  },
  {
    name: 'тепловая карта',
    title: 'Тепловая карта рисков',
    run: (logoSrc) =>
      exportHeatmapPdf(heatmapFixture(), { caption: 'Срез', notes: [] }, logoSrc, CREATOR),
  },
  {
    name: 'паутинка',
    title: 'Зрелость процессов',
    run: (logoSrc) => exportRadarReportPdf(radarReport(logoSrc)),
  },
]

describe.each(exports)('PDF «$name»: логотип контура', ({ title, run }) => {
  const titleX = () => pdf.state.texts.find((t) => t.text === title)?.x
  // поле: у тепловой карты — 28 pt, у остальных — PAGE_MARGIN
  const margins = [28, PAGE_MARGIN]

  it('скрыт (null) — изображения нет, заголовок от поля', async () => {
    const fetchMock = stubFetch(pngResponse)
    await run(null)
    expect(pdf.state.images).toEqual([])
    expect(margins).toContain(titleX())
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('logo.png'))).toBe(false)
  })

  it('своё изображение — addImage, заголовок сдвинут вправо', async () => {
    stubFetch(pngResponse)
    await run(LOGO_SRC)
    expect(pdf.state.images.length).toBeGreaterThan(0)
    const [data, format, x, , w, h] = pdf.state.images[0]
    expect(String(data)).toMatch(/^data:image\/png;base64,/)
    expect(format).toBe('PNG')
    expect(w).toBe(100)
    expect(h).toBe(22)
    expect(titleX()).toBe(Number(x) + 100 + 24)
  })

  it('логотип 404 — PDF без логотипа, заголовок от поля', async () => {
    stubFetch(() => new Response('', { status: 404 }))
    await expect(run(LOGO_SRC)).resolves.toBeDefined()
    expect(pdf.state.images).toEqual([])
    expect(margins).toContain(titleX())
  })
})
