import { describe, expect, it } from 'vitest'
import type { Flow, Output } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import { legendBands } from '../src/features/process-model/captions'
import { EDGE } from '../src/features/process-model/edges'
import { conditionLookup } from '../src/features/process-model/conditions'
import {
  buildModelGraph,
  type ModelGraph,
  type ModelIoItem,
} from '../src/features/process-model/graph'
import { highlightOf, type Highlight } from '../src/features/process-model/highlight'
import {
  buildModelLayout,
  inputLines,
  MODEL,
  outputLines,
  stripePath,
  type LModelNode,
  type ModelLayout,
} from '../src/features/process-model/layout'
import { hideInactive, scenarioActivity } from '../src/features/process-model/scenario'
import { traceFrom } from '../src/features/process-model/trace'
import type { ViewFieldKey } from '../src/features/process-model/viewFields'
import { FS, textWidth } from '../src/features/orgchart/text'
import { buildMapLayout } from '../src/features/processes/layout'
import { flow, output } from './fixtures/processes'
import { randomScenario } from './fixtures/scenario'

/**
 * Раскладка схемы процессной модели «по связям» (спринт 42, ADR-31): инварианты на случайных
 * графах с фиксированным зерном и точные случаи — колонки по связям, обратные рёбра, компоненты,
 * строка «в составе …», маршруты по коридорам. Данные синтетические.
 */

// ---------- генератор ----------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Rng = () => number
const int = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1))
const pick = <T>(rng: Rng, items: readonly T[]): T => items[int(rng, 0, items.length - 1)]

function shuffle<T>(rng: Rng, items: readonly T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = int(rng, 0, i)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function proc(number: string, name: string, extra: Partial<ProcessNode> = {}): ProcessNode {
  const parts = number.split('.')
  return {
    number,
    parent_number: parts.length > 1 ? parts.slice(0, -1).join('.') : null,
    depth: parts.length,
    sort: 0,
    name,
    kind: null,
    business_unit: null,
    responsible_unit: null,
    owner: null,
    manager: null,
    methodologist: null,
    it_level: null,
    it_systems: [],
    direction: null,
    map_code: null,
    note: null,
    duration_value: null,
    duration_unit: 'days',
    trigger: null,
    needs_clarification: false,
    clarify_fields: [],
    owner_key: null,
    manager_key: null,
    methodologist_key: null,
    roles_meta: [],
    stages: [],
    roles: [],
    children: [],
    ...extra,
  }
}

const MANAGE = 'Процессы управления'
const CORE = 'Основные процессы'
const SUPPORT = 'Обеспечивающие процессы'

const WORDS = ['Синт-планирование', 'проектной', 'документации', 'и', 'контроль', 'сроков', 'работ']
const OWNERS = [
  null,
  '  ',
  'Синт-Директор',
  'Синт-Руководитель департамента проектирования и технического надзора — Синт-Иванов И.И.',
]
const OUTPUTS = ['Акт', 'Синт-выход с длинным названием результата работ', '']

interface Shape {
  name: string
  types: string[]
  /** процессов уровня ≥ 2 */
  processes: number
  flows: number
  /** соседей у узла-хаба */
  hub?: number
}

const SHAPES: Shape[] = [
  { name: '60 процессов, 120 связей', types: [MANAGE, CORE, SUPPORT], processes: 60, flows: 120 },
  { name: 'плотные связи', types: [MANAGE, CORE, SUPPORT], processes: 30, flows: 300 },
  { name: 'узел-хаб', types: [MANAGE, CORE, SUPPORT], processes: 40, flows: 30, hub: 14 },
  { name: 'редкие связи', types: [MANAGE, CORE, SUPPORT], processes: 60, flows: 15 },
  { name: 'один тип', types: [CORE], processes: 20, flows: 40 },
  { name: 'без связей', types: [MANAGE, CORE, SUPPORT], processes: 20, flows: 0 },
]

const SEEDS = Array.from({ length: 16 }, (_, i) => i + 1)

/**
 * Дерево: типы, по процессу уровня 2 в каждом, затем подпроцессы к случайным процессам (до
 * уровня 4), пока процессов уровня ≥ 2 не станет `count`; `sort` — случайная перестановка.
 */
function sizedTree(rng: Rng, types: readonly string[], count: number): ProcessNode[] {
  const name = () =>
    Array.from({ length: int(rng, 1, 7) }, (_, i) => WORDS[i % WORDS.length]).join(' ')
  const roots = types.map((title, t) => proc(String(t + 1), title))
  const open: ProcessNode[] = [...roots]
  let made = 0
  const add = (parent: ProcessNode) => {
    const child = proc(`${parent.number}.${parent.children.length + 1}`, name(), {
      owner: pick(rng, OWNERS),
      map_code: parent.depth === 1 && rng() < 0.5 ? `К.${parent.children.length + 1}` : null,
    })
    parent.children.push(child)
    if (child.depth < 4) open.push(child)
    made += 1
  }
  for (const root of roots) if (made < count) add(root)
  while (made < count) add(pick(rng, open))
  const withSort = (nodes: ProcessNode[]) => {
    const sorts = shuffle(
      rng,
      nodes.map((_, i) => i),
    )
    nodes.forEach((n, i) => {
      n.sort = sorts[i]
      withSort(n.children)
    })
    return nodes
  }
  return withSort(roots)
}

const flat = (tree: readonly ProcessNode[]): ProcessNode[] =>
  tree.flatMap((p) => [p, ...flat(p.children)])

/**
 * Связь, которую сервер не создаст: оба конца — не процессы, петля или процесс со своим
 * подпроцессом (`no_process_end`, `self_loop`, `ancestor_end`).
 */
const impossible = (a: string | null, b: string | null): boolean =>
  a === null || b === null ? a === b : a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)

/**
 * Связи между процессами любого уровня, с внешними и пустыми сторонами, «разрывами» и связями с
 * типом; названия разной длины (и пустые), `sort` с повторами — только такие, какие принимает
 * сервер.
 */
function randomFlows(rng: Rng, tree: ProcessNode[], shape: Shape): Flow[] {
  const all = flat(tree).filter((p) => p.depth >= 2)
  const flows: Flow[] = []
  let id = 1
  type Side = { number: string | null; text: string | null; missing: boolean }
  const side = (): Side => {
    const r = rng()
    if (r < 0.06) return { number: null, text: 'Синт-Подрядчик', missing: false }
    if (r < 0.09) return { number: null, text: null, missing: false }
    if (r < 0.11) return { number: `9.4.${int(rng, 1, 3)}`, text: null, missing: true }
    if (r < 0.14) return { number: `${pick(rng, all).number}.99`, text: null, missing: true }
    if (r < 0.16) return { number: pick(rng, tree).number, text: null, missing: false }
    return { number: pick(rng, all).number, text: null, missing: false }
  }
  const add = (source: Side, target: Side) => {
    flows.push(
      flow(id, `${pick(rng, OUTPUTS)} ${id}`.trim(), {
        source_number: source.number,
        source_text: source.text,
        source_missing: source.missing,
        target_number: target.number,
        target_text: target.text,
        target_missing: target.missing,
        sort: int(rng, 0, 9),
        is_trigger: rng() < 0.2,
      }),
    )
    id += 1
  }
  for (let i = 0; i < shape.flows; i++) {
    const source = side()
    let target = side()
    while (impossible(source.number, target.number)) target = side()
    add(source, target)
  }
  if (shape.hub) {
    const [hub, ...others] = shuffle(rng, all)
    for (const other of others
      .filter((o) => !impossible(hub.number, o.number))
      .slice(0, shape.hub)) {
      const a = { number: hub.number, text: null, missing: false }
      const b = { number: other.number, text: null, missing: false }
      const r = rng()
      if (r < 0.7) add(b, a)
      if (r > 0.4) add(a, b)
    }
  }
  return shuffle(rng, flows)
}

