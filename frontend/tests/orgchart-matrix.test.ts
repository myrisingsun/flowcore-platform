import { describe, expect, it } from 'vitest'
import type { OrgMatrixLink } from '../src/api/orgchart'
import {
  blockItem,
  buildLayout,
  POSITION,
  SIZE,
  STAFF,
  type ItemOptions,
  type Layout,
  type LayoutOptions,
  type LNode,
} from '../src/features/orgchart/layout'
import { matrixPaths } from '../src/features/orgchart/matrix'
import { FS, wrap } from '../src/features/orgchart/text'
import { matrixLink, orgchartFixture } from './fixtures/orgchart'

/**
 * Фикстура: специалист поддержки → директор департамента (соседний блок), специалист по
 * закупкам → главный инженер проекта (другой департамент), инженер-проектировщик → начальник
 * сметного отдела (руководитель «Смет», его прямоугольник скрыт).
 */
const { root, matrix } = orgchartFixture({ matrix: true })
const [SUPPORT, PURCHASE, ENGINEER] = matrix

const company = (o: Partial<LayoutOptions> = {}): LayoutOptions => ({
  mode: 'fact',
  collapsed: new Set<string>(),
  includeRoot: true,
  showNames: false,
  ...o,
})

const node = (layout: Layout, id: string): LNode => {
  const n = layout.nodes.find((x) => x.id === id)
  if (!n) throw new Error(`нет узла ${id}`)
  return n
}
const linkId = (link: OrgMatrixLink) => `m:${link.source.key}>${link.target.key}`
const pathOf = (layout: Layout, link: OrgMatrixLink) =>
  matrixPaths(layout, matrix).find((p) => p.id === linkId(link))

type Point = { x: number; y: number }
/** Первая и последняя точки пути. */
const ends = (d: string): { start: Point; end: Point } => {
  const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  return { start: { x: n[0], y: n[1] }, end: { x: n[n.length - 2], y: n[n.length - 1] } }
}
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1)
/** Точка — на левом или правом крае узла, на середине его высоты (допуск 1). */
const onSide = (p: Point, n: LNode, side: 'left' | 'right') => {
  near(p.x, side === 'left' ? n.x : n.x + n.w)
  near(p.y, n.y + n.h / 2)
}
/** Подпись связи: должность цели и «(департамент · блок)» — каждая часть до двух строк. */
const caption = ({ target: t }: OrgMatrixLink) =>
  [`Функц. → ${t.position}`, `(${t.department} · ${t.block})`].flatMap((part) =>
    wrap(part, POSITION.w - 2 * POSITION.pad, FS.label, false, 2),
  )

