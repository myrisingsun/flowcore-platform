import { describe, expect, it, vi } from 'vitest'
import type {
  OrgChartBlock,
  OrgChartDepartment,
  OrgChartEmployee,
  OrgChartPosition,
} from '../src/api/orgchart'
import {
  blockItem,
  buildLayout,
  contactLines,
  DEFAULT_ASPECT,
  POSITION,
  positionItems,
  SIZE,
  STAFF,
  type ContactLine,
  type ItemOptions,
  type Layout,
  type LNode,
} from '../src/features/orgchart/layout'
import {
  blockCounts,
  deptId,
  findMatches,
  matchCount,
  positionCounts,
  rootCounts,
  sumCounts,
} from '../src/features/orgchart/model'
import {
  BASE_SCALE,
  contentArea,
  HEADER_H,
  MIN_SCALE,
  PAGE_COLUMNS,
  PAGE_MARGIN,
  pdfFileName,
  planDocument,
  planPages,
  planSummary,
  sheetTotals,
  splitBlocks,
  SUMMARY,
  summaryRows,
} from '../src/features/orgchart/pdf/pages'
import { exportOrgchartPdf } from '../src/features/orgchart/pdf/exportPdf'
import { FS, textWidth, wrap, wrapToken } from '../src/features/orgchart/text'
import { copyBlock, matrixLink, orgchartFixture, syntheticOrgchart } from './fixtures/orgchart'

/**
 * Документ jsPDF подменён записью вызовов: текст и линии по листам, SVG схем — разметкой.
 * Шрифты и логотип не загружаются.
 */
const pdf = vi.hoisted(() => {
  interface Sheet {
    texts: Array<{
      text: string
      x: number
      y: number
      size: number
      bold: boolean
      align?: 'right'
    }>
    lines: number
    svgs: string[]
  }
  const state = { sheets: [] as Sheet[] }
  const newSheet = () => state.sheets.push({ texts: [], lines: 0, svgs: [] })
  const current = () => state.sheets[state.sheets.length - 1]
  // текущий шрифт: ширина строки — как оценка textWidth схемы (text.ts)
  const font = { size: 16, bold: false }
  const width = (text: string, size: number, bold: boolean) =>
    text.length * size * (bold ? 0.6 : 0.55)
  const doc = {
    internal: { pageSize: { getWidth: () => 1190.55, getHeight: () => 841.89 } },
    setFont: (_name: string, style: string) => {
      font.bold = style === 'bold'
      return doc
    },
    setFontSize: (size: number) => {
      font.size = size
      return doc
    },
    setTextColor: () => doc,
    setDrawColor: () => doc,
    setLineWidth: () => doc,
    getTextWidth: (text: string) => width(text, font.size, font.bold),
    text: (text: string, x: number, y: number, options?: { align?: 'right' }) => {
      current().texts.push({ text, x, y, size: font.size, bold: font.bold, align: options?.align })
      return doc
    },
    line: () => {
      current().lines += 1
      return doc
    },
    addPage: () => {
      newSheet()
      return doc
    },
    save: () => undefined,
  }
  return {
    state,
    reset: () => {
      state.sheets = []
      newSheet()
    },
    doc,
    width,
  }
})
vi.mock('../src/features/orgchart/pdf/pdfKit', () => ({
  PDF_FONT: 'Open Sans',
  SVG_NS: 'http://www.w3.org/2000/svg',
  createPdf: async () => ({ doc: pdf.doc, logo: { data: '', w: 100, h: 22 } }),
  drawLogo: () => 100,
  withOffscreenHost: async (run: (host: HTMLElement) => Promise<unknown>) =>
    run(document.createElement('div')),
  parseSvg: (markup: string) => markup,
  placeSvg: async (_doc: unknown, _host: unknown, svg: string) => {
    pdf.state.sheets[pdf.state.sheets.length - 1].svgs.push(svg)
  },
}))

describe('PDF: план страниц', () => {
  it('обзор + страница на департамент; малые департаменты — в масштабе не выше 100 %', () => {
    const { root } = orgchartFixture()
    const pages = planPages({
      root,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    })
    expect(pages).toHaveLength(1 + root.departments.length)
    expect(pages[0].caption).toMatch(/^Обзор/)
    expect(pages.every((p) => p.scale <= 1)).toBe(true)
  })

  it('большой департамент: масштаб не ниже 60 %, затем перенос, итог департамента сохраняется', () => {
    const { root } = syntheticOrgchart()
    const big: OrgChartDepartment = { ...root.departments[0] }
    big.blocks = Array.from({ length: 60 }, (_, i) => copyBlock(big.blocks[0], `Блок ${i}`))
    const pages = planPages({
      root: { ...root, departments: [big] },
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: false,
    })
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) {
      expect(page.scale).toBeGreaterThanOrEqual(MIN_SCALE)
      expect(page.layout.height * 0.75 * page.scale).toBeLessThanOrEqual(contentArea('a3').h + 1)
    }
    const deptNode = (i: number) => pages[i].layout.nodes.find((n) => n.kind === 'dept')
    expect(deptNode(1)?.counts.base).toBe(deptNode(0)?.counts.base)
    const blocks = pages.flatMap((p) => p.layout.nodes.filter((n) => n.kind === 'block'))
    expect(blocks).toHaveLength(60)
  })

  it('A2 вмещает больше, чем A3', () => {
    const { root } = syntheticOrgchart()
    const count = (paper: 'a3' | 'a2') =>
      planPages({ root, mode: 'fact', paper, showNames: false, withOverview: true }).length
    expect(count('a2')).toBeLessThanOrEqual(count('a3'))
  })

  it('имя файла: Оргструктура_<дата>_<режим>.pdf', () => {
    expect(pdfFileName('2026-09-17', 'fact')).toBe('Оргструктура_17.09.2026_Факт.pdf')
    expect(pdfFileName('2026-09-17', 'calc')).toBe('Оргструктура_17.09.2026_Расчёт.pdf')
  })
})

const overlaps = (nodes: LNode[]) =>
  nodes.some((a, i) =>
    nodes
      .slice(i + 1)
      .some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
  )

describe('PDF и раскладка с ФИО сотрудников', () => {
  it('без переключателя ФИО не попадают в раскладку', () => {
    const { root } = syntheticOrgchart({ names: true })
    const pages = planPages({
      root,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    })
    expect(pages.flatMap((p) => p.layout.nodes).every((n) => n.staff.length === 0)).toBe(true)
  })

  it('в PDF списки полные (без «ещё N»), все 368 сотрудников на листах, карточки не пересекаются', () => {
    const { root } = syntheticOrgchart({ names: true })
    const pages = planPages({
      root,
      mode: 'fact',
      paper: 'a3',
      showNames: true,
      withOverview: true,
    })
    const rows = pages.flatMap((p) => p.layout.nodes.flatMap((n) => n.staff))
    expect(rows.some((r) => r.kind === 'more' || r.kind === 'less')).toBe(false)
    // штат = сотрудники + вакансии (строки без ФИО)
    const fios = rows.filter(
      (r) =>
        r.kind === 'employee' && (r.text.startsWith('Синт-Сотрудник') || r.text === 'Вакансия'),
    )
    expect(fios).toHaveLength(368)
    expect(rows.filter((r) => r.kind === 'employee' && r.text === 'Вакансия')).toHaveLength(
      rootCounts(root, 'fact').vacancies,
    )
    for (const page of pages) {
      expect(overlaps(page.layout.nodes)).toBe(false)
      expect(page.layout.height * 0.75 * page.scale).toBeLessThanOrEqual(contentArea('a3').h + 1)
    }
  })

  it('блок с длинным списком не выходит за лист: масштаб уменьшается', () => {
    const { root } = syntheticOrgchart({ names: true })
    const dept = root.departments[0]
    const b = dept.blocks[0]
    const huge = copyBlock(
      {
        ...b,
        positions: [
          {
            ...b.positions[0],
            employees: Array.from({ length: 150 }, (_, i) => ({ fio: `Синт-Сотрудник ${i}` })),
          },
        ],
      },
      'Блок с длинным списком',
    )
    const pages = planPages({
      root: { ...root, departments: [{ ...dept, blocks: [huge, ...dept.blocks] }] },
      mode: 'fact',
      paper: 'a3',
      showNames: true,
      withOverview: false,
    })
    for (const page of pages)
      expect(page.layout.height * 0.75 * page.scale).toBeLessThanOrEqual(contentArea('a3').h + 1)
  })

  it('на экране список свёрнут до трёх ФИО, раскрытие увеличивает высоту без наложений', () => {
    const { root } = orgchartFixture({ names: true })
    const base = {
      mode: 'fact' as const,
      collapsed: new Set<string>(),
      includeRoot: true,
      showNames: true,
    }
    const closed = buildLayout(root, base)
    const more = closed.nodes.flatMap((n) => n.staff).filter((r) => r.kind === 'more')
    // «Менеджер по работе с клиентами» 8 → ещё 5; «Инженер-проектировщик» 9 → ещё 6
    expect(more.map((r) => (r.kind === 'more' ? r.hidden : 0))).toEqual([5, 6])
    // ключ раскрытия — id прямоугольника должности
    expect(more.map((r) => (r.kind === 'more' ? r.key : ''))).toEqual([
      'p:Клиентский сервис#0',
      'p:Проектирование#0',
    ])
    // пять руководителей блоков — в шапках карточек, в прямоугольниках 30 − 5
    const employees = closed.nodes.flatMap((n) => n.staff).filter((r) => r.kind === 'employee')
    expect(employees).toHaveLength(25 - 5 - 6)
    expect(overlaps(closed.nodes)).toBe(false)

    const opened = buildLayout(root, {
      ...base,
      expanded: new Set(more.map((r) => (r.kind === 'more' ? r.key : ''))),
    })
    const rows = opened.nodes.flatMap((n) => n.staff)
    expect(rows.filter((r) => r.kind === 'employee')).toHaveLength(25)
    expect(rows.filter((r) => r.kind === 'less')).toHaveLength(2)
    expect(opened.height).toBeGreaterThan(closed.height)
    expect(overlaps(opened.nodes)).toBe(false)
  })
})

