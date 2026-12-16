import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { PAGE_MARGIN, PAPER_PT, type PaperFormat } from '../src/features/orgchart/pdf/pages'
import {
  highlightText,
  legendBands,
  type HighlightInfo,
} from '../src/features/process-model/captions'
import { buildModelGraph, outputItems } from '../src/features/process-model/graph'
import { highlightOf, unusedNumbers, type Highlight } from '../src/features/process-model/highlight'
import { pointProcessNumbers } from '../src/features/process-model/points'
import { buildModelLayout } from '../src/features/process-model/layout'
import { exportModelPdf } from '../src/features/process-model/pdf/exportModelPdf'
import {
  legendLayout,
  modelPdfFileName,
  pdfDateText,
  planModelSheet,
} from '../src/features/process-model/pdf/sheet'
import type { ViewFieldKey } from '../src/features/process-model/viewFields'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  POSITION_PROCESSES,
  pointsFixture,
  positionFixture,
  processPointsFixture,
} from './fixtures/processModel'
import { output } from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import { json, mockApi, testUser, type TestRole } from './helpers'

/**
 * Обзорный PDF схемы процессной модели (спринт 37, ADR-27): один лист A3 или A2 в текущем
 * состоянии схемы. jsPDF и svg2pdf подменены: записываются разметка SVG, место на листе, тексты
 * колонтитула и имя файла. Данные синтетические — «Синт-…».
 */
const pdf = vi.hoisted(() => {
  const SIZES: Record<string, [number, number]> = {
    a3: [1190.55, 841.89],
    a2: [1683.78, 1190.55],
  }
  const state = {
    sheets: [] as string[],
    boxes: [] as Array<{ x: number; y: number; width: number; height: number }>,
    texts: [] as string[],
    saved: [] as string[],
    papers: [] as string[],
    size: SIZES.a3,
  }
  const target: Record<string, unknown> = {
    internal: { pageSize: { getWidth: () => state.size[0], getHeight: () => state.size[1] } },
    save: (name: string) => void state.saved.push(name),
  }
  const doc: unknown = new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop in obj) return Reflect.get(obj, prop, receiver)
      if (prop === 'then') return undefined
      if (prop === 'text')
        return (text: string) => {
          state.texts.push(text)
          return receiver
        }
      return () => receiver
    },
  })
  const reset = () => {
    for (const list of [state.sheets, state.boxes, state.texts, state.saved, state.papers])
      list.length = 0
  }
  return { state, doc, SIZES, reset }
})

vi.mock('../src/features/orgchart/pdf/pdfKit', () => ({
  PDF_FONT: 'Open Sans',
  SVG_NS: 'http://www.w3.org/2000/svg',
  createPdf: async (paper: string) => {
    pdf.state.papers.push(paper)
    pdf.state.size = pdf.SIZES[paper]
    return { doc: pdf.doc, logo: null }
  },
  drawLogo: () => 0,
  withOffscreenHost: async (run: (host: HTMLElement) => Promise<unknown>) =>
    run(document.createElement('div')),
  parseSvg: (markup: string) => markup,
  placeSvg: async (
    _doc: unknown,
    _host: unknown,
    svg: string,
    box: { x: number; y: number; width: number; height: number },
  ) => {
    pdf.state.sheets.push(svg)
    pdf.state.boxes.push(box)
  },
}))

// настоящий разбор разметки (`parseSvg`) берётся через `vi.importActual`: библиотеки PDF в jsdom
// не загружаются — подменены пустыми
vi.mock('jspdf', () => ({ jsPDF: class {} }))
vi.mock('svg2pdf.js', () => ({ svg2pdf: async () => undefined }))

// цвета темы — названия токенов: в разметке видно, каким токеном закрашен элемент
vi.mock('../src/features/orgchart/theme', async (original) => ({
  ...(await original<typeof import('../src/features/orgchart/theme')>()),
  resolvedTheme: () => ({
    color: (token: string) => `token-${token}`,
    font: 'Open Sans',
    bold: 'bold',
  }),
}))

beforeEach(() => pdf.reset())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

const DATE = new Date(2026, 11, 6)
const ALL_FIELDS = new Set<ViewFieldKey>(['expanded', 'owner', 'io', 'external'])