const FIELD_SETS: ViewFieldKey[][] = [
  [],
  ['owner'],
  ['io'],
  ['external'],
  ['owner', 'io'],
  ['owner', 'external'],
  ['io', 'external'],
  ['owner', 'io', 'external'],
  ['expanded'],
  ['expanded', 'owner'],
  ['expanded', 'io'],
  ['expanded', 'io', 'external'],
  ['expanded', 'owner', 'io', 'external'],
]

interface Case {
  label: string
  shape: Shape
  seed: number
  tree: ProcessNode[]
  flows: Flow[]
  graph: ModelGraph
  layout: ModelLayout
}

const layoutOf = (tree: readonly ProcessNode[], flows: readonly Flow[]): ModelLayout =>
  buildModelLayout(buildModelGraph(tree, flows))

const CASES: Case[] = SHAPES.flatMap((shape) =>
  SEEDS.map((seed) => {
    const rng = mulberry32(seed * 7919 + shape.name.length)
    const tree = sizedTree(rng, shape.types, shape.processes)
    const flows = randomFlows(rng, tree, shape)
    const graph = buildModelGraph(tree, flows)
    return {
      label: `${shape.name}, зерно ${seed}`,
      shape,
      seed,
      tree,
      flows,
      graph,
      layout: buildModelLayout(graph),
    }
  }),
)

const forAll = (check: (c: Case) => void) => {
  for (const c of CASES) {
    try {
      check(c)
    } catch (error) {
      throw new Error(`${c.label}: ${(error as Error).message}`, { cause: error })
    }
  }
}

// ---------- геометрия ----------

interface Box {
  x: number
  y: number
  w: number
  h: number
}

interface Seg {
  x1: number
  y1: number
  x2: number
  y2: number
  /** сеть — номер узла-источника */
  net: string
  edge: string
}

const tipOf = (arrow: string): { x: number; y: number } => {
  const m = /^M(-?[\d.]+) (-?[\d.]+) /.exec(arrow)
  if (!m) throw new Error(`наконечник: ${arrow}`)
  return { x: Number(m[1]), y: Number(m[2]) }
}

/** Участки ребра: ломаная и ось наконечника (от основания до острия). */
function segmentsOf(layout: ModelLayout, withTip = true): Seg[] {
  return layout.edges.flatMap((e) => {
    const points = withTip ? [...e.points, tipOf(e.arrow)] : e.points
    return points.slice(1).map((p, i) => ({
      x1: Math.min(points[i].x, p.x),
      y1: Math.min(points[i].y, p.y),
      x2: Math.max(points[i].x, p.x),
      y2: Math.max(points[i].y, p.y),
      net: e.source,
      edge: e.id,
    }))
  })
}

/** Участок задевает прямоугольник (границы считаются). */
const touches = (s: Seg, b: Box) =>
  s.x1 <= b.x + b.w && s.x2 >= b.x && s.y1 <= b.y + b.h && s.y2 >= b.y

/** Участок проходит внутри прямоугольника. */
const enters = (s: Seg, b: Box) => s.x1 < b.x + b.w && s.x2 > b.x && s.y1 < b.y + b.h && s.y2 > b.y

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const inside = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h

const nodeMap = (layout: ModelLayout) => new Map(layout.nodes.map((n) => [n.number, n]))

const plainLayout = (layout: ModelLayout): unknown =>
  JSON.parse(
    JSON.stringify(layout, (key, value: unknown) =>
      key === 'process' ? (value as ProcessNode).number : value,
    ),
  )

const parentText = (parent: { code: string; name: string }) =>
  `в составе ${parent.code} — ${parent.name}`
/** Текст без пробелов: строки переноса сравниваются с исходным текстом. */
const squeeze = (text: string) => text.replace(/\s+/g, '')