describe('раскладка', () => {
  it('синтетическая структура: сумма по блокам = 368, узлы не пересекаются', () => {
    const { root } = syntheticOrgchart()
    expect(rootCounts(root, 'fact').base).toBe(368)
    expect(rootCounts(root, 'calc').withObject).toBe(376)
    const layout = buildLayout(root, {
      mode: 'fact',
      collapsed: new Set(),
      includeRoot: true,
      showNames: false,
    })
    const { nodes } = layout
    for (const [i, a] of nodes.entries()) {
      for (const b of nodes.slice(i + 1)) {
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(overlap).toBe(false)
      }
    }
    expect(Math.min(...nodes.map((n) => n.x))).toBe(0)
  })
})

describe('блоки рядами (один департамент)', () => {
  const rowsOptions = {
    mode: 'fact' as const,
    collapsed: new Set<string>(),
    includeRoot: false,
    showNames: false,
  }
  const manyBlocks = (n: number): OrgChartDepartment => {
    const dept = syntheticOrgchart().root.departments[0]
    return {
      ...dept,
      blocks: Array.from({ length: n }, (_, i) =>
        copyBlock(dept.blocks[i % dept.blocks.length], `Блок ${i}`),
      ),
    }
  }
  const blocksOf = (nodes: LNode[]) => nodes.filter((n) => n.kind === 'block')

  it('департамент сверху, блоки в ряд под шиной, перенос после N колонок', () => {
    const { root } = syntheticOrgchart()
    const layout = buildLayout(
      { ...root, departments: [manyBlocks(8)] },
      { ...rowsOptions, columns: 3 },
    )
    const dept = layout.nodes.find((n) => n.kind === 'dept') as LNode
    const blocks = blocksOf(layout.nodes)
    expect(blocks).toHaveLength(8)
    expect(dept.y).toBe(0)
    expect(blocks.every((b) => b.y > dept.y + dept.h)).toBe(true)
    // ряды 3 + 3 + 2: в ряду одна высота, колонки совпадают по X
    const ys = [...new Set(blocks.map((b) => b.y))]
    expect(ys).toHaveLength(3)
    expect(blocks.filter((b) => b.y === ys[0])).toHaveLength(3)
    expect(blocks.filter((b) => b.y === ys[2])).toHaveLength(2)
    expect(blocks[3].x).toBe(blocks[0].x)
    expect(blocks[1].x).toBeGreaterThan(blocks[0].x + blocks[0].w)
    // ствол, шина каждого ряда, вертикальная шина рядов и ветка к каждому блоку
    const ids = layout.links.map((l) => l.id)
    expect(ids).toContain(`l:${dept.id}:trunk`)
    expect(ids.filter((id) => id.startsWith(`l:${dept.id}:bus:`))).toHaveLength(3)
    expect(ids).toContain(`l:${dept.id}:spine`)
    expect(ids.filter((id) => id.startsWith('l:b:'))).toHaveLength(8)
    // карточка департамента — по центру ряда, линии не выходят за края схемы
    const first = blocks.slice(0, 3)
    const rowCenter = (first[0].x + first[2].x + first[2].w) / 2
    expect(dept.x + dept.w / 2).toBeCloseTo(rowCenter)
    const xs = layout.links.flatMap((l) => [...l.d.matchAll(/[MH](-?[\d.]+)/g)].map((m) => +m[1]))
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...xs)).toBeLessThanOrEqual(layout.width)
    expect(overlaps(layout.nodes)).toBe(false)
  })

  it('мало блоков — один ряд без вертикальной шины', () => {
    const { root } = syntheticOrgchart()
    const layout = buildLayout({ ...root, departments: [manyBlocks(4)] }, rowsOptions)
    expect(new Set(blocksOf(layout.nodes).map((b) => b.y)).size).toBe(1)
    expect(layout.links.some((l) => l.id.endsWith(':spine'))).toBe(false)
  })

  it('PDF: страницы департаментов рядами по формату листа, 368-синтетика без перекрытий', () => {
    const { root } = syntheticOrgchart({ names: true })
    for (const paper of ['a3', 'a2'] as const) {
      const pages = planPages({ root, mode: 'fact', paper, showNames: true, withOverview: true })
      for (const page of pages.filter((p) => p.caption.startsWith('Департамент'))) {
        const blocks = blocksOf(page.layout.nodes)
        const perRow = new Map<number, number>()
        for (const b of blocks) perRow.set(b.y, (perRow.get(b.y) ?? 0) + 1)
        expect(Math.max(...perRow.values())).toBeLessThanOrEqual(PAGE_COLUMNS[paper])
        // синтетика: 5 блоков департамента помещаются в один ряд
        expect(perRow.size).toBe(1)
        expect(overlaps(page.layout.nodes)).toBe(false)
        expect(page.layout.width * 0.75 * page.scale).toBeLessThanOrEqual(contentArea(paper).w + 1)
        // листы департаментов — с прямоугольниками должностей
        expect(page.layout.nodes.some((n) => n.kind === 'position')).toBe(true)
      }
      // обзор — дерево с развёрнутыми блоками, без прямоугольников и списков сотрудников
      const overview = pages.filter((p) => p.caption.startsWith('Обзор'))
      const blocks = overview.flatMap((p) => blocksOf(p.layout.nodes))
      expect(blocks).toHaveLength(root.departments.reduce((s, d) => s + d.blocks.length, 0))
      expect(blocks.every((b) => b.staff.length === 0)).toBe(true)
      expect(overview.flatMap((p) => p.layout.nodes).some((n) => n.kind === 'position')).toBe(false)
    }
  })

  it('PDF: перенос на следующую страницу — целыми рядами', () => {
    const { root } = syntheticOrgchart()
    const pages = planPages({
      root: { ...root, departments: [manyBlocks(60)] },
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: false,
    })
    expect(pages.length).toBeGreaterThan(1)
    const counts = pages.map((p) => blocksOf(p.layout.nodes).length)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(60)
    for (const n of counts.slice(0, -1)) expect(n % PAGE_COLUMNS.a3).toBe(0)
    expect(pages.map((p) => p.caption)).toContain(
      `Департамент: ${root.departments[0].name} · часть 2 из ${pages.length}`,
    )
    for (const page of pages) {
      expect(page.scale).toBeGreaterThanOrEqual(MIN_SCALE)
      expect(overlaps(page.layout.nodes)).toBe(false)
    }
  })

  it('splitBlocks режет по рядам: высота ряда — по самому высокому столбцу блока', () => {
    const dept = manyBlocks(12)
    const options: ItemOptions = {
      mode: 'fact',
      showNames: false,
      showContacts: false,
      expanded: 'all',
      positionBoxes: true,
    }
    expect(splitBlocks(dept, options, 10_000, 5)).toHaveLength(1)
    // столбец блока: карточка, под ней прямоугольники должностей
    const column = Math.max(...dept.blocks.map((b) => blockItem(dept, b, options).h))
    expect(column).toBeGreaterThan(SIZE.blockH + POSITION.top)
    // на странице помещается один ряд: карточка департамента + отступ + столбец
    const tight = splitBlocks(dept, options, SIZE.deptH + SIZE.levelGap + column, 5)
    expect(tight.map((p) => p.length)).toEqual([5, 5, 2])
    // без прямоугольников (обзор) столбец — одна карточка: два ряда на странице
    const cards = SIZE.deptH + 2 * (SIZE.levelGap + SIZE.blockH)
    expect(
      splitBlocks(dept, { ...options, positionBoxes: false }, cards, 5).map((p) => p.length),
    ).toEqual([10, 2])
  })
})