function model(fields: ReadonlySet<ViewFieldKey> = new Set()) {
  const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
  return { graph, layout: buildModelLayout(graph, { fields }) }
}

async function exportWith(
  highlight: Highlight | null,
  info: HighlightInfo | null,
  { paper = 'a3' as PaperFormat, fields = ALL_FIELDS } = {},
) {
  const { graph, layout } = model(fields)
  const active = highlightOf(graph, highlight)
  const result = await exportModelPdf({
    graph,
    layout,
    active,
    highlight: info,
    contour: 'Застройщик',
    paper,
    logoSrc: null,
    creator: 'Синт-Сервис',
    date: DATE,
  })
  return { graph, layout, active, result }
}

const count = (text: string, part: string) => text.split(part).length - 1

/** В разметке листа нет элементов управления экрана и того, чего не понимает svg2pdf. */
function expectStatic(svg: string) {
  for (const part of [
    '<button',
    'foreignObject',
    '<marker',
    'var(',
    'tabindex',
    'tabIndex',
    'role="button"',
    'aria-pressed',
    'data-edge-hit',
    'data-layer="edge-hits"',
    'data-selected',
    'cursor',
    'transparent',
  ])
    expect(svg, part).not.toContain(part)
}

describe('PDF процессной модели · лист', () => {
  it('имя файла — контур и дата, дата колонтитула', () => {
    expect(modelPdfFileName('Застройщик', DATE)).toBe('Процессная_модель-Застройщик-06122026.pdf')
    expect(modelPdfFileName('Управляющая компания', new Date(2027, 0, 9))).toBe(
      'Процессная_модель-Управляющая_компания-09012027.pdf',
    )
    expect(pdfDateText(DATE)).toBe('06.12.2026')
  })

  it('схема целиком на одном листе A3 и A2: масштаб не больше 100 %, легенда под схемой', () => {
    const { layout } = model(ALL_FIELDS)
    const bands = [{ tone: 'core' as const, label: 'Основные процессы' }]
    const scales = (['a3', 'a2'] as const).map((paper) => {
      const [pw, ph] = PAPER_PT[paper]
      const sheet = planModelSheet(layout, bands, paper, true)
      const { chart, legend } = sheet
      expect(sheet.scale).toBeLessThanOrEqual(1)
      expect(chart.w).toBeCloseTo(layout.width * 0.75 * sheet.scale, 6)
      expect(chart.h).toBeCloseTo(layout.height * 0.75 * sheet.scale, 6)
      expect(chart.w).toBeLessThanOrEqual(sheet.area.w + 1e-6)
      expect(chart.h).toBeLessThanOrEqual(sheet.area.h + 1e-6)
      // схема — под колонтитулом, по центру ширины листа
      expect(chart.y).toBe(PAGE_MARGIN + sheet.headerH)
      expect(chart.x + chart.w / 2).toBeCloseTo(pw / 2, 6)
      // легенда — сразу под схемой, у левого поля, внутри полей листа
      expect(legend.y).toBeCloseTo(chart.y + chart.h + 10, 6)
      expect(legend.x).toBe(PAGE_MARGIN)
      expect(legend.x + legend.w).toBeLessThanOrEqual(pw - PAGE_MARGIN)
      expect(legend.y + legend.h).toBeLessThanOrEqual(ph - PAGE_MARGIN + 1e-6)
      // без строки подсветки колонтитул ниже — схеме больше места
      expect(planModelSheet(layout, bands, paper, false).area.h).toBeGreaterThan(sheet.area.h)
      return sheet.scale
    })
    // модель шире листа A3: на A2 она крупнее
    expect(scales[0]).toBeLessThan(1)
    expect(scales[1]).toBeGreaterThan(scales[0])
    // небольшая схема не растягивается
    expect(planModelSheet({ width: 400, height: 300 }, bands, 'a2', false).scale).toBe(1)
    // схема во всю высоту области: легенда — у нижнего поля листа
    const tall = planModelSheet({ width: 400, height: 4000 }, bands, 'a3', false)
    expect(tall.legend.y + tall.legend.h).toBeCloseTo(PAPER_PT.a3[1] - PAGE_MARGIN, 6)
  })

  it('легенда: цвета типов и образцы стрелок, перенос по ширине', () => {
    const bands = [
      { tone: 'manage' as const, label: 'Управление' },
      { tone: 'core' as const, label: 'Основные процессы — цепочка' },
      { tone: 'support' as const, label: 'Обеспечение' },
    ]
    const wide = legendLayout(bands, 4000)
    expect(wide.items.map((item) => item.label)).toEqual([
      'Управление',
      'Основные процессы — цепочка',
      'Обеспечение',
      'Передача результата получателю',
      'Число связей в стрелке',
      'Ветвление стрелки (без точки — пересечение)',
    ])
    expect(new Set(wide.items.map((item) => item.y)).size).toBe(1)
    expect(wide.height).toBe(wide.rowH)
    const narrow = legendLayout(bands, 700)
    expect(new Set(narrow.items.map((item) => item.y)).size).toBeGreaterThan(1)
    expect(narrow.width).toBeLessThanOrEqual(700)
    for (const row of new Set(narrow.items.map((item) => item.y))) {
      const xs = narrow.items.filter((item) => item.y === row).map((item) => item.x)
      expect(xs[0]).toBe(0)
      expect([...xs].sort((a, b) => a - b)).toEqual(xs)
    }
  })

  it('подсветка словами', () => {
    expect(highlightText(null)).toBeNull()
    expect(highlightText({ kind: 'direction', label: 'Синт-Девелопмент' })).toBe(
      'Подсветка: направление — Синт-Девелопмент',
    )
    expect(highlightText({ kind: 'unit', label: 'Синт-Проектный офис' })).toBe(
      'Подсветка: подразделение — Синт-Проектный офис',
    )
    expect(highlightText({ kind: 'owner', label: 'Синт-Главный инженер', scope: 'result' })).toBe(
      'Подсветка: владелец — Синт-Главный инженер (отвечает за результат)',
    )
    expect(highlightText({ kind: 'owner', label: 'Синт-Директор по продажам', scope: 'all' })).toBe(
      'Подсветка: владелец — Синт-Директор по продажам (все процессы)',
    )
    expect(
      highlightText({ kind: 'trace', code: 'Д.8', direction: 'to', depth: 'neighbours' }),
    ).toBe('Трассировка: Д.8 — к процессу, соседи')
    expect(highlightText({ kind: 'trace', code: 'Д.8', direction: 'from', depth: 'all' })).toBe(
      'Трассировка: Д.8 — от процесса, вся цепочка',
    )
    expect(highlightText({ kind: 'trace', code: '2.14', direction: 'both', depth: 'all' })).toBe(
      'Трассировка: 2.14 — в обе стороны, вся цепочка',
    )
  })
})