/** Правила схемы «по связям» для одной раскладки — при любых переключателях. */
function checkLayout(
  layout: ModelLayout,
  graph: ModelGraph,
  fields: ReadonlySet<ViewFieldKey>,
): void {
  const nodes = nodeMap(layout)
  const canvas = { x: 0, y: 0, w: layout.width, h: layout.height }
  const segments = segmentsOf(layout)

  // узлы и рёбра — в порядке графа; узлы на холсте и не пересекаются
  expect(layout.nodes.map((n) => n.number)).toEqual(graph.nodes.map((n) => n.number))
  expect(layout.edges.map((e) => e.id)).toEqual(graph.edges.map((e) => e.id))
  layout.nodes.forEach((a, i) => {
    expect(inside(a, canvas)).toBe(true)
    expect(a.w).toBe(MODEL.colW)
    for (const b of layout.nodes.slice(i + 1))
      if (overlap(a, b)) throw new Error(`узлы ${a.number} и ${b.number} пересекаются`)
  })

  // колонки: одна x на колонку, слева направо; каждая колонка 0…cols−1 занята
  const colX = new Map<number, number>()
  for (const n of layout.nodes) {
    expect(colX.get(n.col) ?? n.x).toBe(n.x)
    colX.set(n.col, n.x)
  }
  expect([...colX.keys()].sort((a, b) => a - b)).toEqual(
    Array.from({ length: layout.cols }, (_, i) => i),
  )
  for (let c = 1; c < layout.cols; c++)
    expect(colX.get(c) ?? 0).toBeGreaterThanOrEqual((colX.get(c - 1) ?? 0) + MODEL.colW)
  // ячейка сетки — у одного узла
  expect(new Set(layout.nodes.map((n) => `${n.col}:${n.row}`)).size).toBe(layout.nodes.length)

  // предшественник левее последователя; обратное ребро — справа налево по коридору
  const back = new Map(graph.edges.map((e) => [e.id, e.back]))
  for (const e of layout.edges) {
    const from = nodes.get(e.source) as LModelNode
    const to = nodes.get(e.target) as LModelNode
    expect(e.back).toBe(back.get(e.id))
    if (!e.back) expect(from.x).toBeLessThan(to.x)
    else {
      expect(to.col).toBeLessThan(from.col)
      expect(e.points).toHaveLength(6)
    }
  }

  // стрелки: по коридорам, ортогонально, сквозь узлы не проходят
  for (const s of segments) {
    expect(s.x1 >= 0 && s.x2 <= canvas.w && s.y1 >= 0 && s.y2 <= canvas.h).toBe(true)
    const horizontal = s.y1 === s.y2 && s.x2 > s.x1
    const vertical = s.x1 === s.x2 && s.y2 > s.y1
    if (!horizontal && !vertical) throw new Error(`ребро ${s.edge}: косой или пустой участок`)
    const [source, target] = s.edge.split('>')
    for (const n of layout.nodes) {
      const own = n.number === source || n.number === target
      if (own ? enters(s, n) : touches(s, n))
        throw new Error(`ребро ${s.edge} проходит через узел ${n.number}`)
    }
  }
  for (const e of layout.edges) {
    const from = nodes.get(e.source) as LModelNode
    const to = nodes.get(e.target) as LModelNode
    // выход — середина правой стороны; вход — на левой стороне между углами
    expect(e.points[0]).toEqual({ x: from.x + from.w, y: from.y + from.h / 2 })
    const tip = tipOf(e.arrow)
    expect(tip.x).toBe(to.x)
    expect(tip.y).toBeGreaterThanOrEqual(to.y + EDGE.portPad)
    expect(tip.y).toBeLessThanOrEqual(to.y + to.h - EDGE.portPad)
    expect(e.points[e.points.length - 1]).toEqual({ x: tip.x - EDGE.arrowL, y: tip.y })
  }

  // участки разных сетей на одной прямой не накладываются и не соприкасаются
  const lines = new Map<string, Array<{ lo: number; hi: number; net: string }>>()
  for (const s of segments) {
    const horizontal = s.y1 === s.y2
    const key = horizontal ? `h${s.y1}` : `v${s.x1}`
    const item = horizontal
      ? { lo: s.x1, hi: s.x2, net: s.net }
      : { lo: s.y1, hi: s.y2, net: s.net }
    lines.set(key, [...(lines.get(key) ?? []), item])
  }
  for (const [key, items] of lines) {
    items.sort((a, b) => a.lo - b.lo)
    const reach = new Map<string, number>()
    for (const item of items) {
      for (const [net, hi] of reach)
        if (net !== item.net && hi >= item.lo)
          throw new Error(`линия ${key}: сети ${net} и ${item.net} накладываются`)
      reach.set(item.net, Math.max(reach.get(item.net) ?? -Infinity, item.hi))
    }
  }

  // порты входа: свой у каждого ребра, по ряду и колонке источника, центральный — соседу
  for (const to of layout.nodes) {
    const centre = to.y + to.h / 2
    const incoming = layout.edges
      .filter((e) => e.target === to.number)
      .map((e) => ({ from: nodes.get(e.source) as LModelNode, y: tipOf(e.arrow).y }))
    expect(new Set(incoming.map((p) => p.y)).size).toBe(incoming.length)
    for (const { from, y } of incoming)
      expect(y === centre).toBe(from.row === to.row && from.col === to.col - 1)
    const others = incoming.filter((p) => p.y !== centre).sort((a, b) => a.y - b.y)
    const order = others.map((p) => p.from.row * 1000 + p.from.col)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  }

  // точки ветвления: там, где сеть расходится на три стороны и больше, и только там
  const nets = new Map<string, Seg[]>()
  for (const s of segmentsOf(layout, false)) nets.set(s.net, [...(nets.get(s.net) ?? []), s])
  const ways = (segs: Seg[], p: { x: number; y: number }) => {
    const on = segs.filter((s) => s.x1 <= p.x && p.x <= s.x2 && s.y1 <= p.y && p.y <= s.y2)
    return [
      on.some((s) => s.x1 < p.x),
      on.some((s) => s.x2 > p.x),
      on.some((s) => s.y1 < p.y),
      on.some((s) => s.y2 > p.y),
    ].filter(Boolean).length
  }
  const keys = layout.junctions.map((p) => `${p.x}:${p.y}`)
  expect(new Set(keys).size).toBe(keys.length)
  const extra = new Map<string, number>()
  for (const p of layout.junctions) {
    const owners = [...nets].filter(([, segs]) => ways(segs, p) >= 3)
    if (owners.length !== 1) throw new Error(`точка ${p.x}:${p.y}: сетей ${owners.length}`)
    const [net, segs] = owners[0]
    extra.set(net, (extra.get(net) ?? 0) + ways(segs, p) - 2)
  }
  for (const net of nets.keys()) {
    const targets = layout.edges.filter((e) => e.source === net).length
    if ((extra.get(net) ?? 0) !== targets - 1)
      throw new Error(`сеть ${net}: ветвлений ${extra.get(net) ?? 0}, рёбер ${targets}`)
  }

  // высота узла — по его тексту и портам входа; центры узлов ряда — на одной линии
  const centres = new Map<number, Set<number>>()
  for (const n of layout.nodes) {
    const centre = n.y + n.h / 2
    centres.set(n.row, (centres.get(n.row) ?? new Set<number>()).add(centre))
    const count = (kind: string) => n.lines.filter((l) => l.kind === kind).length
    const text =
      MODEL.padY * 2 +
      MODEL.codeH +
      count('name') * MODEL.nameLh +
      count('parent') * MODEL.lineLh +
      (count('owner') > 0 ? MODEL.blockGap + count('owner') * MODEL.lineLh : 0) +
      count('section') * (MODEL.blockGap + MODEL.lineLh) +
      (count('io') + count('more') + count('blank')) * MODEL.lineLh
    const reach = Math.max(
      0,
      ...layout.edges
        .filter((e) => e.target === n.number)
        .map((e) => Math.abs(tipOf(e.arrow).y - centre)),
    )
    const ports = reach > 0 ? 2 * (reach + EDGE.portPad) : 0
    expect(n.h).toBe(2 * Math.ceil(Math.max(text, ports) / 2))
    expect(Number.isInteger(n.y)).toBe(true)
    n.lines.forEach((line, i) => {
      // текст — правее полосы цвета типа
      expect(line.x).toBe(n.x + MODEL.textX)
      expect(line.x).toBeGreaterThan(n.x + MODEL.stripeW)
      expect(line.y).toBeGreaterThanOrEqual(n.y + MODEL.padY + 12)
      expect(line.y).toBeLessThanOrEqual(n.y + n.h - MODEL.padY)
      if (i > 0) expect(line.y - n.lines[i - 1].y).toBeGreaterThanOrEqual(MODEL.lineLh)
    })

    // состав строк: код, название, «в составе …», владелец, «Входы», «Выходы»
    const graphNode = graph.nodes.find((g) => g.number === n.number)
    if (!graphNode) throw new Error(`нет узла графа ${n.number}`)
    expect(n.tone).toBe(graphNode.tone)
    // «в составе …» — у узла глубже уровня 2 (родитель уровня 2), у узла уровня 2 — нет
    expect(!!graphNode.parent).toBe(n.process.depth > 2)
    const expanded = fields.has('expanded')
    expect(count('name')).toBeGreaterThanOrEqual(1)
    expect(count('name')).toBeLessThanOrEqual(MODEL.nameLines)
    const expected: string[] = ['code', ...Array.from({ length: count('name') }, () => 'name')]
    // «в составе Д.3 — название» — код по карте родителя, до двух строк; длинная — с «…»
    if (graphNode.parent && expanded) {
      expect(count('parent')).toBeGreaterThanOrEqual(1)
      expect(count('parent')).toBeLessThanOrEqual(MODEL.parentLines)
      expected.push(...Array.from({ length: count('parent') }, () => 'parent'))
      const text = squeeze(
        n.lines
          .filter((l) => l.kind === 'parent')
          .map((l) => l.text)
          .join(''),
      )
      const full = squeeze(parentText(graphNode.parent))
      if (text.endsWith('…')) expect(full.startsWith(text.slice(0, -1))).toBe(true)
      else expect(text).toBe(full)
    } else expect(count('parent')).toBe(0)
    // сжатый вид — владелец всегда; расширенный — по галочке
    if (!expanded || fields.has('owner')) {
      expect(count('owner')).toBeGreaterThanOrEqual(1)
      expect(count('owner')).toBeLessThanOrEqual(MODEL.ownerLines)
      expected.push(...Array.from({ length: count('owner') }, () => 'owner'))
      const owner = n.lines.filter((l) => l.kind === 'owner')
      expect(owner[0].text.startsWith('Владелец: ')).toBe(true)
      if (!n.process.owner?.trim()) expect(owner.map((l) => l.text)).toEqual(['Владелец: —'])
    }
    if (expanded && fields.has('io')) {
      const visible = (item: ModelIoItem) => fields.has('external') || !item.external
      for (const [title, upper, lines] of [
        ['Входы', 'ВХОДЫ', inputLines(graphNode, visible)],
        ['Выходы', 'ВЫХОДЫ', outputLines(graphNode, visible)],
      ] as const) {
        const { names, blank } = lines
        if (names.length === 0 && blank === 0) expected.push(`section:${title}: —`)
        else {
          expected.push(`section:${upper} · ${names.length}`)
          for (const name of names.slice(0, MODEL.ioLines)) expected.push(`io:${name}`)
          if (names.length > MODEL.ioLines)
            expected.push(`more:ещё ${names.length - MODEL.ioLines}`)
          if (blank > 0) expected.push(`blank:Связи без содержания: ${blank}`)
        }
      }
      // выходы без передач — блок «Не используется» (спринт 43)
      const unused = graphNode.outputs.filter((o) => !o.used)
      if (unused.length > 0) {
        expected.push(`unused:${unused.length > 1 ? 'Не используются' : 'Не используется'}`)
        for (const o of unused.slice(0, MODEL.ioLines)) expected.push(`unused:${o.name}`)
        if (unused.length > MODEL.ioLines)
          expected.push(`more:ещё ${unused.length - MODEL.ioLines}`)
      }
    }
    const actual = n.lines.map((l) =>
      ['code', 'name', 'parent', 'owner'].includes(l.kind) ? l.kind : `${l.kind}:${l.text}`,
    )
    expect(actual).toHaveLength(expected.length)
    actual.forEach((line, i) => {
      // длинное название связи — одна строка с «…»
      if (line.endsWith('…')) expect(expected[i].startsWith(line.slice(0, -1))).toBe(true)
      else expect(line).toBe(expected[i])
    })
  }
  for (const set of centres.values()) expect(set.size).toBe(1)

  // первый вид — середина левой стороны верхнего узла колонки 0
  const first = layout.nodes.filter((n) => n.col === 0).sort((a, b) => a.row - b.row)[0]
  expect(layout.start).toEqual(first ? { x: first.x, y: first.y + first.h / 2 } : { x: 0, y: 0 })
}