describe('PDF: перенос высокого блока по должностям', () => {
  const area = contentArea('a3')
  const boxOptions: ItemOptions = {
    mode: 'fact',
    showNames: true,
    showContacts: true,
    expanded: 'all',
    positionBoxes: true,
  }
  const row = (key: string, position: string, employees: OrgChartEmployee[]): OrgChartPosition => ({
    key,
    keys: [key],
    position,
    fact: employees.length,
    vacancies: 0,
    level: null,
    units_s0: employees.length,
    units_s1: employees.length,
    delta_units: 0,
    employees,
  })
  /**
   * Департамент синтетики с ФИО и контактами; второй блок — 40 должностей по 3 сотрудника
   * и должность руководителя, в которой он один (её прямоугольник скрыт).
   */
  const tallDept = (): OrgChartDepartment => {
    const dept = syntheticOrgchart({ names: true, contacts: true }).root.departments[0]
    let n = 500
    const employee = (fio: string): OrgChartEmployee => {
      n += 1
      return {
        fio,
        email: `synt-${n}@example.invalid`,
        phone: `+7 000 000-00-${String(n % 100).padStart(2, '0')}`,
      }
    }
    const head = employee('Синт-Руководитель Высокого Блока')
    const tall: OrgChartBlock = {
      ...dept.blocks[1],
      id: 'Синт-высокий',
      name: 'Синт-высокий блок',
      headcount: 121,
      vacancies: 0,
      units_s0: 121,
      units_s1: 121,
      delta_units: 0,
      head: {
        key: 'Синт-высокий#head',
        keys: ['Синт-высокий#head'],
        position: 'Синт-руководитель блока',
        level: 3,
        vacant: false,
        ...head,
      },
      positions: [
        row('Синт-высокий#head', 'Синт-руководитель блока', [head]),
        ...Array.from({ length: 40 }, (_, i) =>
          row(
            `Синт-высокий#${i}`,
            `Синт-должность ${i + 1}`,
            Array.from({ length: 3 }, (_, e) =>
              employee(`Синт-Сотрудник ${i + 1}-${e + 1} Тестовый`),
            ),
          ),
        ),
      ],
    }
    return { ...dept, blocks: dept.blocks.map((b, i) => (i === 1 ? tall : b)) }
  }
  const plan = (dept: OrgChartDepartment, withOverview: boolean) =>
    planPages({
      root: { ...syntheticOrgchart({ names: true, contacts: true }).root, departments: [dept] },
      mode: 'fact',
      paper: 'a3',
      showNames: true,
      showContacts: true,
      withOverview,
    })
  /** Части блока `id` на листе: сам блок и его продолжения. */
  const partsOf = (layout: Layout, id: string) =>
    layout.nodes.filter(
      (n) => n.kind === 'block' && (n.block?.id === id || n.block?.id.startsWith(`${id}#`)),
    )

  it('блок из 40 должностей с ФИО и контактами — на листах с «(продолжение)», id уникальны', () => {
    const dept = tallDept()
    const tall = dept.blocks[1]
    const visible = positionItems(tall, boxOptions).map((b) => b.p.key)
    expect(visible).toHaveLength(40)
    // buildLayout в тестах проверяет уникальность id узлов и связей
    const pages = plan(dept, false)
    expect(pages.length).toBeGreaterThan(1)

    // блок и его продолжение в одной раскладке не встречаются
    for (const page of pages) expect(partsOf(page.layout, tall.id).length).toBeLessThanOrEqual(1)
    const parts = pages.flatMap((page) => partsOf(page.layout, tall.id))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts[0].block?.id).toBe(tall.id)
    expect(parts[0].block?.name).toBe(tall.name)
    for (const part of parts.slice(1)) {
      expect(part.block?.name).toBe(`${tall.name} (продолжение)`)
      // карточка продолжения — с численностью всего блока
      expect(part.counts).toEqual(parts[0].counts)
    }
    expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length)

    // должности частей — видимые должности блока по порядку, без повторов
    expect(parts.flatMap((p) => p.block?.positions.map((x) => x.key) ?? [])).toEqual(visible)
    const boxes = pages.flatMap((page) =>
      page.layout.nodes.filter(
        (n) => n.kind === 'position' && parts.some((p) => p.id === n.ownerId),
      ),
    )
    expect(boxes.map((n) => n.id)).toEqual(visible.map((key) => `p:${key}`))

    // остальные блоки департамента — по разу
    const others = pages.flatMap((page) =>
      page.layout.nodes.filter((n) => n.kind === 'block' && !parts.includes(n)),
    )
    expect(others.map((n) => n.block?.id)).toEqual(
      dept.blocks.filter((b) => b !== tall).map((b) => b.id),
    )

    for (const page of pages) {
      const hugeBox = page.layout.nodes.some(
        (n) => n.kind === 'position' && n.h * BASE_SCALE * MIN_SCALE > area.h,
      )
      if (!hugeBox) expect(page.scale).toBeGreaterThanOrEqual(MIN_SCALE)
      expect(page.layout.height * BASE_SCALE * page.scale).toBeLessThanOrEqual(area.h + 1)
      expect(page.caption).toMatch(/^Департамент: .+ · часть \d+ из \d+$/)
    }
  })

  it('связь руководителя, в должности которого ещё двое: подпись у прямоугольника, части в листе', () => {
    const dept = tallDept()
    const tall = dept.blocks[1]
    const [lead, ...rest] = tall.positions
    const others = [1, 2].map((i) => ({
      fio: `Синт-Сотрудник 0-${i} Тестовый`,
      email: `synt-${600 + i}@example.invalid`,
      phone: `+7 000 000-00-${60 + i}`,
    }))
    const staffed = row(lead.key, lead.position, [...(lead.employees ?? []), ...others])
    const block = { ...tall, headcount: tall.headcount + 2, positions: [staffed, ...rest] }
    const withLead = { ...dept, blocks: dept.blocks.map((b) => (b === tall ? block : b)) }
    const target = matrixLink([withLead], lead.position, 'Синт-должность 40')
    // длинная подпись цели — по две строки на должность и на подразделение
    const name = 'Синт-должность 40, ведущий специалист'
    const link = { ...target, target: { ...target.target, position: name } }
    const pages = planPages({
      root: { ...syntheticOrgchart({ names: true, contacts: true }).root, departments: [withLead] },
      mode: 'fact',
      paper: 'a3',
      showNames: true,
      showContacts: true,
      withOverview: false,
      matrix: [link],
    })
    const parts = pages.flatMap((page) => partsOf(page.layout, tall.id))
    expect(parts.length).toBeGreaterThan(1)
    // прямоугольник должности руководителя — в первой части: подпись в нём, у карточки — нет
    const box = pages.flatMap((page) => page.layout.nodes).find((n) => n.id === `p:${lead.key}`)!
    expect(box.ownerId).toBe(parts[0].id)
    expect(box.caption).toHaveLength(4)
    expect(box.caption?.join(' ')).toContain(`Функц. → ${name}`)
    expect(parts[0].headCaption).toBeUndefined()
    // в продолжениях прямоугольника нет — подпись в карточке
    for (const part of parts.slice(1)) expect(part.headCaption).toEqual(box.caption)
    // карточка продолжения выше на подпись, а части всё равно помещаются в лист
    for (const page of pages) {
      expect(page.scale).toBeGreaterThanOrEqual(MIN_SCALE)
      expect(page.layout.height * BASE_SCALE * page.scale).toBeLessThanOrEqual(area.h + 1)
    }
  })

  it('прямоугольник выше листа — отдельной частью, лист уменьшается', () => {
    const dept = tallDept()
    const tall = dept.blocks[1]
    const many = Array.from({ length: 150 }, (_, e) => ({
      fio: `Синт-Сотрудник 0-${e + 1} Тестовый`,
    }))
    const huge = row('Синт-высокий#huge', 'Синт-должность с длинным списком', many)
    const block = { ...tall, positions: [tall.positions[1], huge, tall.positions[2]] }
    const parts = splitBlocks(
      { ...dept, blocks: [block] },
      boxOptions,
      area.h / (MIN_SCALE * BASE_SCALE),
      PAGE_COLUMNS.a3,
    )
    expect(parts.map((page) => page.map((b) => b.positions.map((p) => p.key)))).toEqual([
      [[tall.positions[1].key]],
      [[huge.key]],
      [[tall.positions[2].key]],
    ])
    const pages = plan({ ...dept, blocks: [block] }, false)
    expect(pages).toHaveLength(3)
    expect(pages[1].scale).toBeLessThan(MIN_SCALE)
    for (const page of pages)
      expect(page.layout.height * BASE_SCALE * page.scale).toBeLessThanOrEqual(area.h + 1)
  })

  it('обзор — без прямоугольников должностей', () => {
    const pages = plan(tallDept(), true)
    const overview = pages.filter((p) => p.caption.startsWith('Обзор'))
    expect(overview.length).toBeGreaterThan(0)
    expect(overview.flatMap((p) => p.layout.nodes).some((n) => n.kind === 'position')).toBe(false)
  })

  it('длинное название: «(продолжение)» — второй строкой карточки, первая часть без изменений', async () => {
    const name = 'Синт-блок по управлению проектами строительства объектов'
    expect(name.length).toBeGreaterThanOrEqual(45)
    const source = tallDept()
    const dept = {
      ...source,
      blocks: source.blocks.map((b, i) => (i === 1 ? { ...b, name } : b)),
    }
    const parts = plan(dept, false).flatMap((page) => partsOf(page.layout, dept.blocks[1].id))
    expect(parts.length).toBeGreaterThan(2)
    // высота карточки от названия не зависит: две строки названия у каждой части
    for (const part of parts) expect(part.h).toBe(parts[0].h)

    pdf.reset()
    await exportOrgchartPdf({
      root: { ...syntheticOrgchart({ names: true, contacts: true }).root, departments: [dept] },
      mode: 'fact',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: false,
      showNames: true,
      logoSrc: null,
      creator: 'Синт-Сервис',
      showContacts: true,
    })
    const svgs = pdf.state.sheets.map((s) => s.svgs.join(''))
    const inner = SIZE.blockW - 24
    // первая часть — как любой блок: название в две строки
    const original = wrap(name, inner, FS.table, true, 2)
    const first = svgs.filter((svg) => svg.includes(`>${original[1]}</text>`))
    expect(first).toHaveLength(1)
    expect(first[0]).toContain(`>${original[0]}</text>`)
    expect(first[0]).not.toContain('продолжение')
    // продолжения — название в одну строку, пометка второй строкой
    const marked = svgs.filter((svg) => svg.includes('>(продолжение)</text>'))
    expect(marked).toHaveLength(parts.length - 1)
    for (const svg of marked)
      expect(svg).toContain(`>${wrap(name, inner, FS.table, true, 1)[0]}</text>`)
  })
})