describe('PDF процессной модели · выгрузка', () => {
  it('без подсветки: схема и легенда — статичный SVG, колонтитул, имя файла', async () => {
    const { graph, layout, result } = await exportWith(null, null)
    expect(result.filename).toBe('Процессная_модель-Застройщик-06122026.pdf')
    expect(pdf.state.saved).toEqual([result.filename])
    expect(pdf.state.papers).toEqual(['a3'])
    // колонтитул: заголовок, контур, дата, «Лист N из M» (спринт 40)
    expect(pdf.state.texts).toEqual([
      'Процессная модель',
      'Застройщик',
      '06.12.2026',
      'Лист 1 из 1',
    ])

    const [chart, legend] = pdf.state.sheets
    expect(pdf.state.sheets).toHaveLength(2)
    expectStatic(chart)
    expectStatic(legend)
    expect(chart).toContain(`viewBox="0 0 ${layout.width} ${layout.height}"`)
    expect(count(chart, 'data-process=')).toBe(layout.nodes.length)
    expect(count(chart, 'data-edge=')).toBe(layout.edges.length)
    expect(chart).not.toContain('data-dim')
    // кириллица — текстом шрифта Open Sans
    expect(chart).toContain('font-family="Open Sans"')
    expect(chart).toContain('Строительство')
    // переключатели вида: владелец и входы / выходы — в узлах
    expect(chart).toContain('Владелец: ')
    expect(chart).toContain('ВХОДЫ')
    // цвета типов — только присутствующих на схеме, как на экране; затем образцы стрелок
    const tones = legendBands(graph)
    expect(tones.length).toBeGreaterThan(0)
    for (const { label } of tones) expect(legend).toContain(label)
    for (const label of ['Передача результата получателю', 'Число связей в стрелке'])
      expect(legend).toContain(label)
    expect(count(legend, 'data-legend')).toBe(tones.length + 3)

    // схема — по центру листа под колонтитулом, легенда — сразу под схемой
    const [pw, ph] = PAPER_PT.a3
    const [box, legendBox] = pdf.state.boxes
    expect(box.x + box.width / 2).toBeCloseTo(pw / 2, 6)
    expect(box.x).toBeGreaterThanOrEqual(PAGE_MARGIN - 1e-6)
    expect(legendBox.y).toBeCloseTo(box.y + box.height + 10, 6)
    expect(legendBox.x).toBe(PAGE_MARGIN)
    expect(legendBox.y + legendBox.height).toBeLessThanOrEqual(ph - PAGE_MARGIN + 1e-6)
  })

  it('сжатый вид: в узлах код, название и владелец, без входов и выходов', async () => {
    await exportWith(null, null, { fields: new Set<ViewFieldKey>(['io', 'external']) })
    expect(pdf.state.sheets[0]).toContain('Владелец: ')
    expect(pdf.state.sheets[0]).not.toContain('ВХОДЫ')
    expect(pdf.state.sheets[0]).not.toContain('в составе')
    expectStatic(pdf.state.sheets[0])
  })

  const CASES: Array<{ name: string; highlight: Highlight; info: HighlightInfo; line: string }> = [
    {
      name: 'направление',
      highlight: { kind: 'direction', value: 'синт-девелопмент' },
      info: { kind: 'direction', label: 'Синт-Девелопмент' },
      line: 'Подсветка: направление — Синт-Девелопмент',
    },
    {
      name: 'подразделение',
      highlight: { kind: 'unit', value: 'синт-проектный офис' },
      info: { kind: 'unit', label: 'Синт-Проектный офис' },
      line: 'Подсветка: подразделение — Синт-Проектный офис',
    },
    {
      name: 'владелец',
      highlight: { kind: 'owner', owner: { kind: 'text', text: 'синт-главный инженер' } },
      info: { kind: 'owner', label: 'Синт-Главный инженер', scope: 'result' },
      line: 'Подсветка: владелец — Синт-Главный инженер (отвечает за результат)',
    },
    {
      name: 'трассировка',
      highlight: { kind: 'trace', start: '2.8', direction: 'from', depth: 'all' },
      info: { kind: 'trace', code: 'Д.8', direction: 'from', depth: 'all' },
      line: 'Трассировка: Д.8 — от процесса, вся цепочка',
    },
  ]

  it.each(CASES)(
    '$name: подсветка — словами в колонтитуле, остальные узлы и стрелки приглушены',
    async ({ highlight, info, line }) => {
      const { layout, active } = await exportWith(highlight, info)
      expect(pdf.state.texts).toEqual([
        'Процессная модель',
        'Застройщик',
        '06.12.2026',
        line,
        'Лист 1 из 1',
      ])
      const [chart] = pdf.state.sheets
      expectStatic(chart)
      const nodes = active?.nodes.size ?? 0
      expect(nodes).toBeGreaterThan(0)
      expect(nodes).toBeLessThan(layout.nodes.length)
      // приглушение — светлыми цветами темы, а не прозрачностью
      const dim = new DOMParser().parseFromString(chart, 'image/svg+xml')
      expect(dim.querySelectorAll('g[data-process][data-dim]')).toHaveLength(
        layout.nodes.length - nodes,
      )
      expect(dim.querySelectorAll('g[data-edge][data-dim]')).toHaveLength(
        layout.edges.length - (active?.edges.size ?? 0),
      )
      expect(chart).toContain('token-grey-300')
      expect(chart).not.toContain('opacity="0.35"')
      // имя файла от подсветки не зависит
      expect(pdf.state.saved).toEqual(['Процессная_модель-Застройщик-06122026.pdf'])
    },
  )

  it('формат A2: без уровня в колонтитуле, цвета только присутствующих типов в легенде', async () => {
    const { layout } = await exportWith(null, null, { paper: 'a2' })
    expect(pdf.state.papers).toEqual(['a2'])
    for (const text of pdf.state.texts) {
      expect(text).not.toContain('Декомпозиция')
      expect(text).not.toContain('Верхний уровень')
    }
    const [chart, legend] = pdf.state.sheets
    expect(count(chart, 'data-process=')).toBe(layout.nodes.length)
    expect(legend).not.toContain('Подпроцессы раскрытого процесса')
    expect(legend).toContain('Передача результата получателю')
    const [pw, ph] = PAPER_PT.a2
    const [box, legendBox] = pdf.state.boxes
    expect(box.x + box.width).toBeLessThanOrEqual(pw - PAGE_MARGIN + 1e-6)
    expect(legendBox.y + legendBox.height).toBeLessThanOrEqual(ph - PAGE_MARGIN + 1e-6)
  })

  it('обзорный лист: узлы и стрелки те же, что в раскладке схемы', async () => {
    const { graph } = model(ALL_FIELDS)
    const { layout } = await exportWith(null, null)
    const same = buildModelLayout(graph, { fields: ALL_FIELDS })
    const [chart] = pdf.state.sheets
    const ids = (attr: string) =>
      [...chart.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))]
        .map((m) => m[1].replace(/&gt;/g, '>'))
        .sort()
    expect(ids('data-process')).toEqual(same.nodes.map((n) => n.number).sort())
    expect(ids('data-edge')).toEqual(same.edges.map((e) => e.id).sort())
    expect(layout.nodes).toHaveLength(same.nodes.length)
  })

  it('длинная подпись колонтитула — одной строкой с многоточием', async () => {
    const label = Array.from({ length: 60 }, (_, i) => `Синт-слово-${i}`).join(' ')
    await exportWith({ kind: 'direction', value: 'синт-девелопмент' }, { kind: 'direction', label })
    const line = pdf.state.texts[3]
    expect(line.startsWith('Подсветка: направление — Синт-слово-0')).toBe(true)
    expect(line.endsWith('…')).toBe(true)
    expect(line.length).toBeLessThan(label.length)
  })
})