// ---------- инварианты ----------

describe('схема «по связям»: инварианты раскладки на случайных графах', () => {
  it('набор случаев покрывает циклы, плотные и пустые схемы, хабы, вложенные узлы и компоненты', () => {
    expect(CASES.some((c) => c.layout.edges.some((e) => e.back))).toBe(true)
    expect(CASES.some((c) => c.layout.edges.length > 100)).toBe(true)
    expect(CASES.some((c) => c.layout.nodes.length === 0)).toBe(true)
    expect(CASES.some((c) => c.layout.edges.some((e) => e.count > 1))).toBe(true)
    expect(CASES.some((c) => c.layout.nodes.some((n) => n.process.depth === 4))).toBe(true)
    expect(CASES.some((c) => c.layout.cols >= 6)).toBe(true)
    // несколько компонент: узел без рёбер (только внешние связи или «разрывы»)
    expect(
      CASES.some((c) =>
        c.layout.nodes.some(
          (n) => !c.layout.edges.some((e) => e.source === n.number || e.target === n.number),
        ),
      ),
    ).toBe(true)
    // основной случай — 60 процессов и 120 связей
    const main = CASES.filter((c) => c.shape.processes === 60 && c.shape.flows === 120)
    expect(main.every((c) => flat(c.tree).filter((p) => p.depth >= 2).length === 60)).toBe(true)
    expect(main.every((c) => c.flows.length === 120)).toBe(true)
    // хаб: у узла не меньше десяти соседей
    const degree = (c: Case) => {
      const seen = new Map<string, Set<string>>()
      for (const e of c.layout.edges) {
        seen.set(e.source, (seen.get(e.source) ?? new Set()).add(e.target))
        seen.set(e.target, (seen.get(e.target) ?? new Set()).add(e.source))
      }
      return Math.max(0, ...[...seen.values()].map((s) => s.size))
    }
    expect(CASES.filter((c) => c.shape.hub).every((c) => degree(c) >= 10)).toBe(true)
  })

  for (const keys of FIELD_SETS) {
    const title = keys.length > 0 ? keys.join(' + ') : 'ничего не включено'
    it(`правила схемы при переключателях: ${title}`, () => {
      const fields = new Set(keys)
      forAll(({ graph, layout, seed }) => {
        // все сочетания — на каждом втором зерне: набор и так большой
        if (keys.length > 0 && seed % 2 === 0) return
        checkLayout(keys.length > 0 ? buildModelLayout(graph, { fields }) : layout, graph, fields)
      })
    })
  }

  it('без переключателей и с одними «Внешними сторонами» — одна и та же раскладка', () => {
    forAll(({ graph, layout }) => {
      expect(buildModelLayout(graph, {})).toEqual(layout)
      expect(buildModelLayout(graph, { fields: new Set() })).toEqual(layout)
      expect(buildModelLayout(graph, { fields: new Set(['external'] as const) })).toEqual(layout)
    })
  })

  it('переключатели меняют только высоту и текст узлов: колонки, ряды и рёбра — те же', () => {
    const place = (layout: ModelLayout) => layout.nodes.map((n) => [n.number, n.col, n.row])
    forAll(({ graph, layout, seed }) => {
      if (seed % 2 === 0) return
      // сжатый вид показывает владельца всегда, расширенный — по галочке: каждый вид растёт
      // от своей основы (без галочек)
      const bare = buildModelLayout(graph, { fields: new Set<ViewFieldKey>(['expanded']) })
      for (const keys of FIELD_SETS) {
        const base = keys.includes('expanded') ? bare : layout
        const other = buildModelLayout(graph, { fields: new Set(keys) })
        expect(place(other)).toEqual(place(layout))
        expect(other.edges.map((e) => [e.id, e.count, e.points.length])).toEqual(
          layout.edges.map((e) => [e.id, e.count, e.points.length]),
        )
        for (const n of other.nodes)
          expect(n.h).toBeGreaterThanOrEqual(base.nodes.find((b) => b.number === n.number)?.h ?? 0)
      }
    })
  })

  it('результат не зависит от порядка типов, процессов и связей на входе', () => {
    const mixed = (rng: Rng, nodes: readonly ProcessNode[]): ProcessNode[] =>
      shuffle(rng, nodes).map((p) => ({ ...p, children: mixed(rng, p.children) }))
    const fields = new Set<ViewFieldKey>(['owner', 'io', 'external', 'points'])
    forAll(({ tree, flows, layout, seed }) => {
      const rng = mulberry32(seed + 1000)
      const rich = plainLayout(buildModelLayout(buildModelGraph(tree, flows), { fields }))
      for (let round = 0; round < 2; round++) {
        expect(plainLayout(layoutOf(mixed(rng, tree), shuffle(rng, flows)))).toEqual(
          plainLayout(layout),
        )
        expect(
          plainLayout(
            buildModelLayout(buildModelGraph(mixed(rng, tree), shuffle(rng, flows)), { fields }),
          ),
        ).toEqual(rich)
      }
    })
  })

  it('раскладка ранжирует граф сама: флаги «обратное» на входе её не меняют', () => {
    forAll(({ graph, layout }) => {
      const flipped: ModelGraph = {
        ...graph,
        edges: graph.edges.map((e) => ({ ...e, back: !e.back })),
      }
      expect(buildModelLayout(flipped)).toEqual(layout)
    })
  })

  it('счётчик стрелки — у входа перед наконечником, только когда связей больше одной', () => {
    forAll(({ layout }) => {
      for (const e of layout.edges) {
        if (e.count === 1) expect(e.badge).toBeNull()
        else {
          const tip = tipOf(e.arrow)
          const before = e.points[e.points.length - 2]
          expect(e.badge?.text).toBe(String(e.count))
          expect(e.badge && e.badge.y + e.badge.h / 2).toBe(tip.y)
          expect(e.badge && e.badge.x).toBeGreaterThanOrEqual(before.x)
          expect(e.badge && e.badge.x + e.badge.w).toBeLessThanOrEqual(tip.x - EDGE.arrowL)
        }
      }
    })
  })
})