describe('должности — прямоугольники под блоком', () => {
  const items = (o: Partial<ItemOptions> = {}): ItemOptions => ({
    mode: 'fact',
    showNames: true,
    showContacts: false,
    expanded: 'all',
    positionBoxes: true,
    ...o,
  })
  const company = {
    mode: 'fact' as const,
    collapsed: new Set<string>(),
    includeRoot: true,
    showNames: true,
  }
  const boxesOf = (layout: Layout) => layout.nodes.filter((n) => n.kind === 'position')
  const titles = (layout: Layout) => boxesOf(layout).map((n) => n.position?.position)

  it('прямоугольники — столбцом под своим блоком: без перекрытий, линии не пересекают карточки', () => {
    const cases = [
      orgchartFixture({ names: true, contacts: true }).root,
      syntheticOrgchart({ names: true, contacts: true }).root,
    ]
    for (const root of cases)
      for (const columns of [2, 6]) {
        const layout = buildLayout(root, { ...company, showContacts: true, columns })
        const boxes = boxesOf(layout)
        expect(boxes.length).toBeGreaterThan(0)
        const byOwner = new Map<string, LNode[]>()
        for (const box of boxes)
          byOwner.set(box.ownerId!, [...(byOwner.get(box.ownerId!) ?? []), box])
        for (const [ownerId, column] of byOwner) {
          // узел блока — карточка; прямоугольники — ниже неё, на общей линии слева
          const owner = layout.nodes.find((n) => n.id === ownerId)!
          expect(owner.kind).toBe('block')
          let y = owner.y + owner.h + POSITION.top
          for (const box of column) {
            expect(box.x).toBe(owner.x + POSITION.indent)
            expect(box.w).toBe(POSITION.w)
            expect(box.y).toBe(y)
            expect(box.y).toBeGreaterThan(owner.y + owner.h)
            y += box.h + POSITION.gap
          }
          // линия столбца от карточки и отросток к каждому прямоугольнику — только M/V/H
          const lines = layout.links.filter(
            (l) => l.id === `${ownerId}>p` || column.some((b) => l.id === `${b.id}<`),
          )
          expect(lines).toHaveLength(column.length + 1)
          for (const l of lines) expect(l.d).toMatch(/^M-?[\d.]+,-?[\d.]+ [VH]-?[\d.]+$/)
        }
        expect(overlaps(layout.nodes)).toBe(false)
        expect(linesCrossCards(layout)).toEqual([])
      }
  })

  it('без ФИО прямоугольники есть, сотрудников в них нет', () => {
    const { root } = orgchartFixture()
    const layout = buildLayout(root, { ...company, showNames: false })
    // должности, где кроме руководителя никого нет, — без прямоугольника
    expect(titles(layout)).toEqual([
      'Менеджер по работе с клиентами',
      'Специалист поддержки',
      'Директор департамента клиентского сервиса',
      'Инженер-проектировщик',
      'Главный инженер проекта',
      'Сметчик',
      'Специалист по закупкам',
    ])
    expect(boxesOf(layout).every((n) => n.staff.length === 0)).toBe(true)
    // опция раскладки выключает прямоугольники (обзор PDF)
    expect(boxesOf(buildLayout(root, { ...company, positionBoxes: false }))).toEqual([])
  })

  it('руководитель не дублируется: прямоугольники + руководитель = численность карточки', () => {
    for (const names of [false, true]) {
      const { root } = orgchartFixture({ names })
      for (const block of root.departments.flatMap((d) => d.blocks)) {
        const boxes = positionItems(block, items({ showNames: names }))
        const sum = sumCounts(boxes.map((b) => b.counts))
        const card = blockCounts(block, 'fact')
        expect(sum.staff + 1).toBe(card.staff)
        expect(sum.vacancies + (block.head?.vacant ? 1 : 0)).toBe(card.vacancies)
        if (!names) continue
        // строки сотрудников + руководитель в шапке = штат; ФИО руководителя — только в шапке
        const rows = boxes.flatMap((b) => b.staff).filter((r) => r.kind === 'employee')
        expect(rows.length + 1).toBe(card.staff)
        if (block.head?.fio) expect(rows.map((r) => r.text)).not.toContain(block.head.fio)
      }
    }
    // должность руководителя — по ключу, а не по ФИО: без совпадения ФИО убирается первая строка
    const { root } = orgchartFixture({ names: true })
    const design = root.departments[1].blocks[0]
    const boxes = positionItems(
      { ...design, head: { ...design.head!, fio: 'Синт-Другой Руководитель' } },
      items(),
    )
    const lead = boxes.find((b) => b.p.position === 'Главный инженер проекта')!
    expect(lead.counts.staff).toBe(2)
    expect(lead.staff.map((r) => (r.kind === 'employee' ? r.text : ''))).toEqual([
      'Синт-Сотрудник Про-2-2',
      'Синт-Сотрудник Про-2-3',
    ])
    expect(lead.id).toBe('p:Проектирование#1')
  })

  it('руководитель не первым в своей должности: убирается его строка, а не первая', () => {
    const { root } = orgchartFixture({ names: true })
    const design = root.departments[1].blocks[0]
    const headFio = design.head!.fio!
    const other = 'Синт-Сотрудник Про-2-2'
    const block = {
      ...design,
      positions: design.positions.map((p) =>
        p.position === 'Главный инженер проекта'
          ? {
              ...p,
              employees: [{ fio: other }, { fio: headFio }, { fio: 'Синт-Сотрудник Про-2-3' }],
            }
          : p,
      ),
    }
    const lead = positionItems(block, items()).find(
      (b) => b.p.position === 'Главный инженер проекта',
    )!
    const rows = lead.staff.map((r) => (r.kind === 'employee' ? r.text : ''))
    expect(rows).toEqual([other, 'Синт-Сотрудник Про-2-3'])
    expect(rows).not.toContain(headFio)
    expect(lead.counts.staff).toBe(2)
  })

  it('численность прямоугольника в режиме расчёта — по должности, у руководителя — без его строки', () => {
    const { root } = orgchartFixture({ overlay: true })
    const [service, lead] = root.departments[0].blocks
    const [manager, , support] = service.positions
    expect(positionCounts(manager, 'calc')).toEqual({
      base: 8,
      withObject: 11,
      delta: 3,
      staff: 8,
      vacancies: 0,
    })
    expect(positionCounts(support, 'calc')).toMatchObject({ base: 1, withObject: 2, delta: 1 })
    expect(positionCounts(manager, 'fact')).toMatchObject({ base: 8, withObject: 8, delta: 0 })
    const design = root.departments[1].blocks[0]
    expect(
      positionItems(design, items({ mode: 'calc', showNames: false })).map((b) => [
        b.p.position,
        b.counts,
      ]),
    ).toEqual([
      ['Инженер-проектировщик', { base: 9, withObject: 10, delta: 1, staff: 9, vacancies: 0 }],
      ['Главный инженер проекта', { base: 2, withObject: 3, delta: 1, staff: 2, vacancies: 0 }],
    ])
    // итог карточки = прямоугольники + руководитель (база и «с объектом» — по одному)
    for (const block of root.departments.flatMap((d) => d.blocks)) {
      const sum = sumCounts(positionItems(block, items({ mode: 'calc' })).map((b) => b.counts))
      const card = blockCounts(block, 'calc')
      expect([sum.base + 1, sum.withObject + 1, sum.delta]).toEqual([
        card.base,
        card.withObject,
        card.delta,
      ])
    }
    expect(positionItems(lead, items({ mode: 'calc' })).map((b) => b.counts.base)).toEqual([1])
    // руководитель один в должности, но в расчёте она растёт — прямоугольник виден
    const grown = {
      ...service,
      positions: service.positions.map((p, i) =>
        i === 1 ? { ...p, units_s1: 2, delta_units: 1 } : p,
      ),
    }
    const head = (mode: 'fact' | 'calc') =>
      positionItems(grown, items({ mode })).find(
        (b) => b.p.position === 'Руководитель клиентского сервиса',
      )
    expect(head('calc')?.counts).toEqual({
      base: 0,
      withObject: 1,
      delta: 1,
      staff: 0,
      vacancies: 0,
    })
    expect(head('fact')).toBeUndefined()

    // расчёт сократил должность руководителя: база и «с объектом» без его строки — не ниже 0,
    // прирост — как у должности; в должности никого не осталось — прямоугольника нет
    const cut = (units_s0: number, units_s1: number) =>
      positionItems(
        {
          ...service,
          positions: service.positions.map((p, i) =>
            i === 1 ? { ...p, units_s0, units_s1, delta_units: units_s1 - units_s0 } : p,
          ),
        },
        items({ mode: 'calc' }),
      ).find((b) => b.p.position === 'Руководитель клиентского сервиса')
    expect(cut(1, 0)).toBeUndefined()
    expect(cut(0, 0)).toBeUndefined()
    expect(cut(0, 2)?.counts).toEqual({ base: 0, withObject: 1, delta: 2, staff: 0, vacancies: 0 })
    // должность из нескольких строк: сокращение до 0 — прямоугольник с «N → 0», без минуса
    const lead3 = {
      ...design,
      positions: design.positions.map((p, i) =>
        i === 1 ? { ...p, units_s1: 0, delta_units: -3 } : p,
      ),
    }
    expect(
      positionItems(lead3, items({ mode: 'calc' })).find(
        (b) => b.p.position === 'Главный инженер проекта',
      )?.counts,
    ).toEqual({ base: 2, withObject: 0, delta: -3, staff: 2, vacancies: 0 })
  })

  it('поиск: должность — в прямоугольнике, блок — только руководитель', () => {
    const { root } = orgchartFixture({ names: true })
    const design = 'b:Департамент проектирования/Проектирование'
    const engineer = findMatches(root, 'инженер-проект')
    expect([...engineer.positions]).toEqual(['p:Проектирование#0'])
    expect(engineer.blocks.size).toBe(0)
    expect([...engineer.depts]).toEqual(['d:Департамент проектирования'])
    // должность руководителя: блок и прямоугольник (в ней ещё двое)
    const lead = findMatches(root, 'главный инженер')
    expect(lead.blocks.get(design)).toEqual(['Главный инженер проекта'])
    expect([...lead.positions]).toEqual(['p:Проектирование#1'])
    // в статусе поиска — одна должность, а не карточка и прямоугольник
    expect(matchCount(root, lead)).toBe(1)
    expect(matchCount(root, engineer)).toBe(1)
    // руководитель один в должности — прямоугольника нет, найден только блок
    const alone = findMatches(root, 'руководитель клиентского')
    expect(alone.blocks.size).toBe(1)
    expect(alone.positions.size).toBe(0)
    expect(matchCount(root, alone)).toBe(1)
    // «инженер»: главный инженер проекта (карточка и прямоугольник) и инженер-проектировщик
    expect(matchCount(root, findMatches(root, 'инженер'))).toBe(2)
    // ФИО руководителя — только в шапке: его строка в прямоугольнике не ищется
    const fio = findMatches(root, 'сидоров')
    expect(fio.blocks.get(design)).toEqual(['Синт-Сидоров Пётр Ильич'])
    expect(fio.positions.size).toBe(0)
    expect([...findMatches(root, 'сотрудник про-1-9').positions]).toEqual(['p:Проектирование#0'])
    // в расчёте растущая должность руководителя — прямоугольник, и поиск её находит
    const calc = orgchartFixture({ overlay: true }).root
    calc.departments[0].blocks[0].positions[1].units_s1 = 2
    expect(findMatches(calc, 'руководитель клиентского', 'calc').positions.size).toBe(1)
    expect(findMatches(calc, 'руководитель клиентского', 'fact').positions.size).toBe(0)

    // найденный прямоугольник — на пути поиска: отросток и линия столбца подсвечены
    const layout = buildLayout(root, { ...company, matches: engineer })
    const box = layout.nodes.find((n) => n.id === 'p:Проектирование#0')!
    expect(box.onPath).toBe(true)
    expect(layout.nodes.find((n) => n.id === design)?.onPath).toBe(true)
    expect(layout.nodes.find((n) => n.id === 'p:Проектирование#1')?.onPath).toBe(false)
    const hot = new Set(layout.links.filter((l) => l.hot).map((l) => l.id))
    for (const id of [`l:${design}`, `${design}>p`, 'p:Проектирование#0<'])
      expect(hot.has(id)).toBe(true)
    expect(hot.has('p:Проектирование#1<')).toBe(false)
  })
})