describe('PDF процессной модели · контрольные точки', () => {
  it('маркеры — путями в цветах темы, подсветка по точке, легенда с видами точек', async () => {
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), {
      points: { dictionary: pointsFixture(), links: processPointsFixture() },
    })
    const layout = buildModelLayout(graph, { fields: new Set<ViewFieldKey>(['points']) })
    const active = highlightOf(graph, {
      kind: 'point',
      id: 1,
      numbers: pointProcessNumbers(processPointsFixture(), 1),
    })
    await exportModelPdf({
      graph,
      layout,
      active,
      highlight: { kind: 'point', label: 'Синт-Решение инвестиционного комитета' },
      contour: 'Застройщик',
      paper: 'a3',
      logoSrc: null,
      creator: 'Синт-Сервис',
      date: DATE,
    })
    expect(pdf.state.texts[3]).toBe(
      'Подсветка: контрольная точка — Синт-Решение инвестиционного комитета',
    )
    expect(pdf.state.saved).toEqual(['Процессная_модель-Застройщик-06122026.pdf'])
    const [chart, legend] = pdf.state.sheets
    expectStatic(chart)
    expectStatic(legend)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    // каждый узел — свои маркеры (подпроцессы стоят отдельными узлами), без чисел
    const decision = doc.querySelector('g[data-process="2.3"] [data-points="decision"]') as Element
    expect(decision.getAttribute('data-count')).toBe('1')
    expect(decision.querySelector('text')).toBeNull()
    expect(decision.querySelector('path')?.getAttribute('fill')).toBe('token-sand-400')
    const milestone = doc.querySelector('g[data-process="2.3.1"] [data-points="milestone"]')
    expect(milestone).not.toBeNull()
    const own = doc.querySelector('g[data-process="2.8"] [data-points="control"]') as Element
    expect(own.querySelector('text')).toBeNull()
    expect([...doc.querySelectorAll('g[data-process]:not([data-dim])')].length).toBe(3)
    // названия точек в схему не попадают — только маркеры
    expect(chart).not.toContain('Синт-Решение')
    for (const label of ['Веха', 'Контроль', 'Решение']) expect(legend).toContain(label)
    expect(count(legend, 'data-marker=')).toBe(3)
  })
})

