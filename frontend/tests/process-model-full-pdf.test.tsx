import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BASE_SCALE,
  PAGE_MARGIN,
  PAPER_PT,
  type PaperFormat,
} from '../src/features/orgchart/pdf/pages'
import { textWidth } from '../src/features/orgchart/text'
import { resolvedTheme } from '../src/features/orgchart/theme'
import { legendBands, legendSamples } from '../src/features/process-model/captions'
import { conditionLookup } from '../src/features/process-model/conditions'
import { buildModelGraph } from '../src/features/process-model/graph'
import { highlightOf } from '../src/features/process-model/highlight'
import { buildModelLayout, type ModelLayout } from '../src/features/process-model/layout'
import {
  flowsAppendix,
  pointsAppendix,
  type AppendixInput,
} from '../src/features/process-model/pdf/appendix'
import { exportModelPdf } from '../src/features/process-model/pdf/exportModelPdf'
import { measureText } from '../src/features/process-model/pdf/measure'
import {
  planSections,
  SECTION_SCALE,
  sectionsReason,
  spreadStubs,
  STUB,
  stubLeader,
  type SectionsReason,
  type SectionStub,
} from '../src/features/process-model/pdf/pages'
import { planModelSheet } from '../src/features/process-model/pdf/sheet'
import { StubsSvg } from '../src/features/process-model/pdf/StubsSvg'
import { planTablePages } from '../src/features/process-model/pdf/tables'
import { PdfDialog } from '../src/features/process-model/PdfDialog'
import { scenarioActivity } from '../src/features/process-model/scenario'
import { displayCode, flatten } from '../src/features/processes/model'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  modelNode,
  pointsFixture,
  processPointsFixture,
  syntheticModel,
} from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'
import { conditionsFixture, processConditionsRow } from './fixtures/scenario'

/**
 * Полный PDF процессной модели (спринт 40, ADR-30): листы по участкам (раскладка режется по
 * колонкам, стрелки между участками — заглушками с кодом), приложения — SVG-таблицы с переносом
 * строк по листам, колонтитул «Лист N из M». jsPDF и svg2pdf подменены, как в тестах спринта 37:
 * записываются разметка SVG, место на листе и тексты колонтитула. Данные синтетические.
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
    pages: 0,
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
      if (prop === 'addPage')
        return () => {
          state.pages += 1
          return receiver
        }
      return () => receiver
    },
  })
  const reset = () => {
    for (const list of [state.sheets, state.boxes, state.texts, state.saved]) list.length = 0
    state.pages = 1
  }
  return { state, doc, SIZES, reset }
})

vi.mock('../src/features/orgchart/pdf/pdfKit', () => ({
  PDF_FONT: 'Open Sans',
  SVG_NS: 'http://www.w3.org/2000/svg',
  createPdf: async (paper: string) => {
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
vi.mock('jspdf', () => ({ jsPDF: class {} }))
vi.mock('svg2pdf.js', () => ({ svg2pdf: async () => undefined }))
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
  vi.restoreAllMocks()
})

const DATE = new Date(2026, 11, 7)

/** В разметке листа нет элементов управления экрана и того, чего не понимает svg2pdf. */
function expectStatic(svg: string) {
  for (const part of [
    '<button',
    'foreignObject',
    '<marker',
    'var(',
    'tabindex',
    'role="button"',
    'data-edge-hit',
    'cursor',
    'transparent',
  ])
    expect(svg, part).not.toContain(part)
}

// ---------- таблицы ----------