describe('карточка блока и id узлов', () => {
  it('блоки с одинаковым именем различаются по id; дубль id — ошибка', () => {
    const { root } = orgchartFixture()
    const dept = root.departments[0]
    const lead = dept.blocks[1]
    const options = {
      mode: 'fact' as const,
      collapsed: new Set<string>(),
      includeRoot: false,
      showNames: false,
    }
    const twin = copyBlock(lead, 'Руководство департамента')
    const ok = buildLayout(
      { ...root, departments: [{ ...dept, blocks: [...dept.blocks, twin] }] },
      options,
    )
    expect(ok.nodes.filter((n) => n.block?.name === 'Руководство департамента')).toHaveLength(2)
    expect(() =>
      buildLayout(
        { ...root, departments: [{ ...dept, blocks: [...dept.blocks, { ...lead }] }] },
        options,
      ),
    ).toThrow(/повторяется id/)
  })
})

/** Линии, проходящие сквозь карточку (касание края — не пересечение). */
function linesCrossCards(layout: Layout): string[] {
  const hits = new Set<string>()
  for (const link of layout.links) {
    let x = 0
    let y = 0
    for (const [, cmd, a, b] of link.d.matchAll(/([MVH])(-?[\d.]+)(?:,(-?[\d.]+))?/g)) {
      const [x0, y0] = [x, y]
      if (cmd === 'M') {
        x = +a
        y = +b
        continue
      }
      if (cmd === 'V') y = +a
      else x = +a
      for (const n of layout.nodes) {
        const spanX = Math.max(x0, x) > n.x && Math.min(x0, x) < n.x + n.w
        const spanY = Math.max(y0, y) > n.y && Math.min(y0, y) < n.y + n.h
        if (spanX && spanY) hits.add(`${link.id} → ${n.id}`)
      }
    }
  }
  return [...hits]
}

describe('дерево с переносом (вся компания)', () => {
  const company = {
    mode: 'fact' as const,
    collapsed: new Set<string>(),
    includeRoot: true,
    showNames: false,
  }
  const deptsOf = (layout: Layout) => layout.nodes.filter((n) => n.kind === 'dept')
  const blocksOf = (nodes: LNode[]) => nodes.filter((n) => n.kind === 'block')
  const aspectError = (l: Layout, target = DEFAULT_ASPECT) =>
    Math.abs(Math.log(l.width / l.height / target))
  const manyBlocks = (n: number): OrgChartDepartment => {
    const dept = syntheticOrgchart().root.departments[0]
    return {
      ...dept,
      blocks: Array.from({ length: n }, (_, i) =>
        copyBlock(dept.blocks[i % dept.blocks.length], `Блок ${i}`),
      ),
    }
  }

  it('N департаментов в ряд: ряды 3 + 3 + 2, колонки выровнены, ряды связаны шиной слева', () => {
    const { root } = syntheticOrgchart()
    expect(root.departments).toHaveLength(8)
    const layout = buildLayout(root, { ...company, deptColumns: 3 })
    const cards = deptsOf(layout)
    const ys = [...new Set(cards.map((d) => d.y))].sort((a, b) => a - b)
    expect(ys).toHaveLength(3)
    expect(ys.map((y) => cards.filter((d) => d.y === y).length)).toEqual([3, 3, 2])
    // департаменты 1 и 4 (по 5 блоков) — в одной колонке сетки
    expect(cards[3].x).toBeCloseTo(cards[0].x)
    // блоки по два в ряд: у департамента 2 есть шина рядов, у 8 (один блок) нет —
    // карточки колонки всё равно на одной вертикали
    const narrow = deptsOf(buildLayout(root, { ...company, deptColumns: 3, columns: 2 }))
    expect(narrow[7].x).toBeCloseTo(narrow[1].x)
    // у каждого департамента блоки рядом под ним
    for (const d of cards) {
      const blocks = blocksOf(layout.nodes.filter((n) => n.dept === d.dept))
      expect(blocks.every((b) => b.y > d.y + d.h)).toBe(true)
      expect(new Set(blocks.map((b) => b.y)).size).toBe(1)
    }
    const ids = layout.links.map((l) => l.id)
    expect(ids).toContain('l:root:trunk')
    expect(ids.filter((id) => id.startsWith('l:root:bus:'))).toHaveLength(3)
    expect(ids).toContain('l:root:spine')
    // ветка к каждому департаменту
    expect(ids.filter((id) => /^l:d:[^:]+$/.test(id))).toHaveLength(8)
    expect(overlaps(layout.nodes)).toBe(false)
    expect(linesCrossCards(layout)).toEqual([])
  })

  it('«Авто» — соотношение сторон ближе к цели, чем все департаменты в один ряд', () => {
    const { root } = syntheticOrgchart()
    const oneRow = buildLayout(root, company)
    expect(new Set(deptsOf(oneRow).map((d) => d.y)).size).toBe(1)
    for (const target of [DEFAULT_ASPECT, 2.4, 0.6]) {
      const auto = buildLayout(root, { ...company, deptColumns: 'auto', targetAspect: target })
      expect(aspectError(auto, target)).toBeLessThan(aspectError(oneRow, target))
      // перебор: ни одно число колонок не ближе к цели
      for (let k = 1; k <= 8; k++)
        expect(aspectError(auto, target)).toBeLessThanOrEqual(
          aspectError(buildLayout(root, { ...company, deptColumns: k }), target) + 1e-9,
        )
    }
    const wide = buildLayout(root, { ...company, deptColumns: 'auto', targetAspect: 3 })
    const tall = buildLayout(root, { ...company, deptColumns: 'auto', targetAspect: 0.5 })
    expect(wide.width / wide.height).toBeGreaterThan(tall.width / tall.height)
  })

  it('368-синтетика с ФИО: нет перекрытий карточек и линий при любом числе в ряд', () => {
    const { root } = syntheticOrgchart({ names: true })
    for (const deptColumns of ['auto', 1, 2, 3, 4, 6, 8] as const) {
      for (const columns of [2, 6]) {
        const layout = buildLayout(root, { ...company, showNames: true, deptColumns, columns })
        expect(overlaps(layout.nodes)).toBe(false)
        expect(linesCrossCards(layout)).toEqual([])
        const xs = layout.links.flatMap((l) =>
          [...l.d.matchAll(/[MH](-?[\d.]+)/g)].map((m) => +m[1]),
        )
        expect(Math.min(...xs, ...layout.nodes.map((n) => n.x))).toBeGreaterThanOrEqual(0)
        expect(Math.max(...xs)).toBeLessThanOrEqual(layout.width)
      }
    }
  })

  it('свёрнутый департамент — только карточка; поиск подсвечивает шины до найденного', () => {
    const { root } = syntheticOrgchart()
    const folded = deptId(root.departments[4])
    const hit = root.departments[5]
    const bid = `b:${hit.name}/${hit.blocks[0].id}`
    const layout = buildLayout(root, {
      ...company,
      deptColumns: 3,
      collapsed: new Set([folded]),
      matches: {
        blocks: new Map([[bid, ['x']]]),
        positions: new Set<string>(),
        depts: new Set([deptId(hit)]),
      },
    })
    expect(layout.nodes.filter((n) => n.dept === root.departments[4])).toHaveLength(1)
    expect(layout.links.some((l) => l.id.startsWith(`l:${folded}:`))).toBe(false)
    expect(layout.links.some((l) => l.id === `l:${folded}`)).toBe(true)
    const hot = new Set(layout.links.filter((l) => l.hot).map((l) => l.id))
    // департамент 6 — во втором ряду
    for (const id of ['l:root:trunk', 'l:root:bus:0', 'l:root:bus:1', 'l:root:spine'])
      expect(hot.has(id)).toBe(true)
    expect(hot.has('l:root:bus:2')).toBe(false)
    expect(hot.has(`l:${deptId(hit)}`)).toBe(true)
    expect(hot.has(`l:${bid}`)).toBe(true)
    expect(overlaps(layout.nodes)).toBe(false)
    expect(linesCrossCards(layout)).toEqual([])

    const rootFolded = buildLayout(root, { ...company, collapsed: new Set(['root']) })
    expect(rootFolded.nodes.map((n) => n.id)).toEqual(['root'])
  })

  it('охват «Департамент»: блоков в ряд — число или «Авто» под соотношение сторон', () => {
    const { root } = syntheticOrgchart()
    const one = { ...root, departments: [manyBlocks(12)] }
    const single = { ...company, includeRoot: false }
    const rowsOf = (l: Layout) => new Set(blocksOf(l.nodes).map((b) => b.y)).size
    expect(rowsOf(buildLayout(one, { ...single, columns: 4 }))).toBe(3)
    const wide = buildLayout(one, { ...single, columns: 'auto', targetAspect: 4 })
    const tall = buildLayout(one, { ...single, columns: 'auto', targetAspect: 0.8 })
    expect(rowsOf(wide)).toBeLessThan(rowsOf(tall))
    for (const l of [wide, tall]) {
      expect(overlaps(l.nodes)).toBe(false)
      expect(linesCrossCards(l)).toEqual([])
    }
  })

  it('PDF: обзор — дерево с переносом под лист; крупная структура — части по рядам', () => {
    const { root } = syntheticOrgchart()
    const area = contentArea('a3')
    const [overview] = planPages({
      root,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    })
    expect(overview.caption).toBe('Обзор')
    expect(overview.scale).toBeGreaterThanOrEqual(MIN_SCALE)
    // ближе к листу, чем лента департаментов в один ряд
    expect(aspectError(overview.layout, area.w / area.h)).toBeLessThan(
      aspectError(buildLayout(root, company), area.w / area.h),
    )

    // 32 департамента: обзор при 60 % не помещается — делится целыми рядами
    const big = {
      ...root,
      departments: Array.from({ length: 4 }, (_, n) =>
        root.departments.map((d) => ({ ...d, name: `${d.name} (${n + 1})` })),
      ).flat(),
    }
    const pages = planPages({
      root: big,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    })
    const parts = pages.filter((p) => p.caption.startsWith('Обзор'))
    expect(parts.length).toBeGreaterThan(1)
    parts.forEach((p, i) => expect(p.caption).toBe(`Обзор, часть ${i + 1} из ${parts.length}`))
    expect(parts.flatMap((p) => deptsOf(p.layout))).toHaveLength(32)
    const first = deptsOf(parts[0].layout)
    const cols = first.filter((d) => d.y === first[0].y).length
    for (const [i, p] of parts.entries()) {
      // целые ряды; на каждом листе корень с итогом всей компании
      if (i < parts.length - 1) expect(deptsOf(p.layout).length % cols).toBe(0)
      const top = p.layout.nodes.find((n) => n.kind === 'root')
      expect(top?.counts.base).toBe(rootCounts(big, 'fact').base)
      expect(p.scale).toBeGreaterThanOrEqual(MIN_SCALE)
      expect(p.layout.width * 0.75 * p.scale).toBeLessThanOrEqual(area.w + 1)
      expect(p.layout.height * 0.75 * p.scale).toBeLessThanOrEqual(area.h + 1)
      expect(overlaps(p.layout.nodes)).toBe(false)
      expect(linesCrossCards(p.layout)).toEqual([])
    }
  })

  it('PDF: листы департаментов — блоков в ряд из выбора пользователя', () => {
    const { root } = syntheticOrgchart()
    const pages = planPages({
      root: { ...root, departments: [manyBlocks(12)] },
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: false,
      columns: 3,
    })
    expect(pages.flatMap((p) => blocksOf(p.layout.nodes))).toHaveLength(12)
    const perRow = new Map<number, number>()
    for (const b of blocksOf(pages[0].layout.nodes)) perRow.set(b.y, (perRow.get(b.y) ?? 0) + 1)
    expect(Math.max(...perRow.values())).toBe(3)
  })
})