describe('PDF процессной модели · неиспользуемые выходы', () => {
  it('маркер «⚠ N» — как на экране: путями и числом, без названий; легенда и подсветка словами', async () => {
    const outputs = [output(901, '2.8', 'Синт-акт стройки'), output(902, '2.8', 'Синт-акт сдачи')]
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), { outputs })
    const layout = buildModelLayout(graph)
    const active = highlightOf(graph, {
      kind: 'unused',
      numbers: unusedNumbers(outputItems(outputs, analysisFlowsFixture())),
    })
    await exportModelPdf({
      graph,
      layout,
      active,
      highlight: { kind: 'unused' },
      contour: 'Застройщик',
      paper: 'a3',
      logoSrc: null,
      creator: 'Синт-Сервис',
      date: DATE,
    })
    expect(pdf.state.texts[3]).toBe('Подсветка: неиспользуемые выходы')
    const [chart, legend] = pdf.state.sheets
    expectStatic(chart)
    expectStatic(legend)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    const marker = doc.querySelector('g[data-process="2.8"] [data-unused]') as Element
    expect(marker.textContent).toBe('2')
    expect(marker.querySelector('path')?.getAttribute('stroke')).toBe('token-error-600')
    expect(doc.querySelectorAll('[data-unused]')).toHaveLength(1)
    expect(
      [...doc.querySelectorAll('g[data-process]:not([data-dim])')].map((g) =>
        g.getAttribute('data-process'),
      ),
    ).toEqual(['2.8'])
    expect(chart).not.toContain('Синт-акт')
    expect(legend).toContain('Неиспользуемые выходы процесса (число)')
    expect(count(legend, 'data-marker="unused"')).toBe(1)
  })
})