// ---------- точные случаи ----------

const TITLES: Record<string, string> = { '1': MANAGE, '2': CORE, '3': SUPPORT }

/** Дерево по номерам: `sort` — порядок в списке; названия типов — `TITLES`. */
function treeOf(numbers: string[]): ProcessNode[] {
  const byNumber = new Map(
    numbers.map((n, i) => [n, proc(n, TITLES[n] ?? `Синт-процесс ${n}`, { sort: i })]),
  )
  const roots: ProcessNode[] = []
  for (const p of byNumber.values()) {
    const parent = p.parent_number ? byNumber.get(p.parent_number) : undefined
    if (parent) parent.children.push(p)
    else roots.push(p)
  }
  return roots
}

const link = (id: number, source: string, target: string): Flow =>
  flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target })

const CHAIN = ['2', '2.1', '2.2', '2.3', '2.4', '2.5', '2.6']

function at(layout: ModelLayout, number: string): LModelNode {
  const node = layout.nodes.find((n) => n.number === number)
  if (!node) throw new Error(`нет узла ${number}`)
  return node
}

function edge(layout: ModelLayout, id: string) {
  const found = layout.edges.find((e) => e.id === id)
  if (!found) throw new Error(`нет ребра ${id}`)
  return found
}

describe('схема «по связям»: подсветка и трассировка не меняют раскладку', () => {
  it('раскладка до и после подсветки и трассировки одна и та же; граф не изменяется', () => {
    const fields = new Set<ViewFieldKey>(['owner', 'io', 'points'])
    forAll(({ graph, seed }) => {
      if (seed % 2 === 0) return
      const snapshot = JSON.stringify(graph)
      const before = buildModelLayout(graph, { fields })
      const highlights: Highlight[] = [
        { kind: 'owner', owner: { kind: 'text', text: 'Синт-Директор' } },
        { kind: 'direction', value: 'Синт-направление' },
        { kind: 'unit', value: 'Синт-подразделение' },
        { kind: 'processes', numbers: new Set(graph.nodes.slice(0, 5).map((n) => n.number)) },
        { kind: 'point', id: 1, numbers: new Set(graph.unlinked.map((p) => p.number)) },
        ...graph.nodes.slice(0, 3).flatMap((n) =>
          (['to', 'from', 'both'] as const).map((direction) => ({
            kind: 'trace' as const,
            start: n.number,
            direction,
            depth: 'all' as const,
          })),
        ),
      ]
      for (const highlight of highlights) highlightOf(graph, highlight)
      for (const n of graph.nodes) traceFrom(graph, n.number, { direction: 'both', depth: 'all' })
      expect(JSON.stringify(graph)).toBe(snapshot)
      expect(buildModelLayout(graph, { fields })).toEqual(before)
    })
  })

  it('раскладка не принимает подсветку: в параметрах — только переключатели', () => {
    const graph = buildModelGraph(treeOf(CHAIN), [link(1, '2.1', '2.2'), link(2, '2.2', '2.4')])
    const active = traceFrom(graph, '2.1', { direction: 'from', depth: 'all' })
    const base = buildModelLayout(graph)
    // @ts-expect-error подсветка — не параметр раскладки
    expect(buildModelLayout(graph, { highlight: active })).toEqual(base)
    // @ts-expect-error трассировка — не параметр раскладки
    expect(buildModelLayout(graph, { fields: new Set(), trace: active })).toEqual(base)
  })
})

describe('схема «по связям»: «Скрыть неактивные»', () => {
  /** Случайные условия и выбор на случаях со связями; граф без неактивных — раскладка заново. */
  const HIDDEN = CASES.filter((c) => c.flows.length > 0 && c.seed % 2 === 1).map((c) => {
    const rng = mulberry32(c.seed * 3919 + c.shape.name.length)
    const random = randomScenario(rng, flat(c.tree), c.flows)
    const activity = scenarioActivity(
      {
        processes: flat(c.tree),
        flows: random.flows,
        processConditions: random.processConditions,
        lookup: conditionLookup(random.conditions),
      },
      random.selection,
    )
    const graph = hideInactive(buildModelGraph(c.tree, random.flows), activity)
    return {
      label: c.label,
      full: buildModelGraph(c.tree, random.flows),
      activity,
      graph,
      layout: buildModelLayout(graph, { fields: new Set<ViewFieldKey>(['owner', 'io']) }),
    }
  })
  const forHidden = (check: (h: (typeof HIDDEN)[number]) => void) => {
    for (const h of HIDDEN) {
      try {
        check(h)
      } catch (error) {
        throw new Error(`${h.label}: ${(error as Error).message}`, { cause: error })
      }
    }
  }

  it('набор случаев покрывает скрытые узлы и стрелки', () => {
    expect(HIDDEN.some((h) => h.activity.inactiveProcesses.size > 0)).toBe(true)
    expect(HIDDEN.some((h) => h.activity.inactiveFlows.size > 0)).toBe(true)
    expect(HIDDEN.some((h) => h.graph.nodes.length < h.full.nodes.length)).toBe(true)
    expect(HIDDEN.some((h) => h.layout.edges.length > 20)).toBe(true)
  })

  it('на схеме нет неактивных узлов и связей; раскладка — по правилам схемы', () => {
    const fields = new Set<ViewFieldKey>(['owner', 'io'])
    forHidden(({ activity, graph, layout }) => {
      for (const n of layout.nodes) expect(activity.inactiveProcesses.has(n.number)).toBe(false)
      for (const e of layout.edges)
        for (const id of e.flowIds) expect(activity.inactiveFlows.has(id)).toBe(false)
      checkLayout(layout, graph, fields)
    })
  })

  it('раскладка пересчитана: та же, что у графа, построенного только по активным связям', () => {
    forHidden(({ graph, layout }) => {
      expect(buildModelLayout(graph, { fields: new Set<ViewFieldKey>(['owner', 'io']) })).toEqual(
        layout,
      )
      // обратные рёбра — по ранжированию оставшегося графа
      expect(layout.edges.map((e) => [e.id, e.back])).toEqual(
        graph.edges.map((e) => [e.id, e.back]),
      )
    })
  })
})

describe('полоса цвета типа', () => {
  it('путь у левого края по дуге скругления: ширина полосы, высота узла, без <clipPath>', () => {
    // скругление 10, полоса 6: правый край полосы — на дуге, на 0,83 ниже верха
    expect(stripePath(0, 0, 40, 10, 6)).toBe('M6 0.83 A10 10 0 0 0 0 10 V30 A10 10 0 0 0 6 39.17 Z')
    // полоса шириной в радиус — правый край в начале прямого участка верха
    expect(stripePath(1.5, 1.5, 11, 3.25, 3.25)).toBe(
      'M4.75 1.5 A3.25 3.25 0 0 0 1.5 4.75 V9.25 A3.25 3.25 0 0 0 4.75 12.5 Z',
    )
    // текст узла — правее полосы
    expect(MODEL.textX).toBeGreaterThan(MODEL.stripeW + 8)
  })
})