describe('PDF: лист «Сводка» и итоги в колонтитулах', () => {
  it('строки: «Компания», департаменты и под каждым его блоки с отступом', () => {
    const { root } = orgchartFixture()
    const rows = summaryRows(root, 'fact', true)
    expect(rows.map((r) => [r.kind, r.level, r.name])).toEqual([
      ['company', 0, 'Компания'],
      ['dept', 1, 'Департамент клиентского сервиса'],
      ['block', 2, 'Клиентский сервис'],
      ['block', 2, 'Руководство департамента'],
      ['dept', 1, 'Департамент проектирования'],
      ['block', 2, 'Проектирование'],
      ['block', 2, 'Сметы'],
      ['dept', 1, 'Департамент закупок'],
      ['block', 2, 'Закупки'],
    ])
    expect(rows[0].counts).toMatchObject({ staff: 30, vacancies: 2 })
    expect(rows[4].counts).toMatchObject({ staff: 15, vacancies: 1 })
    expect(rows[6].counts).toMatchObject({ staff: 3, vacancies: 1 })
    expect(sheetTotals(rows[0].counts)).toBe('Штат 30 · занято 28 · вакансий 2')
  })

  it('охват «Департамент»: сводка только по нему, без строки «Компания»', () => {
    const { root } = orgchartFixture()
    const dept = { ...root, departments: [root.departments[1]] }
    const [page, ...rest] = planSummary(dept, 'fact', 'a3', false)
    expect(rest).toHaveLength(0)
    expect(page.caption).toBe('Сводка')
    expect(page.rows.map((r) => [r.kind, r.level])).toEqual([
      ['dept', 0],
      ['block', 1],
      ['block', 1],
    ])
    expect(sheetTotals(page.summary)).toBe('Штат 15 · занято 14 · вакансий 1')
  })

  it('длинная таблица — на нескольких листах; департамент не остаётся без блоков внизу листа', () => {
    const { root } = syntheticOrgchart()
    const all = summaryRows(root, 'fact', true)
    const perPage = Math.floor((contentArea('a3').h - SUMMARY.headH) / SUMMARY.rowH)
    expect(all.length).toBeGreaterThan(perPage)
    const pages = planSummary(root, 'fact', 'a3', true)
    expect(pages.length).toBeGreaterThan(1)
    pages.forEach((p, i) => {
      expect(p.caption).toBe(`Сводка, лист ${i + 1} из ${pages.length}`)
      expect(p.rows.length).toBeLessThanOrEqual(perPage)
      expect(p.rows[p.rows.length - 1].kind).not.toBe('dept')
      expect(p.summary).toEqual(rootCounts(root, 'fact'))
    })
    expect(pages.flatMap((p) => p.rows)).toEqual(all)
    // A2 вмещает больше строк
    expect(planSummary(root, 'fact', 'a2', true).length).toBeLessThanOrEqual(pages.length)
  })

  it('итоги листов: сводка и обзор — компания, департамент и его части — весь департамент', () => {
    const { root } = syntheticOrgchart()
    const first = root.departments[0]
    const blocks = Array.from({ length: 60 }, (_, i) =>
      copyBlock(first.blocks[i % first.blocks.length], `Блок ${i}`),
    )
    const big: OrgChartDepartment = {
      ...first,
      blocks,
      vacancies: blocks.reduce((s, b) => s + b.vacancies, 0),
    }
    const withBig = { ...root, departments: [big, ...root.departments.slice(1)] }
    const pages = planDocument({
      root: withBig,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    })
    const company = rootCounts(withBig, 'fact')
    // листы сводки — первыми
    const summaries = pages.filter((p) => p.kind === 'summary').length
    expect(summaries).toBeGreaterThan(0)
    expect(pages.findIndex((p) => p.kind === 'chart')).toBe(summaries)
    const bigTotals = summaryRows({ ...withBig, departments: [big] }, 'fact', false)[0].counts
    for (const p of pages) {
      if (p.kind === 'summary' || p.caption === 'Обзор') expect(p.summary).toEqual(company)
      if (p.caption.startsWith(`Департамент: ${big.name}`)) expect(p.summary).toEqual(bigTotals)
    }
    const parts = pages.filter((p) => p.caption.startsWith(`Департамент: ${big.name} · часть`))
    expect(parts.length).toBeGreaterThan(1)
    expect(bigTotals.vacancies).toBeGreaterThan(0)
  })

  it('обзор на нескольких листах — итог каждой части по её департаментам', () => {
    const { root } = syntheticOrgchart()
    const big = {
      ...root,
      departments: Array.from({ length: 4 }, (_, n) =>
        root.departments.map((d) => ({ ...d, name: `${d.name} (${n + 1})` })),
      ).flat(),
    }
    const parts = planPages({
      root: big,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
    }).filter((p) => p.caption.startsWith('Обзор'))
    expect(parts.length).toBeGreaterThan(1)
    const staff = parts.map((p) => p.summary.staff)
    expect(staff.reduce((a, b) => a + b, 0)).toBe(rootCounts(big, 'fact').staff)
  })

  it('выгрузка: сводка первым листом, «Страница i из n» с учётом сводки, итоги в шапке', async () => {
    pdf.reset()
    const { root } = orgchartFixture()
    const result = await exportOrgchartPdf({
      root,
      mode: 'fact',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
    })
    const sheets = pdf.state.sheets
    // сводка + обзор + 3 департамента
    expect(result.pages).toBe(5)
    expect(sheets).toHaveLength(5)
    sheets.forEach((sheet, i) =>
      expect(sheet.texts.map((t) => t.text)).toContain(`Страница ${i + 1} из 5`),
    )
    const first = sheets[0].texts.map((t) => t.text)
    expect(first).toContain('Сводка · Численность: Факт')
    expect(first).toContain('Штат 30 · занято 28 · вакансий 2')
    for (const head of ['Подразделение', 'Штат', 'Занято', 'Вакансий'])
      expect(first).toContain(head)
    expect(first).not.toContain('Расчёт')
    expect(first).toContain('Компания')
    expect(first).toContain('Сметы')
    expect(sheets[0].svgs).toHaveLength(0)
    // отступ блока больше, чем у департамента
    const xOf = (text: string) => sheets[0].texts.find((t) => t.text === text)!.x
    expect(xOf('Сметы')).toBeGreaterThan(xOf('Департамент проектирования'))
    expect(xOf('Департамент проектирования')).toBeGreaterThan(xOf('Компания'))
    // лист департамента проектирования — его итог
    const proj = sheets.find((s) =>
      s.texts.some((t) => t.text.startsWith('Департамент: Департамент проектирования')),
    )!
    expect(proj.texts.map((t) => t.text)).toContain('Штат 15 · занято 14 · вакансий 1')
    expect(proj.svgs).toHaveLength(1)
  })

  it('длинная сводка: заголовок таблицы повторяется на каждом листе', async () => {
    pdf.reset()
    const { root } = syntheticOrgchart()
    await exportOrgchartPdf({
      root,
      mode: 'fact',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
    })
    const summaries = planSummary(root, 'fact', 'a3', true).length
    expect(summaries).toBeGreaterThan(1)
    const total = pdf.state.sheets.length
    for (const [i, sheet] of pdf.state.sheets.slice(0, summaries).entries()) {
      const texts = sheet.texts.map((t) => t.text)
      expect(texts).toContain('Подразделение')
      expect(texts).toContain(`Сводка, лист ${i + 1} из ${summaries} · Численность: Факт`)
      expect(texts).toContain(`Страница ${i + 1} из ${total}`)
    }
  })

  it('режим расчёта: столбец «Расчёт» — с объектом и прирост', async () => {
    pdf.reset()
    const { root } = orgchartFixture({ overlay: true })
    await exportOrgchartPdf({
      root,
      mode: 'calc',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Расчёт: запрос З-2026-001, версия 2',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
    })
    const first = pdf.state.sheets[0].texts.map((t) => t.text)
    expect(first).toContain('Расчёт')
    expect(first).toContain('36 (+6)')
    expect(first).toContain('Сводка · Численность: Расчёт: запрос З-2026-001, версия 2')
  })

  it('режим расчёта на схеме: «база → с объектом» — стрелка путём, символа «→» в тексте нет', async () => {
    pdf.reset()
    const { root } = orgchartFixture({ overlay: true })
    await exportOrgchartPdf({
      root,
      mode: 'calc',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Расчёт: запрос З-2026-001, версия 2',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
    })
    const svgs = pdf.state.sheets.flatMap((s) => s.svgs).join('')
    // в Open Sans нет глифа U+2192: в PDF он выпал бы из подписи
    expect(svgs.match(/<text[^>]*>[^<]*→/g)).toBeNull()
    expect(svgs).toContain('data-count-arrow=""')
    // «Клиентский сервис»: 10 → 14 — числа отдельными текстами по обе стороны стрелки
    expect(svgs).toMatch(/>10<\/text><path data-count-arrow=""[^>]*><\/path><text[^>]*>14<\/text>/)
  })

  it('контакты в PDF — текстом и только при переключателе', async () => {
    const { root } = orgchartFixture({ names: true, contacts: true })
    const run = async (showContacts: boolean) => {
      pdf.reset()
      await exportOrgchartPdf({
        root,
        mode: 'fact',
        paper: 'a3',
        structureDate: '2026-09-17',
        modeLabel: 'Факт',
        withOverview: true,
        showNames: true,
        logoSrc: null,
        creator: 'Синт-Сервис',
        showContacts,
      })
      return pdf.state.sheets.flatMap((s) => s.svgs).join('')
    }
    const on = await run(true)
    expect(on).toContain('synt-002@example.invalid')
    expect(on).toContain('+7 000 000-00-02')
    expect(on).not.toContain('mailto:')
    expect(on).not.toContain('tel:')
    expect(on).not.toContain('<a')
    const off = await run(false)
    expect(off).toContain('Синт-Сотрудник Кли-1-1')
    expect(off).not.toContain('example.invalid')
  })

  it('длинная почта в PDF — всеми частями текстом, без многоточия', async () => {
    const long = 'synt-002.very-long-department-name-1@example.invalid'
    const { root } = orgchartFixture({ names: true, contacts: true })
    root.departments[0].blocks[0].positions[0].employees![0].email = long
    pdf.reset()
    await exportOrgchartPdf({
      root,
      mode: 'fact',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: true,
      showNames: true,
      logoSrc: null,
      creator: 'Синт-Сервис',
      showContacts: true,
    })
    const svgs = pdf.state.sheets.flatMap((s) => s.svgs).join('')
    const parts = wrapToken(long, POSITION.w - 2 * POSITION.pad, FS.label)
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) expect(svgs).toContain(`>${part}</text>`)
    expect(svgs).not.toContain('…')
    expect(svgs).not.toContain('<a')
  })
})