describe('planTablePages', () => {
  const OPTS = { height: 200, size: 12, lh: 16, padX: 8, padY: 6 }
  const COLS = [
    { title: 'Источник', width: 120 },
    { title: 'Выход', width: 120 },
  ]
  /** Высота строки из `lines` строк текста. */
  const rowH = (lines: number) => OPTS.padY * 2 + OPTS.lh * lines

  it('высота строки — по самой высокой ячейке; шапка — по своему переносу', () => {
    const long = Array.from({ length: 12 }, (_, i) => `Синт-слово${i}`).join(' ')
    const plan = planTablePages(COLS, [['Коротко', long]], { ...OPTS, height: 400 })
    expect(plan.header).toEqual([['Источник'], ['Выход']])
    expect(plan.headerH).toBe(rowH(1))
    const [row] = plan.pages[0].rows
    expect(row.cells[0]).toEqual(['Коротко'])
    expect(row.cells[1].length).toBeGreaterThan(1)
    // перенос без потерь: склеенные строки — исходный текст
    expect(row.cells[1].join(' ')).toBe(long)
    expect(row.h).toBe(rowH(row.cells[1].length))
    expect(row.y).toBe(plan.headerH)
    // явный перенос строки в примечании сохраняется
    const multi = planTablePages(COLS, [['a\nб\nв', '']], OPTS).pages[0].rows[0]
    expect(multi.cells[0]).toEqual(['a', 'б', 'в'])
  })

  it('строки целиком переходят на следующий лист, шапка — на каждом листе', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`Синт-строка ${i + 1}`, 'Синт-выход'])
    const plan = planTablePages(COLS, rows, OPTS)
    const body = OPTS.height - plan.headerH
    const perPage = Math.floor(body / rowH(1))
    expect(plan.pages).toHaveLength(Math.ceil(30 / perPage))
    // все строки по порядку, ни одна не потеряна и не повторена
    expect(plan.pages.flatMap((p) => p.rows.map((r) => r.index))).toEqual(
      Array.from({ length: 30 }, (_, i) => i),
    )
    for (const page of plan.pages) {
      // строки — сразу под шапкой листа, вплотную, в пределах таблицы
      expect(page.rows[0].y).toBe(plan.headerH)
      page.rows.forEach((r, i) => {
        if (i > 0) expect(r.y).toBe(page.rows[i - 1].y + page.rows[i - 1].h)
        expect(r.y + r.h).toBeLessThanOrEqual(OPTS.height)
        expect(r.part).toBeUndefined()
      })
    }
  })

  it('высокая строка не делится: уходит на следующий лист целиком', () => {
    // шесть строк текста: на лист помещается, после трёх строк — уже нет
    const tall = Array.from({ length: 6 }, (_, i) => `Синт-слово-${i}`).join(' ')
    const rows = [
      ['a', ''],
      ['b', ''],
      ['c', ''],
      ['d', tall],
    ]
    const plan = planTablePages(COLS, rows, OPTS)
    const last = plan.pages[plan.pages.length - 1].rows
    expect(last.map((r) => r.index)).toEqual([3])
    expect(last[0].part).toBeUndefined()
    expect(last[0].y + last[0].h).toBeLessThanOrEqual(OPTS.height)
  })

  it('строка выше листа — с нового листа частями по строкам текста, без потерь', () => {
    const huge = Array.from({ length: 120 }, (_, i) => `Синт-${i}`).join(' ')
    const plan = planTablePages(
      COLS,
      [
        ['до', ''],
        ['Синт-источник', huge],
        ['после', ''],
      ],
      OPTS,
    )
    const parts = plan.pages.flatMap((p) => p.rows).filter((r) => r.index === 1)
    expect(parts.length).toBeGreaterThan(1)
    parts.forEach((r, i) => {
      expect(r.part).toEqual({ n: i + 1, of: parts.length })
      expect(r.y).toBe(plan.headerH)
      expect(r.y + r.h).toBeLessThanOrEqual(OPTS.height)
    })
    // каждая часть — на своём листе, первая — не на листе со строкой «до»
    const pageOf = (row: (typeof parts)[number]) =>
      plan.pages.findIndex((p) => p.rows.includes(row))
    expect(new Set(parts.map(pageOf)).size).toBe(parts.length)
    expect(plan.pages[pageOf(parts[0])].rows).toHaveLength(1)
    expect(parts.flatMap((r) => r.cells[1]).join(' ')).toBe(huge)
    expect(parts[0].cells[0]).toEqual(['Синт-источник'])
  })

  it('без строк — один лист с шапкой', () => {
    const plan = planTablePages(COLS, [], OPTS)
    expect(plan.pages).toEqual([{ rows: [] }])
  })

  it('прописные и широкие буквы не выходят за ячейку: ширина — по глифам шрифта', () => {
    const caps = 'ШИРОКИЙ ЖУРНАЛ ВЗАИМОДЕЙСТВИЯ МЕЖДУ ПОДРАЗДЕЛЕНИЯМИ ЩЮМШ ЖЖЖЖЖЖЖЖЖЖЖЖЖ WWWW'
    const cols = [{ title: 'ЗАГОЛОВОК ШИРОКОЙ КОЛОНКИ', width: 90 }]
    const plan = planTablePages(cols, [[caps]], { ...OPTS, height: 800 })
    const inner = cols[0].width - OPTS.padX * 2
    const lines = plan.pages.flatMap((p) => p.rows.flatMap((r) => r.cells[0]))
    expect(lines.length).toBeGreaterThan(3)
    for (const line of lines) expect(measureText(line, OPTS.size)).toBeLessThanOrEqual(inner)
    for (const line of plan.header[0])
      expect(measureText(line, OPTS.size, true)).toBeLessThanOrEqual(inner)
    // перенос без потерь (длинное слово режется по знакам)
    expect(lines.join('').replace(/\s/g, '')).toBe(caps.replace(/\s/g, ''))
    // прежняя оценка (0,55 кегля на знак) занижает прописные — строка шире ячейки
    expect(textWidth('ЖЖЖЖЖЖЖЖЖ', OPTS.size)).toBeLessThan(measureText('ЖЖЖЖЖЖЖЖЖ', OPTS.size))
  })
})

