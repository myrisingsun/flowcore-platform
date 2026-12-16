import { afterEach, describe, expect, it, vi } from 'vitest'
import { setContour } from '../src/api/contour'
import { heatmapFileName } from '../src/features/risk/analytics/heatmapExport'
import { heatmapMarkup } from '../src/features/risk/analytics/heatmapMarkup'
import { heatSize, wrapNotes } from '../src/features/risk/analytics/heatmap'
import { sliceFilterText } from '../src/features/risk/analytics/sliceNotes'
import { currentFieldsNote } from '../src/features/risk/analytics/model'
import { heatmapFixture } from './fixtures/riskAnalytics'

/** Выгрузка тепловой карты (PNG/PDF) без мока: построение SVG и подписей среза. */

const parse = (markup: string) =>
  new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement

const texts = (svg: Element) => [...svg.querySelectorAll('text')].map((t) => t.textContent ?? '')

// PDF-библиотеки нужны только самим выгрузкам; в тесте имени файла они не вызываются
vi.mock('jspdf', () => ({ jsPDF: class {} }))
vi.mock('svg2pdf.js', () => ({ svg2pdf: vi.fn() }))

describe('выгрузка тепловой карты', () => {
  afterEach(() => setContour(null))

  it('имя файла содержит код контура', () => {
    for (const code of ['developer', 'mc'] as const) {
      setContour(code)
      expect(heatmapFileName('pdf')).toMatch(
        new RegExp(`^Тепловая_карта_рисков_${code}_\\d{2}\\.\\d{2}\\.\\d{4}\\.pdf$`),
      )
    }
  })

  const notes = [
    sliceFilterText(new URLSearchParams('zone=orange&flag=gap&has_flags=true'), {
      q: 'Иванов',
      owner: 'Петров',
    }),
    currentFieldsNote(['flag', 'has_flags']) as string,
  ]

  it('подпись среза: русские названия и значения, свободный текст — «задан»', () => {
    expect(notes[0]).toBe(
      'Фильтры: поиск: задан; зона: Оранжевая; владелец: задан; флаги: Разрыв; есть флаги: да',
    )
    expect(notes[0]).not.toMatch(/Иванов|Петров/)
    expect(sliceFilterText(new URLSearchParams(), { q: '', owner: '' })).toBe('Фильтры: нет')
  })

  it('PNG: заголовок, подпись режима, пометки среза и сетка 1→5 × A→E', () => {
    const svg = parse(
      heatmapMarkup(
        heatmapFixture(),
        { caption: 'Текущая оценка · методология 1.0', notes },
        'png',
      ),
    )
    const all = texts(svg)
    expect(all).toContain('Тепловая карта рисков')
    expect(all).toContain('Текущая оценка · методология 1.0')
    expect(all.join(' ')).toContain('флаги: Разрыв')
    expect(all.join(' ')).toContain('На сегодня, не из снимка: флаги качества, наличие флагов')
    expect(all).toContain('Последствия')
    expect(all).toContain('/ Вероятность')
    const codes = all.filter((t) => /^[A-E][1-5]$/.test(t))
    expect(codes.slice(0, 5)).toEqual(['A1', 'B1', 'C1', 'D1', 'E1'])
    expect(codes.at(-1)).toBe('E5')
    expect(all).toContain('14')
    expect(Number(svg.getAttribute('height'))).toBe(heatSize(true, wrapNotes(notes).length).height)
  })

  it('PDF: без заголовка внутри SVG (он в колонтитуле) и без пустого отступа под него', () => {
    const png = parse(heatmapMarkup(heatmapFixture(), { caption: 'x', notes: [] }, 'png'))
    const pdf = parse(heatmapMarkup(heatmapFixture(), { caption: 'x', notes: [] }, 'pdf'))
    expect(texts(pdf)).not.toContain('Тепловая карта рисков')
    expect(Number(png.getAttribute('height')) - Number(pdf.getAttribute('height'))).toBe(44)
  })

  it('колонки — по рангу вероятности из ответа', () => {
    const data = heatmapFixture()
    data.probabilities = data.probabilities.map((p) => ({ ...p, rank: 6 - p.rank }))
    const codes = texts(parse(heatmapMarkup(data, { caption: 'x', notes: [] }, 'pdf'))).filter(
      (t) => /^[A-E][1-5]$/.test(t),
    )
    expect(codes.slice(0, 5)).toEqual(['E1', 'D1', 'C1', 'B1', 'A1'])
  })
})