describe('контакты в раскладке', () => {
  it('368-синтетика с контактами: строки под ФИО, без перекрытий, в пределах листа', () => {
    const { root } = syntheticOrgchart({ names: true, contacts: true })
    for (const paper of ['a3', 'a2'] as const) {
      const pages = planPages({
        root,
        mode: 'fact',
        paper,
        showNames: true,
        showContacts: true,
        withOverview: true,
      })
      const area = contentArea(paper)
      for (const page of pages) {
        expect(overlaps(page.layout.nodes)).toBe(false)
        expect(linesCrossCards(page.layout)).toEqual([])
        expect(page.layout.height * 0.75 * page.scale).toBeLessThanOrEqual(area.h + 1)
        expect(page.layout.width * 0.75 * page.scale).toBeLessThanOrEqual(area.w + 1)
      }
      const depts = pages.filter((p) => p.caption.startsWith('Департамент'))
      const rows = depts.flatMap((p) => p.layout.nodes.flatMap((n) => n.staff))
      // контакты — сразу под ФИО, у вакансий их нет
      rows.forEach((r, i) => {
        if (r.kind === 'contact') expect(['employee', 'contact']).toContain(rows[i - 1]?.kind)
      })
      const emails = rows.filter((r) => r.kind === 'contact' && r.email)
      const people = rows.filter((r) => r.kind === 'employee' && r.text !== 'Вакансия')
      expect(emails).toHaveLength(people.length)
      const heads = depts.flatMap((p) => p.layout.nodes.flatMap((n) => n.headContacts ?? []))
      expect(heads.length).toBeGreaterThan(0)
      // обзор — без контактов
      const overview = pages.filter((p) => p.caption.startsWith('Обзор'))
      expect(overview.flatMap((p) => p.layout.nodes).every((n) => !n.headContacts?.length)).toBe(
        true,
      )
    }
  })

  it('контакты увеличивают высоту карточки; без переключателя их нет', () => {
    const { root } = orgchartFixture({ names: true, contacts: true })
    const base = {
      mode: 'fact' as const,
      collapsed: new Set<string>(),
      includeRoot: true,
      showNames: true,
    }
    const plain = buildLayout(root, base)
    const withContacts = buildLayout(root, { ...base, showContacts: true })
    expect(plain.nodes.flatMap((n) => n.staff).some((r) => r.kind === 'contact')).toBe(false)
    const card = (l: Layout) =>
      l.nodes.find((n) => n.kind === 'block' && n.block?.name === 'Клиентский сервис')!
    expect(card(withContacts).h).toBeGreaterThan(card(plain).h)
    expect(card(withContacts).headContacts).toEqual([
      { email: 'synt-001@example.invalid' },
      { phone: '+7 000 000-00-01' },
    ])
    expect(overlaps(withContacts.nodes)).toBe(false)
  })
})