// ---------- участки ----------

function sheetFor(
  layout: ModelLayout,
  graph: ReturnType<typeof buildModelGraph>,
  paper: PaperFormat,
) {
  return planModelSheet(layout, legendBands(graph), paper, 0, legendSamples(layout))
}

/** Широкая модель: 300 процессов, 1000 связей, 40 узлов уровня 2. */
function wide() {
  const model = syntheticModel(300, 1000)
  const graph = buildModelGraph(model.tree, model.flows)
  const layout = buildModelLayout(graph)
  return { model, graph, layout }
}

type Pt = { x: number; y: number }
/** Отрезки касаются или пересекаются (включая наложение на одной прямой). */
function segmentsMeet(p1: Pt, p2: Pt, q1: Pt, q2: Pt): boolean {
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const on = (o: Pt, a: Pt, b: Pt) =>
    Math.min(o.x, a.x) <= b.x &&
    b.x <= Math.max(o.x, a.x) &&
    Math.min(o.y, a.y) <= b.y &&
    b.y <= Math.max(o.y, a.y)
  const d1 = cross(q1, q2, p1)
  const d2 = cross(q1, q2, p2)
  const d3 = cross(p1, p2, q1)
  const d4 = cross(p1, p2, q2)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
    return true
  return (
    (d1 === 0 && on(q1, q2, p1)) ||
    (d2 === 0 && on(q1, q2, p2)) ||
    (d3 === 0 && on(p1, p2, q1)) ||
    (d4 === 0 && on(p1, p2, q2))
  )
}