describe('PDF процессной модели · символы, недопустимые в XML', () => {
  it('управляющий символ в названии связи: разметка разбирается, символ в PDF не попадает', async () => {
    const { parseSvg } = await vi.importActual<
      typeof import('../src/features/orgchart/pdf/pdfKit')
    >('../src/features/orgchart/pdf/pdfKit')
    const flows = analysisFlowsFixture().map((f) =>
      f.id === 44 ? { ...f, name: 'Синт-вы\u0001ход 44\u000b\uffff' } : f,
    )
    const graph = buildModelGraph(analysisTreeFixture(), flows)
    const layout = buildModelLayout(graph, { fields: ALL_FIELDS })
    await exportModelPdf({
      graph,
      layout,
      active: null,
      highlight: null,
      contour: 'Застройщик',
      paper: 'a3',
      logoSrc: null,
      creator: 'Синт-Сервис',
      date: DATE,
    })
    // название связи дошло до разметки схемы как есть — убирает символы общий разбор
    const markup = pdf.state.sheets[0]
    expect(markup).toContain('Синт-вы\u0001ход 44')
    const broken = new DOMParser().parseFromString(markup, 'image/svg+xml')
    expect(broken.querySelector('parsererror')).not.toBeNull()

    const svg = parseSvg(markup)
    expect(svg.localName).toBe('svg')
    expect(svg.querySelector('parsererror')).toBeNull()
    expect(svg.textContent).toContain('Синт-выход 44')
    // eslint-disable-next-line no-control-regex
    expect(svg.textContent).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/)
    expect(svg.querySelectorAll('g[data-process]')).toHaveLength(layout.nodes.length)
    // разметка без таких символов разбирается так же, как раньше
    const valid = pdf.state.sheets[1]
    expect(new XMLSerializer().serializeToString(parseSvg(valid))).toBe(
      new XMLSerializer().serializeToString(
        new DOMParser().parseFromString(valid, 'image/svg+xml').documentElement,
      ),
    )
  })
})