describe('длинные контакты: перенос без многоточия', () => {
  const EMAIL = 'synt-001.very-long-department-name@example.invalid'
  const PHONE = '+7 000 000-00-01'
  /** ширина строки контактов в прямоугольнике должности: 224 − 2 × 10 */
  const WIDTH = POSITION.w - 2 * POSITION.pad

  it('wrapToken: части в сумме дают строку, влезают в ширину, переносятся после разделителя', () => {
    const parts = wrapToken(EMAIL, WIDTH, FS.label)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join('')).toBe(EMAIL)
    for (const part of parts) expect(textWidth(part, FS.label)).toBeLessThanOrEqual(WIDTH)
    expect(parts.join('')).not.toContain('…')
    // каждая часть, кроме последней, заканчивается разделителем
    for (const part of parts.slice(0, -1)) expect(part).toMatch(/[@.\-_]$/)
    expect(parts[0]).toBe('synt-001.very-long-department-')
  })

  it('wrapToken: без разделителей режет посимвольно, короткую строку не трогает', () => {
    const solid = 'a'.repeat(80)
    const parts = wrapToken(solid, WIDTH, FS.label)
    expect(parts.join('')).toBe(solid)
    for (const part of parts) expect(textWidth(part, FS.label)).toBeLessThanOrEqual(WIDTH)
    expect(wrapToken('synt-001@example.invalid', WIDTH, FS.label)).toEqual([
      'synt-001@example.invalid',
    ])
  })

  it('contactLines: длинная почта — частями с полным адресом, телефон отдельной строкой', () => {
    const lines = contactLines({ email: EMAIL, phone: PHONE }, WIDTH)
    const mail = lines.filter((l) => l.email)
    expect(lines.length).toBe(mail.length + 1)
    expect(lines[lines.length - 1]).toEqual({ phone: PHONE })
    mail.forEach((l, i) => {
      expect(l.phone).toBeUndefined()
      expect(l.email).toBe(EMAIL)
      expect(l.part).toMatchObject({ line: i, lines: mail.length })
    })
    expect(mail.map((l) => l.part?.text).join('')).toBe(EMAIL)
    expect(JSON.stringify(lines)).not.toContain('…')
  })

  it('contactLines: длинный телефон — по словам, без обрезки', () => {
    const phone = `${PHONE} доб. 0001, 0002, 0003, 0004`
    expect(phone.length).toBeLessThanOrEqual(50)
    const lines = contactLines({ phone }, WIDTH)
    expect(lines.length).toBeGreaterThan(1)
    lines.forEach((l, i) => {
      expect(l.phone).toBe(phone)
      expect(l.part).toMatchObject({ line: i, lines: lines.length })
      expect(textWidth(l.part!.text, FS.label)).toBeLessThanOrEqual(WIDTH)
    })
    expect(lines.map((l) => l.part?.text).join(' ')).toBe(phone)
  })

  it('contactLines: короткие значения — без частей', () => {
    expect(contactLines({ email: 'synt-001@example.invalid', phone: PHONE }, WIDTH)).toEqual([
      { email: 'synt-001@example.invalid' },
      { phone: PHONE },
    ])
    expect(contactLines({ email: 'synt-001@example.invalid', phone: PHONE }, 400)).toEqual([
      { email: 'synt-001@example.invalid', phone: PHONE },
    ])
    expect(contactLines({ email: ' ', phone: null }, WIDTH)).toEqual([])
  })

  it('высота карточки растёт на все строки частей, в списке и у руководителя', () => {
    const base = {
      mode: 'fact' as const,
      collapsed: new Set<string>(),
      includeRoot: true,
      showNames: true,
      showContacts: true,
    }
    const nodes = (l: Layout) => ({
      card: l.nodes.find((n) => n.id === 'b:Департамент клиентского сервиса/Клиентский сервис')!,
      box: l.nodes.find((n) => n.id === 'p:Клиентский сервис#0')!,
    })
    const short = nodes(buildLayout(orgchartFixture({ names: true, contacts: true }).root, base))
    const chart = orgchartFixture({ names: true, contacts: true })
    const block = chart.root.departments[0].blocks[0]
    block.head!.email = EMAIL
    block.positions[0].employees![0].email = EMAIL
    const layout = buildLayout(chart.root, base)
    const long = nodes(layout)

    // почта руководителя — в карточке блока, сотрудника — в прямоугольнике его должности
    const contactRows = (n: LNode) => n.staff.filter((r) => r.kind === 'contact').length
    const moreStaff = contactRows(long.box) - contactRows(short.box)
    const moreHead = (long.card.headContacts?.length ?? 0) - (short.card.headContacts?.length ?? 0)
    expect(moreStaff).toBeGreaterThan(0)
    expect(moreHead).toBeGreaterThan(0)
    expect(long.card.h - short.card.h).toBe(moreHead * SIZE.lineH)
    expect(long.box.h - short.box.h).toBe(moreStaff * STAFF.lh)
    // все части на месте: склейка частей почты = адрес
    const staffMail = long.box.staff.filter(
      (r): r is Extract<typeof r, { kind: 'contact' }> => r.kind === 'contact' && !!r.part,
    )
    expect(staffMail.map((r) => r.part!.text).join('')).toBe(EMAIL)
    expect(
      (long.card.headContacts as ContactLine[])
        .filter((l) => l.part)
        .map((l) => l.part!.text)
        .join(''),
    ).toBe(EMAIL)
    expect(overlaps(layout.nodes)).toBe(false)
  })
})

describe('PDF: матричное подчинение', () => {
  const LEGEND = 'сплошная — административное · пунктир — матричное'
  const { root, matrix } = orgchartFixture({ matrix: true })
  const exportWith = async (links?: typeof matrix) => {
    pdf.reset()
    await exportOrgchartPdf({
      root,
      mode: 'fact',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
      matrix: links,
    })
    return pdf.state.sheets
  }
  type Sheet = Awaited<ReturnType<typeof exportWith>>[number]
  const sheetOf = (sheets: Sheet[], caption: string) =>
    sheets.find((s) => s.texts.some((t) => t.text.startsWith(caption)))!
  const dashes = (sheet: Sheet) =>
    (sheet.svgs.join('').match(/stroke-dasharray="6 4"/g) ?? []).length
  const hasLegend = (sheet: Sheet) => sheet.texts.some((t) => t.text.includes(LEGEND))

  it('пунктир и подписи — на листах департаментов, на обзоре — нет; легенда — в шапке', async () => {
    const sheets = await exportWith(matrix)
    const overview = sheetOf(sheets, 'Обзор')
    expect(dashes(overview)).toBe(0)
    expect(overview.svgs.join('')).not.toContain('data-matrix')
    expect(overview.svgs.join('')).not.toContain('Функц.')
    expect(hasLegend(overview)).toBe(false)
    expect(hasLegend(sheets[0])).toBe(false)

    // связь между блоками департамента — пунктир со стрелкой
    const service = sheetOf(sheets, 'Департамент: Департамент клиентского сервиса')
    expect(dashes(service)).toBe(1)
    expect(service.svgs.join('')).toMatch(/<g data-matrix="" pointer-events="none">/)
    // скобка у правого столбца выходит за край схемы: svg2pdf не обрезает её по viewBox
    expect(service.svgs.join('')).toContain('overflow="visible"')
    expect(overview.svgs.join('')).not.toContain('overflow=')
    // руководитель «Смет» без прямоугольника: линия к карточке блока на листе департамента
    expect(dashes(sheetOf(sheets, 'Департамент: Департамент проектирования'))).toBe(1)
    // цель в другом департаменте — на листе только подпись
    const purchase = sheetOf(sheets, 'Департамент: Департамент закупок')
    expect(dashes(purchase)).toBe(0)
    // подпись — должность цели, затем департамент и блок своими строками, без обрезки
    const svg = purchase.svgs.join('')
    const lines = [
      'Функц. → Главный инженер проекта',
      '(Департамент проектирования · Проектирование)',
    ].flatMap((part) => wrap(part, POSITION.w - 2 * POSITION.pad, FS.label, false, 2))
    for (const line of lines) expect(svg).toContain(`>${line}</text>`)
    expect(svg).toMatch(/>\(Департамент проектирования[^<]*<\/text>/)
    expect(svg).toContain('Проектирование)</text>')
    for (const caption of ['клиентского сервиса', 'проектирования', 'закупок'])
      expect(hasLegend(sheetOf(sheets, `Департамент: Департамент ${caption}`))).toBe(true)
  })

  it('план листов: связи и подписи — только у листов департаментов', () => {
    const pages = planPages({
      root,
      mode: 'fact',
      paper: 'a3',
      showNames: false,
      withOverview: true,
      matrix,
    })
    const overview = pages.filter((p) => p.caption.startsWith('Обзор'))
    const depts = pages.filter((p) => p.caption.startsWith('Департамент'))
    expect(overview.every((p) => p.matrix === undefined)).toBe(true)
    expect(overview.flatMap((p) => p.layout.nodes).some((n) => n.caption || n.headCaption)).toBe(
      false,
    )
    expect(depts.every((p) => p.matrix === matrix)).toBe(true)
    expect(depts.flatMap((p) => p.layout.nodes).filter((n) => n.caption)).toHaveLength(3)
  })

  it('длинное название департамента: легенда целиком и не заходит на «Страница i из n»', async () => {
    const NAME = 'Департамент клиентского сервиса, эксплуатации и гарантии ЖКХ'
    expect(NAME).toHaveLength(60)
    const chart = orgchartFixture({ matrix: true, overlay: true })
    const departments = chart.root.departments.map((d, i) => (i === 0 ? { ...d, name: NAME } : d))
    pdf.reset()
    await exportOrgchartPdf({
      root: { ...chart.root, departments },
      mode: 'calc',
      paper: 'a3',
      structureDate: '2026-09-17',
      modeLabel: 'Расчёт: запрос З-2026-001, версия 2',
      withOverview: true,
      showNames: false,
      logoSrc: null,
      creator: 'Синт-Сервис',
      matrix: chart.matrix,
    })
    const sheet = sheetOf(pdf.state.sheets, `Департамент: ${NAME}`)
    const top = PAGE_MARGIN + HEADER_H
    const header = sheet.texts.filter((t) => t.y <= top)
    const span = (t: (typeof header)[number]) => {
      const w = pdf.width(t.text, t.size, t.bold)
      return t.align === 'right' ? [t.x - w, t.x] : [t.x, t.x + w]
    }
    const page = header.find((t) => /^Страница \d+ из \d+$/.test(t.text))!
    // легенда — целиком, внутри шапки (выше схемы)
    const legend = header.find((t) => t.text.includes(LEGEND))!
    expect(legend).toBeDefined()
    expect(legend.y).toBeLessThan(top)
    // подпись листа (с многоточием, если не помещается) и легенда — левее номера страницы
    // на её строке; строки шапки не пересекаются
    for (const [i, a] of header.entries())
      for (const b of header.slice(i + 1)) {
        if (Math.abs(a.y - b.y) >= Math.max(a.size, b.size)) continue
        const [a0, a1] = span(a)
        const [b0, b1] = span(b)
        expect(a1 <= b0 || b1 <= a0, `«${a.text}» и «${b.text}»`).toBe(true)
      }
    expect(page).toBeDefined()
  })

  it('без переключателя — без пунктира, подписей и легенды', async () => {
    const sheets = await exportWith(undefined)
    const svgs = sheets.flatMap((s) => s.svgs).join('')
    expect(svgs).not.toContain('stroke-dasharray')
    expect(svgs).not.toContain('data-matrix')
    expect(svgs).not.toContain('Функц.')
    expect(svgs).not.toContain('overflow=')
    expect(sheets.some(hasLegend)).toBe(false)
  })
})