describe('матричное подчинение: линии по готовой раскладке', () => {
  it('test paths connect boxes: от края прямоугольника-источника к краю цели', () => {
    const layout = buildLayout(root, company({ matrix }))
    const paths = matrixPaths(layout, matrix)
    expect(paths.map((p) => p.id)).toEqual(matrix.map(linkId))

    // внутри департамента, цель правее: от правого края источника к левому краю цели
    const support = node(layout, 'p:Клиентский сервис#2')
    const director = node(layout, 'p:Руководство департамента#0')
    expect(director.x).toBeGreaterThan(support.x + support.w)
    const inside = ends(pathOf(layout, SUPPORT)!.d)
    onSide(inside.start, support, 'right')
    onSide(inside.end, director, 'left')

    // между департаментами, цель левее: наоборот
    const purchase = node(layout, 'p:Закупки#1')
    const chief = node(layout, 'p:Проектирование#1')
    expect(chief.x + chief.w).toBeLessThan(purchase.x)
    const across = ends(pathOf(layout, PURCHASE)!.d)
    onSide(across.start, purchase, 'left')
    onSide(across.end, chief, 'right')

    for (const p of paths) {
      // кубическая кривая; стрелка — отдельный треугольник с вершиной в конце линии
      expect(p.d).toMatch(/^M-?[\d.]+,-?[\d.]+ C(-?[\d.]+,-?[\d.]+ ?){3}$/)
      expect(p.arrow).toMatch(/^M-?[\d.]+,-?[\d.]+ L-?[\d.]+,-?[\d.]+ L-?[\d.]+,-?[\d.]+ Z$/)
      const tip = ends(p.arrow).start
      const end = ends(p.d).end
      near(tip.x, end.x)
      near(tip.y, end.y)
    }
  })

  it('test head target goes to block card: прямоугольник руководителя скрыт — к карточке блока', () => {
    for (const showNames of [false, true]) {
      const layout = buildLayout(
        orgchartFixture({ matrix: true, names: showNames }).root,
        company({ matrix, showNames }),
      )
      // начальник сметного отдела один в должности: прямоугольника нет
      expect(layout.nodes.some((n) => n.id === 'p:Сметы#0')).toBe(false)
      const card = node(layout, 'b:Департамент проектирования/Сметы')
      const engineer = node(layout, 'p:Проектирование#0')
      const { start, end } = ends(pathOf(layout, ENGINEER)!.d)
      onSide(start, engineer, 'right')
      onSide(end, card, 'left')
      // подпись у подчинённого есть
      expect(engineer.caption).toEqual(caption(ENGINEER))
    }
  })

  it('test collapsed department target: к карточке свёрнутого департамента', () => {
    const layout = buildLayout(
      root,
      company({ matrix, collapsed: new Set(['d:Департамент проектирования']) }),
    )
    const paths = matrixPaths(layout, matrix)
    const dept = node(layout, 'd:Департамент проектирования')
    const { start, end } = ends(pathOf(layout, PURCHASE)!.d)
    onSide(start, node(layout, 'p:Закупки#1'), 'left')
    onSide(end, dept, 'right')
    // оба конца в свёрнутом департаменте — один узел: линии нет
    expect(paths.map((p) => p.id)).toEqual([linkId(SUPPORT), linkId(PURCHASE)])

    // источник в свёрнутом департаменте — от его карточки
    const source = buildLayout(
      root,
      company({ matrix, collapsed: new Set(['d:Департамент закупок']) }),
    )
    const from = ends(pathOf(source, PURCHASE)!.d)
    onSide(from.start, node(source, 'd:Департамент закупок'), 'left')
    onSide(from.end, node(source, 'p:Проектирование#1'), 'right')

    // свёрнут корень — концов нет
    const none = buildLayout(root, company({ matrix, collapsed: new Set(['root']) }))
    expect(matrixPaths(none, matrix)).toEqual([])
  })

  it('линия — только если оба конца на холсте', () => {
    const purchase = { ...root, departments: [root.departments[2]] }
    const layout = buildLayout(purchase, company({ matrix, includeRoot: false }))
    expect(matrixPaths(layout, matrix)).toEqual([])
  })

  it('test captions always when on: подпись у каждого источника, без связей — прежняя раскладка', () => {
    const off = buildLayout(root, company())
    const on = buildLayout(root, company({ matrix }))
    for (const link of matrix) {
      const id = `p:${link.source.key}`
      expect(node(on, id).caption).toEqual(caption(link))
      expect(node(on, id).h).toBe(node(off, id).h + caption(link).length * STAFF.lh)
    }
    // без исходящей связи — без подписи, высота прежняя
    expect(node(on, 'p:Сметы#1').caption).toBeUndefined()
    expect(node(on, 'p:Сметы#1').h).toBe(node(off, 'p:Сметы#1').h)

    // подпись есть и там, где линия не нарисована (цель в другом департаменте)
    const alone = buildLayout(
      { ...root, departments: [root.departments[2]] },
      company({ matrix, includeRoot: false }),
    )
    expect(matrixPaths(alone, matrix)).toEqual([])
    expect(node(alone, 'p:Закупки#1').caption).toEqual(caption(PURCHASE))

    // высота столбца для плана листов PDF — та же функция, с подписью
    const items = (o: Partial<ItemOptions> = {}): ItemOptions => ({
      mode: 'fact',
      showNames: true,
      showContacts: false,
      expanded: 'all',
      positionBoxes: true,
      ...o,
    })
    const [dept, block] = [root.departments[2], root.departments[2].blocks[0]]
    expect(blockItem(dept, block, items({ matrix })).h).toBe(
      blockItem(dept, block, items()).h + caption(PURCHASE).length * STAFF.lh,
    )

    // без переключателя — ни одной подписи; пустой список — та же раскладка
    expect(off.nodes.some((n) => n.caption || n.headCaption)).toBe(false)
    expect(JSON.stringify(buildLayout(root, company({ matrix: [] })))).toBe(JSON.stringify(off))
  })

  it('длинная цель: департамент и блок — своей строкой с «(», без обрезки должности', () => {
    // «(Департамент проектирования · Сметы)» длиннее строки подписи (~34 знака)
    const place = `(${ENGINEER.target.department} · ${ENGINEER.target.block})`
    expect(place.length).toBeGreaterThan(34)
    const layout = buildLayout(root, company({ matrix }))
    const lines = node(layout, 'p:Проектирование#0').caption!
    const at = lines.findIndex((line) => line.startsWith(`(${ENGINEER.target.department}`))
    expect(at).toBeGreaterThan(0)
    // должность цели — целиком в строках до департамента, департамент и блок — целиком после
    expect(lines.slice(0, at).join(' ')).toBe(`Функц. → ${ENGINEER.target.position}`)
    expect(lines.slice(at).join(' ')).toBe(place)
    expect(lines.join('')).not.toContain('…')
    // у руководителя в карточке — те же строки
    const head = matrixLink(
      root.departments,
      'Начальник сметного отдела',
      'Главный инженер проекта',
    )
    const card = node(
      buildLayout(root, company({ matrix: [head] })),
      'b:Департамент проектирования/Сметы',
    )
    expect(card.headCaption).toEqual(caption(head))
    expect(card.headCaption!.some((l) => l.startsWith('(Департамент проектирования'))).toBe(true)
  })

  it('руководитель блока — источник: подпись в карточке, линия от карточки', () => {
    const link = matrixLink(root.departments, 'Начальник сметного отдела', 'Специалист по закупкам')
    const off = buildLayout(root, company())
    const on = buildLayout(root, company({ matrix: [link] }))
    const id = 'b:Департамент проектирования/Сметы'
    const card = node(on, id)
    expect(card.headCaption).toEqual(caption(link))
    expect(card.h).toBe(node(off, id).h + caption(link).length * SIZE.lineH)
    const [path] = matrixPaths(on, [link])
    const { start, end } = ends(path.d)
    onSide(start, card, 'right')
    onSide(end, node(on, 'p:Закупки#1'), 'left')
  })

  it('руководитель блока — источник, в должности есть ещё люди: подпись только в прямоугольнике', () => {
    const link = matrixLink(root.departments, 'Главный инженер проекта', 'Специалист по закупкам')
    const off = buildLayout(root, company())
    const on = buildLayout(root, company({ matrix: [link] }))
    // в должности руководителя «Проектирования» ещё двое: прямоугольник виден, подпись — в нём
    const cardId = 'b:Департамент проектирования/Проектирование'
    const card = node(on, cardId)
    expect(card.headCaption).toBeUndefined()
    expect(card.h).toBe(node(off, cardId).h)
    const lead = node(on, 'p:Проектирование#1')
    expect(lead.caption).toEqual(caption(link))
    expect(lead.h).toBe(node(off, 'p:Проектирование#1').h + caption(link).length * STAFF.lh)
    // линия — от прямоугольника, а не от карточки
    const [path] = matrixPaths(on, [link])
    onSide(ends(path.d).start, lead, 'right')

    // руководитель один в должности: прямоугольника нет — подпись в карточке
    const alone = matrixLink(
      root.departments,
      'Начальник сметного отдела',
      'Специалист по закупкам',
    )
    const estimates = node(
      buildLayout(root, company({ matrix: [alone] })),
      'b:Департамент проектирования/Сметы',
    )
    expect(estimates.headCaption).toEqual(caption(alone))
  })

  it('концы в одном столбце — скобкой справа, не сквозь прямоугольники', () => {
    const link = matrixLink(root.departments, 'Сметчик', 'Начальник сметного отдела')
    const layout = buildLayout(root, company({ matrix: [link] }))
    const box = node(layout, 'p:Сметы#1')
    const card = node(layout, 'b:Департамент проектирования/Сметы')
    const [path] = matrixPaths(layout, [link])
    const { start, end } = ends(path.d)
    onSide(start, box, 'right')
    onSide(end, card, 'right')
    // контрольные точки — правее столбца; стрелка смотрит влево, на край карточки
    const [, , c1x, , c2x] = (path.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    expect(Math.min(c1x, c2x)).toBeGreaterThan(Math.max(box.x + box.w, card.x + card.w))
    const [tipX, , baseX] = (path.arrow.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    expect(baseX).toBeGreaterThan(tipX)
  })

  it('test tree links unchanged by matrix: линии дерева — отдельно от пунктира', () => {
    const off = buildLayout(root, company())
    const on = buildLayout(root, company({ matrix }))
    const before = structuredClone(on)
    matrixPaths(on, matrix)
    // раскладка не меняется: пунктир не попадает в layout.links
    expect(on).toEqual(before)
    expect(on.links.map((l) => l.id)).toEqual(off.links.map((l) => l.id))
    expect(on.links.some((l) => l.id.startsWith('m:'))).toBe(false)
    // над столбцами должностей — те же линии; столбцы смещаются только на высоту подписей
    const column = (id: string) => id.endsWith('>p') || id.endsWith('<')
    expect(on.links.filter((l) => !column(l.id))).toEqual(off.links.filter((l) => !column(l.id)))
  })
})