describe('схема «по связям»: размещение узлов', () => {
  it('цепочка — колонки по связям в одном ряду; прямая соседу в центральный порт', () => {
    const layout = layoutOf(treeOf(CHAIN), [link(1, '2.2', '2.3'), link(2, '2.1', '2.2')])
    expect(['2.1', '2.2', '2.3'].map((n) => [at(layout, n).col, at(layout, n).row])).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ])
    expect(layout.cols).toBe(3)
    // процессы без связей на схему не попадают
    expect(layout.nodes.map((n) => n.number)).toEqual(['2.1', '2.2', '2.3'])
    const a = at(layout, '2.1')
    const b = at(layout, '2.2')
    const centre = b.y + b.h / 2
    expect(edge(layout, '2.1>2.2').points).toEqual([
      { x: a.x + a.w, y: centre },
      { x: b.x - EDGE.arrowL, y: centre },
    ])
    expect(layout.start).toEqual({ x: a.x, y: a.y + a.h / 2 })
  })

  it('колонка — длина самой длинной цепочки предшественников', () => {
    // 2.1 → 2.2 → 2.3 → 2.4 и 2.1 → 2.4: 2.4 — в колонке 3, а не 1
    const layout = layoutOf(treeOf(CHAIN), [
      link(1, '2.1', '2.2'),
      link(2, '2.2', '2.3'),
      link(3, '2.3', '2.4'),
      link(4, '2.1', '2.4'),
    ])
    expect(['2.1', '2.2', '2.3', '2.4'].map((n) => at(layout, n).col)).toEqual([0, 1, 2, 3])
    // стрелка через колонки — по коридору над рядом, вход сверху
    const long = edge(layout, '2.1>2.4')
    expect(long.points).toHaveLength(6)
    expect(long.points[2].y).toBeLessThan(at(layout, '2.1').y)
    const d = at(layout, '2.4')
    expect(tipOf(long.arrow).y).toBe(d.y + d.h / 2 - EDGE.portStep)
  })

  it('цикл: обратное ребро — справа налево по коридору под рядом, в порт ниже центра', () => {
    const layout = layoutOf(treeOf(CHAIN), [
      link(1, '2.1', '2.2'),
      link(2, '2.2', '2.3'),
      link(3, '2.3', '2.1'),
    ])
    expect(['2.1', '2.2', '2.3'].map((n) => at(layout, n).col)).toEqual([0, 1, 2])
    const back = edge(layout, '2.3>2.1')
    expect(back.back).toBe(true)
    expect(layout.edges.filter((e) => e.back).map((e) => e.id)).toEqual(['2.3>2.1'])
    const a = at(layout, '2.1')
    const c = at(layout, '2.3')
    const p = back.points
    expect(p).toHaveLength(6)
    // ствол справа от 2.3 → коридор под рядом → коридор слева от 2.1 → порт
    expect(p[1].x).toBeGreaterThan(c.x + c.w)
    expect(p[2].y).toBeGreaterThan(a.y + a.h)
    expect(p[3].x).toBeLessThan(a.x)
    expect(p[3].x).toBeGreaterThanOrEqual(0)
    expect(tipOf(back.arrow)).toEqual({ x: a.x, y: a.y + a.h / 2 + EDGE.portStep })
    checkLayout(
      layout,
      buildModelGraph(treeOf(CHAIN), [
        link(1, '2.1', '2.2'),
        link(2, '2.2', '2.3'),
        link(3, '2.3', '2.1'),
      ]),
      new Set(),
    )
  })

  it('связи не поднимаются: 2.3.1 → 2.4.2 — два узла «в составе …», родители — не узлы', () => {
    const tree = treeOf(['2', '2.3', '2.3.1', '2.4', '2.4.2', '2.4.2.1'])
    tree[0].children[0].name = 'Синт-ПИР'
    tree[0].children[0].map_code = 'Д.3'
    tree[0].children[1].name =
      'Синт-получение разрешительной документации на строительство объектов недвижимости'
    const layout = buildModelLayout(
      buildModelGraph(tree, [link(1, '2.3.1', '2.4.2'), link(2, '2.4', '2.4.2.1')]),
      { fields: new Set<ViewFieldKey>(['expanded']) },
    )
    expect(layout.nodes.map((n) => n.number)).toEqual(['2.3.1', '2.4', '2.4.2', '2.4.2.1'])
    expect(layout.edges.map((e) => e.id)).toEqual(['2.3.1>2.4.2', '2.4>2.4.2.1'])
    const parent = (number: string) =>
      at(layout, number)
        .lines.filter((l) => l.kind === 'parent')
        .map((l) => l.text)
    // код родителя — по карте (`displayCode`), без кода — номер
    expect(parent('2.3.1')).toEqual(['в составе Д.3 — Синт-ПИР'])
    // родитель — уровня 2, а не ближайший; длинное название — две строки, вторая с «…»
    expect(parent('2.4.2.1')).toHaveLength(MODEL.parentLines)
    expect(parent('2.4.2.1')[0]).toMatch(/^в составе 2\.4 — /)
    expect(parent('2.4.2.1')[1]).toMatch(/…$/)
    expect(parent('2.4')).toEqual([])
    // строка «в составе …» — сразу под названием
    const kinds = at(layout, '2.3.1').lines.map((l) => l.kind)
    expect(kinds).toEqual(['code', 'name', 'parent'])
  })

  it('компоненты — друг под другом: большая сверху, равные — по наименьшему номеру', () => {
    const layout = layoutOf(treeOf(['1', '1.1', '1.2', ...CHAIN, '3', '3.1', '3.2']), [
      link(1, '3.1', '3.2'),
      link(2, '2.4', '2.5'),
      link(3, '2.5', '2.6'),
      link(4, '1.2', '1.1'),
      // только внешняя сторона: узел без рёбер — своя компонента
      flow(5, 'Синт-выход 5', { source_text: 'Синт-Подрядчик', target_number: '2.1' }),
    ])
    const bottom = (n: string) => at(layout, n).y + at(layout, n).h
    expect(at(layout, '2.4').row).toBe(0)
    expect(at(layout, '1.2').row).toBe(1)
    expect(at(layout, '3.1').row).toBe(2)
    expect(at(layout, '2.1')).toMatchObject({ col: 0, row: 3 })
    expect(bottom('2.4')).toBeLessThan(at(layout, '1.2').y)
    expect(bottom('1.2')).toBeLessThan(at(layout, '3.1').y)
    expect(bottom('3.1')).toBeLessThan(at(layout, '2.1').y)
    expect(layout.cols).toBe(3)
    // первый вид — верхний узел колонки 0
    const first = at(layout, '2.4')
    expect(layout.start).toEqual({ x: first.x, y: first.y + first.h / 2 })
  })

  it('цвет типа — тон узла: управление, основные, обеспечение', () => {
    const layout = layoutOf(treeOf(['1', '1.1', '2', '2.1', '3', '3.1']), [
      link(1, '1.1', '2.1'),
      link(2, '2.1', '3.1'),
    ])
    expect(['1.1', '2.1', '3.1'].map((n) => at(layout, n).tone)).toEqual([
      'manage',
      'core',
      'support',
    ])
  })

  it('легенда — цвета только тех типов, у процессов которых есть узлы, в порядке sort', () => {
    const tree = treeOf(['3', '3.1', '1', '1.1', '2', '2.1', '2.2'])
    const graph = buildModelGraph(tree, [link(1, '3.1', '2.1')])
    expect(graph.tones).toHaveLength(3)
    expect(legendBands(graph)).toEqual([
      { tone: 'support', label: SUPPORT },
      { tone: 'core', label: CORE },
    ])
    expect(legendBands(buildModelGraph(tree, []))).toEqual([])
  })

  it('пустой граф — пустая схема', () => {
    const empty = {
      width: 0,
      height: 0,
      cols: 0,
      start: { x: 0, y: 0 },
      nodes: [],
      edges: [],
      junctions: [],
    }
    expect(layoutOf([], [link(1, '1.1', '2.1')])).toEqual(empty)
    expect(layoutOf(treeOf(CHAIN), [])).toEqual(empty)
  })
})