describe('PDF процессной модели · кнопка страницы', () => {
  const enc = encodeURIComponent
  const PATH = '/developer/process-model'

  function api(role: TestRole = 'admin') {
    return mockApi({
      'GET /auth/me': () => json(testUser(role)),
      'GET /processes/tree': () => json(analysisTreeFixture()),
      'GET /process-model': () =>
        json({
          flows: analysisFlowsFixture(),
          control_points: pointsFixture(),
          process_points: processPointsFixture(),
        }),
      'GET /me/ui-preferences?prefix=table:': () =>
        json([
          {
            key: 'table:process-model.view',
            value: { hidden: ['owner'], widths: {} },
            updated_at: '2026-12-06',
          },
        ]),
      ...Object.fromEntries(
        Object.keys(POSITION_PROCESSES).map((key) => [
          `GET /positions/${enc(key)}`,
          () => json(positionFixture(key)),
        ]),
      ),
    })
  }

  async function open(path: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[path]}>
            <App />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Процесс 2.1 «Поиск земельных участков»' })
  }

  /** Окно «Выгрузить PDF» (спринт 40): формат и состав; по умолчанию — A3 и всё. */
  const download = async (paper?: PaperFormat) => {
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    const dialog = await screen.findByRole('dialog', { name: 'Выгрузить PDF' })
    if (paper)
      await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Формат' }), paper)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выгрузить' }))
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    await screen.findByRole('button', { name: 'Выгрузить PDF' })
  }
  const today = () => {
    const now = new Date()
    const two = (n: number) => String(n).padStart(2, '0')
    return `${two(now.getDate())}${two(now.getMonth() + 1)}${now.getFullYear()}`
  }

  it('гость: текущее состояние схемы — трассировка и переключатели; выбор узла в PDF не попадает', async () => {
    api('viewer')
    await open(`${PATH}?sel=2.8&trace=from&depth=1`)
    await waitFor(() =>
      expect(document.querySelectorAll('g[data-process][data-dim]').length).toBeGreaterThan(0),
    )
    const dimmed = document.querySelectorAll('g[data-process][data-dim]').length
    expect(document.querySelector('g[data-process][data-selected]')).not.toBeNull()
    await download()

    expect(pdf.state.saved[0]).toBe(`Процессная_модель-Застройщик-${today()}.pdf`)
    expect(pdf.state.saved[0]).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)
    expect(pdf.state.papers).toEqual(['a3'])
    expect(pdf.state.texts[1]).toBe('Застройщик')
    expect(pdf.state.texts[3]).toBe('Трассировка: Д.8 — от процесса, соседи')
    const [chart] = pdf.state.sheets
    expectStatic(chart)
    expect(count(chart, 'data-dim=""') > 0).toBe(true)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    expect(doc.querySelectorAll('g[data-process][data-dim]')).toHaveLength(dimmed)
    // «Владелец» включён в настройке — строка есть и на листе
    expect(chart).toContain('Владелец: ')
  })

  it('владелец-должность и формат A2: подпись — название должности и охват', async () => {
    api()
    await open(PATH)
    await screen.findByRole('button', { name: 'Процесс 2.3.1 «Проектирование: этап 1»' })
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Подсветка' }), 'owner')
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Владелец' }),
      screen.getByRole('option', { name: 'Синт-Главный инженер (5)' }),
    )
    await download('a2')
    expect(pdf.state.papers).toEqual(['a2'])
    expect(pdf.state.texts.slice(1, 5)).toEqual([
      'Застройщик',
      expect.stringMatching(/^\d{2}\.\d{2}\.\d{4}$/),
      'Подсветка: владелец — Синт-Главный инженер (отвечает за результат)',
      expect.stringMatching(/^Лист 1 из \d+$/),
    ])
    // владелец — только в колонтитуле, не в имени файла
    expect(pdf.state.saved[0]).not.toContain('Синт-Главный')
    expectStatic(pdf.state.sheets[0])
  })

  it('контрольная точка из адреса: маркеры и подсветка — как на экране, точка названа в колонтитуле', async () => {
    api()
    await open(`${PATH}?cp=1`)
    await waitFor(() =>
      expect(document.querySelectorAll('g[data-process][data-dim]').length).toBeGreaterThan(0),
    )
    const lit = [...document.querySelectorAll('g[data-process]:not([data-dim])')].map((el) =>
      el.getAttribute('data-process'),
    )
    expect(lit.sort()).toEqual(['2.3', '2.3.1.1', '2.8'])
    await download()
    expect(pdf.state.texts[3]).toBe(
      'Подсветка: контрольная точка — Синт-Решение инвестиционного комитета',
    )
    // название точки — только в колонтитуле, не в имени файла
    expect(pdf.state.saved[0]).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)
    const [chart, legend] = pdf.state.sheets
    expectStatic(chart)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    expect(doc.querySelectorAll('g[data-process]:not([data-dim])')).toHaveLength(3)
    expect(doc.querySelector('g[data-process="2.3"] [data-points="decision"]')).not.toBeNull()
    expect(legend).toContain('Решение')
  })

  it('«Направление» из списка: подпись — как в списке; после «Сбросить» строки подсветки нет', async () => {
    api()
    await open(PATH)
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Подсветка' }), 'direction')
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Направление' }),
      screen.getByRole('option', { name: 'Синт-Девелопмент (3)' }),
    )
    // выбранная стрелка в PDF не выделяется
    fireEvent.click(document.querySelector('[data-edge-hit="2.3>2.4"]') as Element)
    await screen.findByRole('complementary', { name: 'Связи Д.3 → Д.4' })
    await download()
    expect(pdf.state.texts[3]).toBe('Подсветка: направление — Синт-Девелопмент')
    expectStatic(pdf.state.sheets[0])

    pdf.reset()
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    await download()
    expect(pdf.state.texts.slice(0, 4)).toEqual([
      'Процессная модель',
      'Застройщик',
      expect.stringMatching(/^\d{2}\.\d{2}\.\d{4}$/),
      expect.stringMatching(/^Лист 1 из \d+$/),
    ])
    expect(pdf.state.sheets[0]).not.toContain('data-dim')
  })
})