describe('planSections', () => {
  it.each(['a3', 'a2'] as const)(
    '%s: колонки участков подряд и целиком; каждый узел — на одном листе',
    (paper) => {
      const { graph, layout } = wide()
      const sheet = sheetFor(layout, graph, paper)
      expect(sheet.scale).toBeLessThan(SECTION_SCALE)
      const sections = planSections(layout, sheet.area, sheet.scale)
      expect(sections.length).toBeGreaterThan(1)
      const cols = Math.max(...layout.nodes.map((n) => n.col)) + 1
      // диапазоны колонок без пропусков и пересечений
      let next = 0
      for (const s of sections) {
        expect(s.cols[0]).toBe(next)
        expect(s.cols[1]).toBeGreaterThanOrEqual(s.cols[0])
        next = s.cols[1] + 1
        // масштаб — читаемый (не мельче обзора), лист — в пределах области
        expect(s.scale).toBeGreaterThan(sheet.scale)
        expect(s.scale).toBeLessThanOrEqual(SECTION_SCALE)
        expect(s.layout.width * BASE_SCALE * s.scale).toBeLessThanOrEqual(sheet.area.w + 1e-6)
        expect(s.layout.height * BASE_SCALE * s.scale).toBeLessThanOrEqual(sheet.area.h + 1e-6)
        // участок несёт свои колонки; узлы — только колонок участка, внутри листа
        expect(s.layout.cols).toBe(s.cols[1] - s.cols[0] + 1)
        for (const node of s.layout.nodes) {
          expect(node.col).toBeGreaterThanOrEqual(s.cols[0])
          expect(node.col).toBeLessThanOrEqual(s.cols[1])
          expect(node.x).toBeGreaterThanOrEqual(0)
          expect(node.x + node.w).toBeLessThanOrEqual(s.layout.width)
          // плашка кода сдвинута вместе с узлом: то же смещение, что и без сдвига, и в листе
          const orig = layout.nodes.find((n) => n.number === node.number)!
          expect(node.plate.x - node.x).toBeCloseTo(orig.plate.x - orig.x, 6)
          expect(node.plate.x).toBeGreaterThanOrEqual(0)
          expect(node.plate.x + node.plate.w).toBeLessThanOrEqual(s.layout.width)
        }
      }
      expect(next).toBe(cols)
      const seen = sections.flatMap((s) => s.layout.nodes.map((n) => n.number)).sort()
      expect(seen).toEqual(layout.nodes.map((n) => n.number).sort())
    },
  )

  it('каждая стрелка — целиком на одном листе или двумя заглушками с кодами процессов', () => {
    const { graph, layout } = wide()
    const sheet = sheetFor(layout, graph, 'a3')
    const sections = planSections(layout, sheet.area, sheet.scale)
    const code = new Map(layout.nodes.map((n) => [n.number, displayCode(n.process)]))
    const sheetOf = (number: string) =>
      sections.findIndex((s) => s.layout.nodes.some((n) => n.number === number))
    let cut = 0
    for (const e of layout.edges) {
      const from = sheetOf(e.source)
      const to = sheetOf(e.target)
      const drawn = sections.flatMap((s, i) =>
        s.layout.edges.some((x) => x.id === e.id) ? [i] : [],
      )
      if (from === to) {
        expect(sections[from].whole).toContain(e.id)
        expect(drawn).toEqual([from])
        for (const s of sections)
          expect(s.stubs.some((st) => st.edgeIds.includes(e.id))).toBe(false)
        continue
      }
      cut += 1
      // на листах источника и получателя — и только там
      expect(drawn.sort()).toEqual([from, to].sort())
      const out = sections[from].stubs.filter((st) => st.edgeIds.includes(e.id))
      const inc = sections[to].stubs.filter((st) => st.edgeIds.includes(e.id))
      expect(out).toHaveLength(1)
      expect(inc).toHaveLength(1)
      expect(out[0].dir).toBe('out')
      expect(out[0].codes).toContain(code.get(e.target))
      expect(out[0].lines.join(' ')).toContain(code.get(e.target))
      expect(inc[0].dir).toBe('in')
      expect(inc[0].codes).toContain(code.get(e.source))
      expect(inc[0].lines.join(' ')).toContain(code.get(e.source))
      // символа «→» в шрифте Open Sans нет: стрелка — наконечником-путём (`StubsSvg`)
      for (const st of [...out, ...inc]) expect(st.lines.join('')).not.toContain('→')
      // заглушка — со стороны другого листа; стрелка на листе источника — без наконечника
      expect(out[0].side).toBe(to > from ? 'right' : 'left')
      expect(inc[0].side).toBe(to > from ? 'left' : 'right')
      const atSource = sections[from].layout.edges.find((x) => x.id === e.id)
      const atTarget = sections[to].layout.edges.find((x) => x.id === e.id)
      expect(atSource?.arrow).toBe('')
      expect(atSource?.badge).toBeNull()
      expect(atTarget?.arrow).not.toBe('')
      // ломаная обрывается на краю колонок — в точке заглушки
      const end = atSource?.points[atSource.points.length - 1]
      expect(end).toEqual({ x: out[0].x, y: out[0].y })
      expect(atTarget?.points[0]).toEqual({ x: inc[0].x, y: inc[0].y })
    }
    expect(cut).toBeGreaterThan(0)
    for (const s of sections) {
      // ломаные — в пределах листа; тексты заглушек — в поле листа, не друг на друге
      for (const e of s.layout.edges)
        for (const p of e.points) {
          expect(p.x).toBeGreaterThanOrEqual(0)
          expect(p.x).toBeLessThanOrEqual(s.layout.width)
        }
      for (const side of ['left', 'right'] as const) {
        const list = s.stubs.filter((st) => st.side === side).sort((a, b) => a.textY - b.textY)
        list.forEach((st, i) => {
          const w = Math.max(...st.lines.map((l) => textWidth(l, STUB.size, true)))
          if (side === 'right') expect(st.x + STUB.lead + w).toBeLessThanOrEqual(s.layout.width + 1)
          else expect(st.x - STUB.lead - w).toBeGreaterThanOrEqual(-1)
          if (i > 0) {
            const prev = list[i - 1]
            expect(st.textY - STUB.lh).toBeGreaterThanOrEqual(
              prev.textY + (prev.lines.length - 1) * STUB.lh - 1,
            )
          }
        })
      }
    }
  })

  it('обратная стрелка через границу участков: заглушка у источника справа и у получателя слева', () => {
    // цепочка 2.1 → … → 2.30 и обратная связь 2.30 → 2.1 (ADR-31): источник правее получателя
    const count = 30
    const numbers = Array.from({ length: count }, (_, i) => `2.${i + 1}`)
    const tree = toTree([
      modelNode('2', 'Основные бизнес-процессы'),
      ...numbers.map((n, i) => modelNode(n, `Синт-процесс ${i + 1}`, { map_code: `Д.${i + 1}` })),
    ])
    const flows = [
      ...numbers
        .slice(1)
        .map((n, i) => flow(i + 1, 'Синт-выход', { source_number: numbers[i], target_number: n })),
      flow(count, 'Синт-выход', { source_number: '2.30', target_number: '2.1' }),
    ]
    const graph = buildModelGraph(tree, flows)
    const layout = buildModelLayout(graph)
    const back = layout.edges.find((e) => e.source === '2.30' && e.target === '2.1')
    expect(back?.back).toBe(true)
    const col = new Map(layout.nodes.map((n) => [n.number, n.col]))
    expect(col.get('2.30')).toBeGreaterThan(col.get('2.1') ?? Infinity)
    const sheet = sheetFor(layout, graph, 'a3')
    const sections = planSections(layout, sheet.area, sheet.scale)
    const sheetOf = (number: string) =>
      sections.findIndex((s) => s.layout.nodes.some((n) => n.number === number))
    const from = sheetOf('2.30')
    const to = sheetOf('2.1')
    expect(from).toBeGreaterThan(to)
    // стрелка — на листах источника и получателя, на каждом — одна заглушка
    const drawn = sections.flatMap((s, i) =>
      s.layout.edges.some((x) => x.id === back?.id) ? [i] : [],
    )
    expect(drawn).toEqual([to, from])
    expect(sections.flatMap((s) => s.whole)).not.toContain(back?.id)
    const out = sections[from].stubs.filter((st) => st.edgeIds.includes(back!.id))
    const inc = sections[to].stubs.filter((st) => st.edgeIds.includes(back!.id))
    expect(out).toHaveLength(1)
    expect(inc).toHaveLength(1)
    // уходит влево с листа источника, приходит справа на лист получателя — с кодом другого конца
    expect(out[0]).toMatchObject({ dir: 'out', side: 'left', codes: ['Д.1'] })
    expect(inc[0]).toMatchObject({ dir: 'in', side: 'right', codes: ['Д.30'] })
    for (const s of sections)
      if (s !== sections[from] && s !== sections[to])
        expect(s.stubs.some((st) => st.edgeIds.includes(back!.id))).toBe(false)
  })

  it('обзор не мельче читаемого масштаба — листов по участкам нет', () => {
    const tree = toTree([
      modelNode('2', 'Основные бизнес-процессы'),
      modelNode('2.1', 'Синт-процесс один'),
      modelNode('2.2', 'Синт-процесс два'),
    ])
    const graph = buildModelGraph(tree, [
      flow(1, 'Синт-выход', { source_number: '2.1', target_number: '2.2' }),
    ])
    const layout = buildModelLayout(graph)
    const sheet = sheetFor(layout, graph, 'a3')
    expect(sheet.scale).toBeGreaterThanOrEqual(SECTION_SCALE)
    expect(planSections(layout, sheet.area, sheet.scale)).toEqual([])
    expect(sectionsReason(layout, sheet.area, sheet.scale)).toBe('readable')
  })

  it.each(['right', 'left'] as const)(
    'выноски соседних заглушек (%s) с точками в 5 px — каждая своей линией, без наложений',
    (side) => {
      const stub = (y: number, code: string): SectionStub => ({
        side,
        dir: 'out',
        x: 500,
        y,
        textY: 0,
        codes: [code],
        edgeIds: [code],
        lines: [code],
      })
      const stubs = [stub(100, 'Д.1'), stub(105, 'Д.2'), stub(110, 'Д.3')]
      spreadStubs(stubs, 1000)
      // тексты разведены по высоте — выноски идут к разным строкам
      expect(stubs[1].textY - stubs[0].textY).toBeGreaterThanOrEqual(STUB.lh)
      const [a, b, c] = stubs.map(stubLeader)
      for (const leader of [a, b, c]) {
        expect(leader[0]).toEqual({ x: 500, y: leader[0].y })
        // от края — в поле листа (наружу от колонок)
        for (const p of leader.slice(1)) expect(side === 'right' ? p.x > 500 : p.x < 500).toBe(true)
      }
      for (const [p, q] of [
        [a, b],
        [b, c],
        [a, c],
      ])
        for (let i = 1; i < p.length; i++)
          for (let j = 1; j < q.length; j++)
            expect(segmentsMeet(p[i - 1], p[i], q[j - 1], q[j])).toBe(false)
      // и в SVG листа — те же линии
      const svg = renderToStaticMarkup(
        <svg>
          <StubsSvg stubs={stubs} theme={resolvedTheme()} active={null} scenario={null} />
        </svg>,
      )
      const leaders = [...svg.matchAll(/data-stub-leader="" d="([^"]+)"/g)].map((m) => m[1])
      expect(leaders).toEqual(
        [a, b, c].map((l) => l.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ')),
      )
    },
  )

  it('причина без участков: «tall» — обзор ограничен высотой схемы; с участками — null', () => {
    const { graph, layout } = wide()
    const sheet = sheetFor(layout, graph, 'a3')
    expect(planSections(layout, sheet.area, sheet.scale).length).toBeGreaterThan(1)
    expect(sectionsReason(layout, sheet.area, sheet.scale)).toBeNull()
    // та же схема на листе, где обзор упирается в высоту: участки по колонкам не крупнее обзора
    const area = {
      w: layout.width * BASE_SCALE * SECTION_SCALE,
      h: layout.height * BASE_SCALE * 0.3,
    }
    const overview = area.h / (layout.height * BASE_SCALE)
    expect(overview).toBeLessThan(SECTION_SCALE)
    expect(overview).toBeLessThan(area.w / (layout.width * BASE_SCALE))
    expect(planSections(layout, area, overview)).toEqual([])
    expect(sectionsReason(layout, area, overview)).toBe('tall')
  })
})

// ---------- приложения ----------

function appendixInput(extra: Partial<AppendixInput> = {}): AppendixInput {
  const tree = analysisTreeFixture()
  return {
    processes: new Map(flatten(tree).map((p) => [p.number, p])),
    flows: analysisFlowsFixture(),
    outputs: [],
    points: pointsFixture(),
    links: processPointsFixture(),
    conditions: conditionLookup(conditionsFixture()),
    activity: null,
    hide: false,
    ...extra,
  }
}

describe('приложения: строки таблиц', () => {
  it('«Входы и выходы»: источник, выход, получатель, запускает, условия, примечание', () => {
    const table = flowsAppendix(appendixInput())
    expect(table.columns.map((c) => c.title)).toEqual([
      'Источник',
      'Выход',
      'Получатель',
      'Запускает',
      'Условия',
      'Примечание',
    ])
    expect(table.rows).toHaveLength(analysisFlowsFixture().length)
    const byName = (name: string) => table.rows.find((r) => r.cells[1] === name)?.cells
    expect(byName('Синт-выход 7')).toEqual([
      'Д.8 — Строительство',
      'Синт-выход 7',
      'Д.9 — Технический надзор',
      'Да',
      '—',
      '—',
    ])
    expect(byName('Синт-выход 30')?.[0]).toBe('Синт-Подрядчик (внешняя сторона)')
    expect(byName('Синт-выход 31')?.[0]).toBe('Процесс 4.7 удалён')
    expect(byName('Синт-выход 43')?.[2]).toBe('Синт-Заказчик (внешняя сторона)')
  })

  it('«Входы и выходы»: связь без названия (ADR-31) — «Без названия»', () => {
    const unnamed = flow(900, '', { source_number: '2.8', target_number: '2.9' })
    const table = flowsAppendix(appendixInput({ flows: [unnamed] }))
    expect(table.rows.map((r) => r.cells.slice(0, 3))).toEqual([
      ['Д.8 — Строительство', 'Без названия', 'Д.9 — Технический надзор'],
    ])
  })

  it('«Скрыть неактивные» — без неактивных связей', () => {
    const tree = analysisTreeFixture()
    const processes = flatten(tree)
    const lookup = conditionLookup(conditionsFixture())
    const activity = scenarioActivity(
      {
        processes,
        flows: analysisFlowsFixture(),
        processConditions: [processConditionsRow('2.8', [12])],
        lookup,
      },
      new Map([[1, 11]]),
    )
    expect(activity.inactiveProcesses.has('2.8')).toBe(true)
    const marked = flowsAppendix(appendixInput({ activity }))
    const off = marked.rows.filter((r) => r.muted)
    expect(off.length).toBeGreaterThan(0)
    for (const row of off) expect(row.cells[4]).toContain('неактивна при выбранных условиях')
    const hidden = flowsAppendix(appendixInput({ activity, hide: true }))
    expect(hidden.rows).toHaveLength(marked.rows.length - off.length)
    expect(hidden.rows.some((r) => r.muted)).toBe(false)
  })

  it('«Контрольные точки»: ответственный — должность и ФИО или владелец процесса; удалённый процесс', () => {
    const table = pointsAppendix(appendixInput())
    expect(table.columns.map((c) => c.title)).toEqual([
      'Точка',
      'Вид',
      'Процесс',
      'Ответственный',
      'Примечание',
    ])
    // порядок — справочник, затем номер процесса
    expect(table.rows.map((r) => [r.cells[0], r.cells[2].split(' — ')[0]])).toEqual([
      ['Синт-Решение инвестиционного комитета', 'Д.3'],
      ['Синт-Решение инвестиционного комитета', '2.3.1.1'],
      ['Синт-Решение инвестиционного комитета', 'Д.8'],
      ['Синт-Веха проекта', 'Д.3.1'],
      ['Синт-Веха проекта', 'Процесс 4.7 удалён'],
      ['Синт-Контроль качества', 'Д.8'],
    ])
    expect(table.rows[0].cells).toEqual([
      'Синт-Решение инвестиционного комитета',
      'Решение',
      'Д.3 — Проектирование',
      'синт-директор по строительству — Синт-Сидоров С.С.',
      'Синт-примечание к точке',
    ])
    expect(table.rows[5].cells[3]).toBe(
      'Владелец процесса: Синт-Директор по строительству — Синт-Иванов И.И.',
    )
  })
})

// ---------- выгрузка ----------

async function exportFull(paper: PaperFormat = 'a3', model = syntheticModel(300, 1000)) {
  const graph = buildModelGraph(model.tree, model.flows)
  const layout = buildModelLayout(graph)
  const active = highlightOf(graph, {
    kind: 'trace',
    start: '2.1',
    direction: 'both',
    depth: 'neighbours',
  })
  await exportModelPdf({
    graph,
    layout,
    active,
    highlight: { kind: 'trace', code: 'Д.1', direction: 'both', depth: 'neighbours' },
    contour: 'Застройщик',
    paper,
    logoSrc: null,
    creator: 'Синт-Сервис',
    parts: { sections: true, appendices: true },
    appendix: {
      processes: new Map(flatten(model.tree).map((p) => [p.number, p])),
      flows: model.flows,
      outputs: [],
      points: [],
      links: [],
      conditions: conditionLookup([]),
      activity: null,
      hide: false,
    },
    date: DATE,
  })
  const sheet = planModelSheet(layout, legendBands(graph), paper, 1, legendSamples(layout))
  return { graph, layout, sections: planSections(layout, sheet.area, sheet.scale) }
}

describe('PDF процессной модели · полный состав', () => {
  it('обзор, участки с легендой на первом, приложения; «Лист N из M» на каждом листе', async () => {
    const { sections } = await exportFull()
    const listed = pdf.state.texts.filter((t) => /^Лист \d+ из \d+$/.test(t))
    const total = listed.length
    expect(total).toBe(pdf.state.pages)
    expect(listed).toEqual(Array.from({ length: total }, (_, i) => `Лист ${i + 1} из ${total}`))
    expect(sections.length).toBeGreaterThan(1)
    // подписи листов: участки, затем приложения
    const parts = pdf.state.texts.filter((t) => t === 'Застройщик' || t.startsWith('Застройщик · '))
    expect(parts).toHaveLength(total)
    expect(parts[0]).toBe('Застройщик')
    for (const t of parts) expect(t).not.toContain('Декомпозиция')
    sections.forEach((s, i) =>
      expect(parts[1 + i]).toBe(`Застройщик · Участок ${s.n} из ${sections.length}`),
    )
    expect(
      parts
        .slice(1 + sections.length)
        .every(
          (t) =>
            t.endsWith('Приложение «Входы и выходы»') ||
            t.endsWith('Приложение «Контрольные точки»'),
        ),
    ).toBe(true)
    // подсветка — в колонтитуле каждого листа
    expect(pdf.state.texts.filter((t) => t.startsWith('Трассировка: Д.1'))).toHaveLength(total)

    // SVG: обзор, легенда, участки (у первого — легенда), таблицы
    const svgs = pdf.state.sheets
    const legends = svgs.filter((s) => s.includes('data-legend'))
    expect(legends).toHaveLength(2)
    expect(svgs[1]).toContain('data-legend')
    expect(svgs[3]).toContain('data-legend')
    const sectionSvgs = svgs.filter((s) => s.includes('data-layer="stubs"'))
    expect(sectionSvgs).toHaveLength(sections.length)
    for (const svg of svgs) {
      expectStatic(svg)
      expect(svg).toContain('font-family="Open Sans"')
    }
    // заглушки — текстом с кодами процессов; узлы участка — только его колонок
    sections.forEach((s, i) => {
      const doc = new DOMParser().parseFromString(sectionSvgs[i], 'image/svg+xml')
      expect(doc.querySelectorAll('g[data-process]')).toHaveLength(s.layout.nodes.length)
      expect(doc.querySelectorAll('g[data-stub]')).toHaveLength(s.stubs.length)
      for (const st of doc.querySelectorAll('g[data-stub]')) {
        const text = st.textContent ?? ''
        expect(text).not.toContain('→')
        expect(st.querySelector('path[data-stub-arrow]')?.getAttribute('d')).toMatch(/Z$/)
        for (const code of (st.getAttribute('data-codes') ?? '').split(','))
          expect(text).toContain(code)
      }
      // кириллица — текстом: коды и названия процессов
      expect(sectionSvgs[i]).toContain('Синт-процесс')
    })
    // таблицы: шапка — на каждом листе приложения, все связи по разу
    const tables = svgs.filter((s) => s.includes('data-table="Входы и выходы"'))
    expect(tables.length).toBeGreaterThan(1)
    tables.forEach((svg, i) => {
      expect(svg).toContain('>Источник<')
      expect(svg).toContain('>Получатель<')
      expect(svg).toContain(i === 0 ? '>Входы и выходы<' : '>Входы и выходы (продолжение)<')
    })
    const rows = tables.flatMap((svg) =>
      [
        ...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('g[data-row]'),
      ].map((g) => g.getAttribute('data-row')),
    )
    expect(rows).toHaveLength(1000)
    expect(new Set(rows).size).toBe(1000)
    expect(
      svgs.some(
        (s) => s.includes('data-table="Контрольные точки"') && s.includes('Контрольных точек нет'),
      ),
    ).toBe(true)
    // листы таблиц — в пределах полей листа
    const [pw, ph] = PAPER_PT.a3
    for (const box of pdf.state.boxes) {
      expect(box.x).toBeGreaterThanOrEqual(PAGE_MARGIN - 1e-6)
      expect(box.x + box.width).toBeLessThanOrEqual(pw - PAGE_MARGIN + 1e-6)
      expect(box.y + box.height).toBeLessThanOrEqual(ph - PAGE_MARGIN + 1e-6)
    }
  })

  it('по умолчанию — только обзорный лист; без участков и приложений — «Лист 1 из 1»', async () => {
    const model = syntheticModel(300, 1000)
    const graph = buildModelGraph(model.tree, model.flows)
    const layout = buildModelLayout(graph)
    await exportModelPdf({
      graph,
      layout,
      active: null,
      highlight: null,
      contour: 'Застройщик',
      paper: 'a2',
      logoSrc: null,
      creator: 'Синт-Сервис',
      date: DATE,
    })
    expect(pdf.state.sheets).toHaveLength(2)
    expect(pdf.state.texts).toContain('Лист 1 из 1')
    expect(pdf.state.pages).toBe(1)
  })
})

describe('окно «Выгрузить PDF»: подсказка о листах по участкам', () => {
  const show = (
    reasons: Record<PaperFormat, SectionsReason | null>,
    view: 'compact' | 'expanded' = 'expanded',
  ) => {
    const { unmount } = render(
      <PdfDialog
        view={view}
        paper="a3"
        parts={{ sections: true, appendices: true }}
        sectionsReasonOf={(paper) => reasons[paper]}
        onExport={() => {}}
        onClose={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Выгрузить PDF' })
    const hint = () => dialog.querySelector('[data-sections-hint]')?.textContent ?? ''
    return { dialog, hint, unmount }
  }

  it('схема высокая: участки её не увеличат — на A3 предлагается формат A2', async () => {
    const { dialog, hint } = show({ a3: 'tall', a2: null })
    expect(hint()).toMatch(/^Схема высокая: листы по участкам режут её только по колонкам/)
    expect(hint()).toContain('Чтобы увеличить схему, выберите формат A2.')
    // уровней декомпозиции нет (ADR-31)
    expect(hint()).not.toContain('декомпозиц')
    expect(hint()).not.toContain('читается на обзорном листе')
    // на A2 участки будут — подсказка о них
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Формат' }), 'a2')
    expect(hint()).toMatch(/^Листы по участкам — схема в читаемом масштабе по колонкам/)
  })

  it('высокая и на A2 — уменьшить высоту схемы; читаемая — «читается на обзорном листе»', async () => {
    const tall = show({ a3: 'tall', a2: 'tall' })
    expect(tall.hint()).toContain(
      'Чтобы уменьшить высоту схемы, выберите вид «Сжатый» или выключите «Владелец» / «Входы и выходы» в «Показывать на схеме», либо скройте неактивные процессы сценарием («Скрыть неактивные»).',
    )
    expect(tall.hint()).not.toContain('A2')
    expect(tall.hint()).not.toContain('декомпозиц')
    tall.unmount()
    // сжатый вид: переключателей «Владелец» и «Входы и выходы» нет — остаётся только сценарий
    const compact = show({ a3: 'tall', a2: 'tall' }, 'compact')
    expect(compact.hint()).toContain(
      'Чтобы уменьшить высоту схемы, скройте неактивные процессы сценарием («Скрыть неактивные»).',
    )
    expect(compact.hint()).not.toContain('Владелец')
    expect(compact.hint()).not.toContain('Входы и выходы')
    compact.unmount()
    const readable = show({ a3: 'readable', a2: 'readable' })
    expect(readable.hint()).toBe(
      'Схема читается на обзорном листе — отдельных листов по участкам не будет.',
    )
  })
})