describe('схема «по связям»: высота узла и счётчик', () => {
  it('узел с многими входами выше соседей; ряд — по нему, центры — на одной линии', () => {
    // 2.1 → 2.2 → 2.3 → 2.4, и к 2.3 — ещё из 2.1 и обратные из 2.4
    const layout = layoutOf(treeOf(CHAIN), [
      link(1, '2.1', '2.2'),
      link(2, '2.2', '2.3'),
      link(3, '2.3', '2.4'),
      link(4, '2.1', '2.3'),
      link(5, '2.4', '2.3'),
      link(6, '2.4', '2.2'),
    ])
    const hub = at(layout, '2.3')
    const text = MODEL.padY * 2 + MODEL.codeH + MODEL.nameLh
    const natural = 2 * Math.ceil(text / 2)
    expect(hub.h).toBeGreaterThanOrEqual(natural)
    const centre = hub.y + hub.h / 2
    for (const number of ['2.1', '2.2', '2.4']) {
      const node = at(layout, number)
      expect(node.y + node.h / 2).toBe(centre)
    }
  })

  it('счётчик больше 999 — «999+» и помещается перед наконечником', () => {
    const many = (count: number) =>
      layoutOf(
        treeOf(CHAIN),
        Array.from({ length: count }, (_, i) => link(i + 1, '2.1', '2.3')),
      )
    const big = edge(many(1000), '2.1>2.3')
    expect(big.count).toBe(1000)
    expect(big.badge?.text).toBe('999+')
    const tip = tipOf(big.arrow)
    expect(big.badge && big.badge.x + big.badge.w).toBe(tip.x - EDGE.arrowL - EDGE.badgeGap)
    expect(edge(many(999), '2.1>2.3').badge?.text).toBe('999')
  })
})

describe('схема «по связям»: текст узла', () => {
  it('название — до трёх строк; составное слово переносится по дефису, а не режется', () => {
    const tree = treeOf(['2', '2.1', '2.2'])
    tree[0].children[0].name = 'Административно-хозяйственное обеспечение'
    tree[0].children[1].name =
      'Планирование, организация и контроль выполнения строительно-монтажных работ на объектах'
    const layout = layoutOf(tree, [link(1, '2.1', '2.2')])
    const names = (number: string) =>
      at(layout, number)
        .lines.filter((l) => l.kind === 'name')
        .map((l) => l.text)
    expect(names('2.1')).toEqual(['Административно-', 'хозяйственное', 'обеспечение'])
    expect(names('2.2')).toHaveLength(3)
    expect(names('2.2')[2]).toMatch(/…$/)
    expect(names('2.2').join(' ')).not.toContain('​')
  })

  it('владелец с пометкой «[уточнить…]» — как в заголовке колонки карты процессов', () => {
    const tree = treeOf(['2', '2.1', '2.2', '2.3'])
    tree[0].children[0].owner = 'Синт-Директор [уточнить]'
    tree[0].children[1].owner = ' [уточнить владельца] '
    tree[0].children[2].owner = '  '
    const layout = buildModelLayout(
      buildModelGraph(tree, [link(1, '2.1', '2.2'), link(2, '2.2', '2.3')]),
      { fields: new Set<ViewFieldKey>(['owner']) },
    )
    const columns = buildMapLayout(tree).bands.flatMap((band) => band.columns)
    const plain = (lines: readonly string[]) => lines.join('').replace(/\s+/g, '')
    const owner = (number: string) =>
      plain(
        at(layout, number)
          .lines.filter((l) => l.kind === 'owner')
          .map((l) => l.text),
      )
    expect(owner('2.1')).toBe('Владелец:Синт-Директор[уточнить]')
    expect(owner('2.2')).toBe('Владелец:[уточнитьвладельца]')
    expect(owner('2.3')).toBe('Владелец:—')
    for (const number of ['2.1', '2.2', '2.3'])
      expect(owner(number)).toBe(
        plain(columns.find((c) => c.process.number === number)?.ownerLines ?? []),
      )
  })

  it('связь без названия между процессами — не строка «Без названия», а счётчик связей без содержания', () => {
    const tree = treeOf(['2', '2.1', '2.2'])
    const flows = [
      flow(1, '', { source_number: '2.1', target_number: '2.2' }),
      flow(2, 'Синт-выход', { source_number: '2.1', target_number: '2.2' }),
    ]
    const layout = buildModelLayout(buildModelGraph(tree, flows), {
      fields: new Set<ViewFieldKey>(['expanded', 'io']),
    })
    const io = (number: string) =>
      at(layout, number)
        .lines.filter((l) => l.kind === 'io' || l.kind === 'blank')
        .map((l) => l.text)
    expect(io('2.1')).toEqual(['→ Синт-выход', 'Связи без содержания: 1'])
    expect(io('2.2')).toEqual(['← Синт-выход', 'Связи без содержания: 1'])
  })
})

// ---------- вид узла: сжатый и расширенный (спринт 44) ----------