describe('PDF процессной модели · сценарий (спринт 39)', () => {
  const PATH = '/developer/process-model'

  function api() {
    return mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /processes/tree': () => json(analysisTreeFixture()),
      'GET /process-model': () =>
        json({
          flows: analysisFlowsFixture(),
          control_points: [],
          process_points: [],
          conditions: conditionsFixture(),
          process_conditions: [
            processConditionsRow('2.3.2', [22]),
            processConditionsRow('2.8', [12]),
          ],
          scenarios: scenariosFixture(),
        }),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
    })
  }

  async function open(path: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[path]}>
            <App />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: /^Процесс 2\.1 «Поиск земельных участков»/ })
  }

  /** Окно «Выгрузить PDF» (спринт 40): формат и состав; по умолчанию — A3 и всё. */
  const download = async (paper?: PaperFormat) => {
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    const dialog = await screen.findByRole('dialog', { name: 'Выгрузить PDF' })
    if (paper)
      await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Формат' }), paper)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выгрузить' }))
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    await screen.findByRole('button', { name: 'Выгрузить PDF' })
  }

  it('сохранённый сценарий: неактивные — пунктиром, счётчики, сценарий в колонтитуле; имя файла — контур и дата', async () => {
    api()
    // сценарий 1 — генподряд собственный: 2.8 неактивен; паркинг не выбран
    await open(`${PATH}?sc=1`)
    await waitFor(() =>
      expect(document.querySelector('g[data-process="2.8"][data-inactive]')).not.toBeNull(),
    )
    await download()
    expect(pdf.state.texts[3]).toBe('Сценарий: Синт-Сценарий собственный')
    expect(pdf.state.saved[0]).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)
    const [chart, legend] = pdf.state.sheets
    expectStatic(chart)
    expectStatic(legend)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    expect(doc.querySelector('g[data-process="2.8"]')?.hasAttribute('data-inactive')).toBe(true)
    expect(chart).toContain('stroke-dasharray')
    expect(legend).toContain('Неактивно при выбранных условиях')
    expect(legend).toContain('Условие не выбрано — показаны все ветви')
  })

  it('свой выбор и «Скрыть неактивные»: пары «Условие: значение»; неактивных узлов на листе нет', async () => {
    api()
    await open(`${PATH}?cond=21&hide=1`)
    await waitFor(() =>
      expect(document.querySelector('g[data-process="2.3"] [data-subprocesses]')).not.toBeNull(),
    )
    await download()
    expect(pdf.state.texts[3]).toBe('Выбор условий: Синт-Паркинг: Синт-есть · неактивные скрыты')
    const [chart] = pdf.state.sheets
    expectStatic(chart)
    const doc = new DOMParser().parseFromString(chart, 'image/svg+xml')
    expect(doc.querySelector('[data-inactive]')).toBeNull()
    // у 2.3 неактивен подпроцесс 2.3.2 — счётчик подпроцессов; стрелка 2.3 → 2.4 — без его связи
    expect(doc.querySelector('g[data-process="2.3"] [data-subprocesses]')?.textContent).toBe(
      'активных подпроцессов 1 из 2',
    )
    expect(doc.querySelector('g[data-process="2.3.2"]')).toBeNull()
    expect(chart).not.toContain('2.3.2>')
  })
})