describe('схема «по связям»: вид узла', () => {
  const tree = treeOf(['2', '2.1', '2.2', '2.3', '2.3.1'])
  tree[0].children[0].owner = 'Синт-Директор'
  // узел без связей на схеме не показывается: недостающим узлам — вход от внешней стороны
  // (виден только с «Внешние стороны»)
  const graphOf = (flows: Flow[], outputs?: Output[]) => {
    const used = new Set(flows.flatMap((f) => [f.source_number, f.target_number]))
    const keep = ['2.1', '2.2', '2.3', '2.3.1']
      .filter((n) => !used.has(n))
      .map((n, i) =>
        flow(100 + i, 'Синт-служебная', { source_text: 'Синт-Контрагент', target_number: n }),
      )
    return buildModelGraph(tree, [...flows, ...keep], outputs ? { outputs } : {})
  }
  const lay = (flows: Flow[], keys: ViewFieldKey[], outputs?: Output[]) =>
    buildModelLayout(graphOf(flows, outputs), { fields: new Set(keys) })
  const texts = (layout: ModelLayout, number: string, ...kinds: string[]) =>
    at(layout, number)
      .lines.filter((l) => kinds.length === 0 || kinds.includes(l.kind))
      .map((l) => `${l.kind}|${l.text}`)

  it('compact view shows code, name and owner only', () => {
    const flows = [flow(1, 'Выписка ЕГРН', { source_number: '2.1', target_number: '2.3.1' })]
    const layout = lay(flows, ['io', 'owner'])
    expect(texts(layout, '2.3.1')).toEqual([
      'code|2.3.1',
      'name|Синт-процесс 2.3.1',
      'owner|Владелец: —',
    ])
    const kinds = new Set(layout.nodes.flatMap((n) => n.lines.map((l) => l.kind)))
    expect([...kinds].sort()).toEqual(['code', 'name', 'owner'])
  })

  it('compact view shows the owner even when the owner toggle is off', () => {
    const layout = lay([], [])
    expect(texts(layout, '2.1', 'owner')).toEqual(['owner|Владелец: Синт-Директор'])
    expect(texts(layout, '2.2', 'owner')).toEqual(['owner|Владелец: —'])
  })

  it('expanded view adds parent and chosen sections', () => {
    const flows = [flow(1, 'Выписка ЕГРН', { source_number: '2.1', target_number: '2.3.1' })]
    const layout = lay(flows, ['expanded', 'io'])
    expect(texts(layout, '2.3.1')).toEqual([
      'code|2.3.1',
      'name|Синт-процесс 2.3.1',
      'parent|в составе 2.3 — Синт-',
      'parent|процесс 2.3',
      'section|ВХОДЫ · 1',
      'io|← Выписка ЕГРН',
      'section|Выходы: —',
    ])
    // галочка «Владелец» выключена — строки владельца нет
    expect(texts(layout, '2.1', 'owner')).toEqual([])
    expect(texts(lay(flows, ['expanded', 'io', 'owner']), '2.1', 'owner')).toHaveLength(1)
  })

  it('unnamed external input reads from party', () => {
    const flows = [flow(1, '', { source_text: 'Покупатель', target_number: '2.2' })]
    expect(texts(lay(flows, ['expanded', 'io', 'external']), '2.2', 'section', 'io')).toEqual([
      'section|ВХОДЫ · 1',
      'io|← от Покупатель',
      'section|Выходы: —',
    ])
    // без «Внешние стороны» такой вход не показан
    expect(texts(lay(flows, ['expanded', 'io']), '2.2', 'io', 'blank')).toEqual([])
  })

  it('unnamed external output reads as the party', () => {
    const flows = [flow(1, '', { source_number: '2.2', target_text: 'Покупатель' })]
    expect(texts(lay(flows, ['expanded', 'io', 'external']), '2.2', 'io')).toEqual([
      'io|→ Покупатель',
    ])
  })

  it('unnamed process links collapse into one blank line', () => {
    const flows = [
      flow(1, 'Решение', { source_number: '2.1', target_number: '2.2' }),
      flow(2, '', { source_number: '2.1', target_number: '2.2' }),
      flow(3, '', { source_number: '2.1', target_number: '2.3' }),
      flow(4, '  ', { source_number: '2.1', target_number: '2.3.1' }),
    ]
    const out = texts(lay(flows, ['expanded', 'io']), '2.1', 'section', 'io', 'blank', 'more')
    expect(out).toEqual([
      'section|Входы: —',
      'section|ВЫХОДЫ · 1',
      'io|→ Решение',
      'blank|Связи без содержания: 3',
    ])
  })

  it('only blank links show zero count', () => {
    const flows = [
      flow(1, '', { source_number: '2.1', target_number: '2.2' }),
      flow(2, '', { source_number: '2.1', target_number: '2.3' }),
    ]
    const layout = lay(flows, ['expanded', 'io'])
    expect(texts(layout, '2.1', 'section', 'io', 'blank')).toEqual([
      'section|Входы: —',
      'section|ВЫХОДЫ · 0',
      'blank|Связи без содержания: 2',
    ])
    expect(texts(lay([], ['expanded', 'io']), '2.1', 'section', 'blank')).toEqual([
      'section|Входы: —',
      'section|Выходы: —',
    ])
  })

  it('section is capped at three lines with more link', () => {
    const flows = [1, 2, 3, 4, 5].map((id) =>
      flow(id, `Синт-вход ${id}`, { source_number: '2.1', target_number: '2.2', sort: id }),
    )
    const lines = at(lay(flows, ['expanded', 'io']), '2.2').lines
    const io = lines.filter((l) => l.kind === 'io')
    expect(io.map((l) => l.text)).toEqual(['← Синт-вход 1', '← Синт-вход 2', '← Синт-вход 3'])
    const more = lines.filter((l) => l.kind === 'more')
    expect(more).toHaveLength(1)
    expect(more[0]).toMatchObject({ text: 'ещё 2', section: 'inputs' })
    expect(lines.find((l) => l.kind === 'section')?.text).toBe('ВХОДЫ · 5')
    // «ещё» идёт сразу за третьей строкой
    expect(lines.indexOf(more[0])).toBe(lines.indexOf(io[2]) + 1)
    // у остальных строк раздела нет
    expect(lines.filter((l) => l.kind !== 'more').every((l) => l.section === undefined)).toBe(true)
  })

  it('unused block is capped at three lines with more link', () => {
    const outputs = [1, 2, 3, 4, 5].map((id) => output(id, '2.2', `Синт-выход ${id}`))
    const lines = at(lay([], ['expanded', 'io'], outputs), '2.2').lines
    const unused = lines.filter((l) => l.kind === 'unused')
    expect(unused.map((l) => l.text)).toEqual([
      'Не используются',
      'Синт-выход 1',
      'Синт-выход 2',
      'Синт-выход 3',
    ])
    expect(lines.filter((l) => l.kind === 'more')).toMatchObject([
      { text: 'ещё 2', section: 'unused' },
    ])
  })

  it('long names stay on one line', () => {
    const long = 'Д'.repeat(300)
    const flows = [
      flow(1, long, { source_number: '2.2', target_number: '2.3' }),
      flow(2, long, { source_number: '2.1', target_number: '2.2' }),
      flow(3, '', { source_number: '2.2', target_text: 'Ж'.repeat(300) }),
    ]
    const layout = lay(flows, ['expanded', 'io', 'external'])
    const node = at(layout, '2.2')
    const io = node.lines.filter((l) => l.kind === 'io')
    expect(io).toHaveLength(3)
    for (const line of io) {
      expect(line.text.endsWith('…')).toBe(true)
      expect(line.x + textWidth(line.text, line.size, line.bold)).toBeLessThanOrEqual(
        node.x + MODEL.colW - MODEL.padX,
      )
    }
  })

  it('name is bold body size and code has plate', () => {
    const node = at(lay([], []), '2.1')
    const name = node.lines.find((l) => l.kind === 'name')
    expect(name?.size).toBe(FS.body)
    expect(name?.bold).toBe(true)
    const code = node.lines.find((l) => l.kind === 'code')
    expect(node.plate.h).toBe(18)
    expect(node.plate.w).toBe(textWidth('2.1', FS.caption, true) + 12)
    expect(node.plate.x).toBe((code?.x ?? 0) - 6)
    expect(node.plate.y).toBeLessThan(code?.y ?? 0)
    expect(node.plate.y + node.plate.h).toBeGreaterThanOrEqual(code?.y ?? 0)
  })
})

describe('схема «по связям»: скорость', () => {
  it('300 процессов и 1000 связей: граф и раскладка быстрее 500 мс', () => {
    const rng = mulberry32(42)
    const tree = sizedTree(rng, [MANAGE, CORE, SUPPORT], 297)
    const all = flat(tree).filter((p) => p.depth >= 2)
    const flows = Array.from({ length: 1000 }, (_, i) => {
      const source = pick(rng, all).number
      let target = pick(rng, all).number
      while (impossible(source, target)) target = pick(rng, all).number
      return link(i + 1, source, target)
    })
    expect(flat(tree)).toHaveLength(300)

    const started = performance.now()
    const layout = layoutOf(tree, flows)
    const ms = performance.now() - started
    console.log(
      `раскладка «по связям»: 300 процессов, 1000 связей, ${layout.nodes.length} узлов, ${layout.edges.length} рёбер — ${ms.toFixed(1)} мс`,
    )
    expect(layout.nodes.length).toBeGreaterThan(250)
    expect(layout.edges.length).toBeGreaterThan(800)
    expect(ms).toBeLessThan(500)
  })
})
