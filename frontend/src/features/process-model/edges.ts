import { FS, textWidth } from '../orgchart/text'
import type { ModelEdge } from './graph'

/**
 * Стрелки схемы процессной модели (спринт 36, ADR-26): порты, ортогональные маршруты по
 * коридорам сетки, дорожки, наконечники и счётчики. Сеть — все рёбра из одного узла: общий ствол
 * в коридоре справа от узла и по одной дорожке в каждом коридоре, куда сеть заходит.
 *
 * Порядок расчёта (ширина коридора зависит от числа дорожек):
 * `planRoutes` — порты, вид маршрута и дорожки горизонтальных коридоров (по номерам колонок);
 * после этого известны все координаты Y → `packTrunks` — дорожки вертикальных коридоров;
 * после этого известны координаты X → `traceEdges` — ломаные.
 */

export const EDGE = {
  /** шаг дорожек в коридоре */
  step: 10,
  /** просвет между участками разных сетей на одной дорожке вертикального коридора */
  clear: 20,
  /** шаг портов на левой стороне узла */
  portStep: 14,
  /** от крайнего порта до угла узла */
  portPad: 8,
  /** портов на половине левой стороны, пока входов не больше двух таких половин */
  halfPorts: 4,
  /** вертикальный коридор: от узла слева до первой дорожки */
  exitPad: 12,
  /** вертикальный коридор: от последней дорожки до узла справа — счётчик и наконечник */
  entryPad: 46,
  /** горизонтальный коридор: от ряда до крайней дорожки */
  hPad: 12,
  arrowL: 8,
  arrowW: 8,
  badgeH: 12,
  /** поля счётчика по горизонтали */
  badgePad: 4,
  /** от счётчика до наконечника */
  badgeGap: 4,
  /** наибольшее число на счётчике; больше — «999+» */
  badgeMax: 999,
  /** радиус точки ветвления */
  dotR: 3,
} as const

export interface Point {
  x: number
  y: number
}

/** Узел в сетке: колонка и сквозной номер ряда (сверху вниз). */
export interface Cell {
  number: string
  col: number
  row: number
}

/**
 * `straight` — сосед в том же ряду и следующей колонке: прямая в центральный порт;
 * `direct` — следующая колонка, другой ряд: ствол сразу приводит к порту;
 * `corridor` — через горизонтальный коридор.
 */
export type RouteKind = 'straight' | 'direct' | 'corridor'

export interface Route {
  edge: ModelEdge
  from: Cell
  to: Cell
  kind: RouteKind
  /** горизонтальный коридор (коридор `h` — над рядом `h`); нужен только `corridor` */
  h: number
  /** порт входа: смещение от середины левой стороны в шагах портов, 0 — центральный */
  slot: number
}

export interface RoutePlan {
  routes: Route[]
  /** узел → портов на половине левой стороны (для высоты узла) */
  half: Map<string, number>
  /** «коридор|источник» → дорожка сети в горизонтальном коридоре */
  hTrack: Map<string, number>
  /** число дорожек горизонтальных коридоров (рядов + 1) */
  hTracks: number[]
}

export interface TrunkPlan {
  /** «коридор|источник» → дорожка сети в вертикальном коридоре */
  vTrack: Map<string, number>
  /** число дорожек вертикальных коридоров (колонок + 1) */
  vTracks: number[]
}

/** Координаты сетки по вертикали: верх рядов и горизонтальных коридоров. */
export interface GridY {
  rowY: number[]
  rowH: number[]
  hY: number[]
}

export interface Grid extends GridY {
  colW: number
  /** левый край колонок */
  colX: number[]
  /** левый край вертикальных коридоров (коридор `c` — слева от колонки `c`) */
  vX: number[]
}

export interface LBadge {
  x: number
  y: number
  w: number
  h: number
  text: string
}

export interface LModelEdge extends ModelEdge {
  /** ломаная от правой стороны источника до основания наконечника */
  points: Point[]
  /** та же ломаная — атрибут `d` */
  path: string
  /** наконечник — закрашенный треугольник, атрибут `d`; остриё — на левой стороне получателя */
  arrow: string
  /** счётчик связей у входа (если связей больше одной) */
  badge: LBadge | null
}

/** Ширина вертикального коридора по числу дорожек. */
export const corridorW = (tracks: number): number =>
  EDGE.exitPad + Math.max(0, tracks - 1) * EDGE.step + EDGE.entryPad

/** Высота горизонтального коридора по числу дорожек. */
export const corridorH = (tracks: number): number =>
  EDGE.hPad * 2 + Math.max(0, tracks - 1) * EDGE.step

/** Наименьшая высота узла, на левой стороне которого по `half` портов выше и ниже центра. */
export const portsHeight = (half: number): number => 2 * (half * EDGE.portStep + EDGE.portPad)

/** Горизонтальный коридор ребра: под рядом источника — вниз и назад, над рядом — вверх и вперёд. */
function corridorOf(from: Cell, to: Cell): number {
  if (to.row > from.row) return from.row + 1
  if (to.row < from.row) return from.row
  return to.col > from.col ? from.row : from.row + 1
}

interface Span {
  key: string
  lo: number
  hi: number
  /** ряд и колонка источника — порядок при равных интервалах */
  row: number
  col: number
}

/** Интервал сети в коридоре — оболочка всех её участков там. */
function hull(spans: Map<string, Span>[], corridor: number, from: Cell, values: number[]): void {
  const key = `${corridor}|${from.number}`
  const span = spans[corridor].get(key)
  if (span) {
    span.lo = Math.min(span.lo, ...values)
    span.hi = Math.max(span.hi, ...values)
  } else {
    spans[corridor].set(key, {
      key,
      lo: Math.min(...values),
      hi: Math.max(...values),
      row: from.row,
      col: from.col,
    })
  }
}

/**
 * Жадная упаковка интервалов коридора: по началу интервала, каждый — на первую дорожку, где до
 * предыдущего интервала не меньше `gap`. Возвращает число дорожек.
 */
function pack(spans: Iterable<Span>, gap: number, track: Map<string, number>): number {
  const ends: number[] = []
  const sorted = [...spans].sort(
    (a, b) => a.lo - b.lo || a.hi - b.hi || a.row - b.row || a.col - b.col,
  )
  for (const span of sorted) {
    let t = ends.findIndex((end) => end + gap <= span.lo)
    if (t < 0) t = ends.length
    ends[t] = span.hi
    track.set(span.key, t)
  }
  return ends.length
}

/**
 * Порты, вид маршрутов и дорожки горизонтальных коридоров. `rows` — число рядов сетки.
 *
 * Порты входа: рёбра (кроме прямого от соседа слева) — по ряду и колонке источника сверху вниз;
 * пришедшие сверху занимают порты выше центра, остальные — ниже; на половине — не больше
 * `EDGE.halfPorts` портов, лишние переходят на другую половину (порядок сохраняется); когда
 * входов больше двух таких половин, они делятся поровну.
 *
 * Сети в горизонтальном коридоре разводятся с запасом: интервал — номера вертикальных коридоров
 * от ствола до самого дальнего получателя; сети с общим вертикальным коридором — на разных
 * дорожках.
 */
export function planRoutes(
  cells: ReadonlyMap<string, Cell>,
  edges: readonly ModelEdge[],
  rows: number,
): RoutePlan {
  const routes: Route[] = []
  const incoming = new Map<string, Route[]>()
  for (const edge of edges) {
    const from = cells.get(edge.source)
    const to = cells.get(edge.target)
    if (!from || !to) continue
    const next = to.col === from.col + 1
    const kind: RouteKind = !next ? 'corridor' : to.row === from.row ? 'straight' : 'direct'
    const route: Route = { edge, from, to, kind, h: corridorOf(from, to), slot: 0 }
    routes.push(route)
    if (kind !== 'straight') incoming.set(to.number, [...(incoming.get(to.number) ?? []), route])
  }

  const half = new Map<string, number>()
  for (const [number, list] of incoming) {
    const to = list[0].to
    list.sort((a, b) => a.from.row - b.from.row || a.from.col - b.from.col)
    const above = list.filter(
      ({ from }) => from.row < to.row || (from.row === to.row && from.col < to.col),
    ).length
    const cap = Math.max(EDGE.halfPorts, Math.ceil(list.length / 2))
    const up = Math.min(Math.max(above, list.length - cap), cap)
    list.forEach((route, i) => {
      route.slot = i < up ? i - up : i - up + 1
    })
    half.set(number, Math.max(up, list.length - up))
  }

  const spans = Array.from({ length: rows + 1 }, () => new Map<string, Span>())
  for (const r of routes) {
    if (r.kind === 'corridor') hull(spans, r.h, r.from, [r.from.col + 1, r.to.col])
  }
  const hTrack = new Map<string, number>()
  const hTracks = spans.map((corridor) => pack(corridor.values(), 1, hTrack))
  return { routes, half, hTrack, hTracks }
}

const centreY = (grid: GridY, row: number): number => grid.rowY[row] + grid.rowH[row] / 2

const portY = (grid: GridY, r: Route): number => centreY(grid, r.to.row) + r.slot * EDGE.portStep

const trackY = (plan: RoutePlan, grid: GridY, r: Route): number =>
  grid.hY[r.h] + EDGE.hPad + (plan.hTrack.get(`${r.h}|${r.from.number}`) ?? 0) * EDGE.step

/**
 * Дорожки вертикальных коридоров (`cols` — число колонок): интервал сети — от самой верхней до
 * самой нижней её точки в коридоре, в пикселях.
 */
export function packTrunks(plan: RoutePlan, grid: GridY, cols: number): TrunkPlan {
  const spans = Array.from({ length: cols + 1 }, () => new Map<string, Span>())
  for (const r of plan.routes) {
    if (r.kind === 'straight') continue
    const sy = centreY(grid, r.from.row)
    const ty = portY(grid, r)
    if (r.kind === 'direct') hull(spans, r.from.col + 1, r.from, [sy, ty])
    else {
      const hy = trackY(plan, grid, r)
      hull(spans, r.from.col + 1, r.from, [sy, hy])
      hull(spans, r.to.col, r.from, [hy, ty])
    }
  }
  const vTrack = new Map<string, number>()
  const vTracks = spans.map((corridor) => pack(corridor.values(), EDGE.clear, vTrack))
  return { vTrack, vTracks }
}

const pathOf = (points: readonly Point[]): string =>
  points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ')

/** Ломаные, наконечники и счётчики по готовой сетке. */
export function traceEdges(plan: RoutePlan, trunks: TrunkPlan, grid: Grid): LModelEdge[] {
  const trackX = (corridor: number, source: string): number =>
    grid.vX[corridor] + EDGE.exitPad + (trunks.vTrack.get(`${corridor}|${source}`) ?? 0) * EDGE.step

  return plan.routes.map((r) => {
    const sx = grid.colX[r.from.col] + grid.colW
    const sy = centreY(grid, r.from.row)
    const tx = grid.colX[r.to.col]
    const ty = portY(grid, r)
    const points: Point[] = [{ x: sx, y: sy }]
    if (r.kind !== 'straight') {
      const trunk = trackX(r.from.col + 1, r.from.number)
      points.push({ x: trunk, y: sy })
      if (r.kind === 'corridor') {
        const hy = trackY(plan, grid, r)
        const entry = trackX(r.to.col, r.from.number)
        points.push({ x: trunk, y: hy }, { x: entry, y: hy }, { x: entry, y: ty })
      } else {
        points.push({ x: trunk, y: ty })
      }
    }
    const base = tx - EDGE.arrowL
    points.push({ x: base, y: ty })

    let badge: LBadge | null = null
    if (r.edge.count > 1) {
      const text = r.edge.count > EDGE.badgeMax ? `${EDGE.badgeMax}+` : String(r.edge.count)
      const w = Math.max(EDGE.badgeH, Math.ceil(textWidth(text, FS.label)) + EDGE.badgePad * 2)
      badge = { x: base - EDGE.badgeGap - w, y: ty - EDGE.badgeH / 2, w, h: EDGE.badgeH, text }
    }
    return {
      ...r.edge,
      points,
      path: pathOf(points),
      arrow: `M${tx} ${ty} L${base} ${ty - EDGE.arrowW / 2} L${base} ${ty + EDGE.arrowW / 2} Z`,
      badge,
    }
  })
}

/**
 * Точки ветвления: места, где участки одной сети расходятся на три стороны и больше, — так
 * ответвление от ствола или шины отличается от пересечения двух сетей. Порядок — по сетям
 * (как рёбра), внутри сети — слева направо и сверху вниз.
 */
export function junctionsOf(edges: readonly LModelEdge[]): Point[] {
  const nets = new Map<string, LModelEdge[]>()
  for (const e of edges) nets.set(e.source, [...(nets.get(e.source) ?? []), e])
  const out: Point[] = []
  for (const net of nets.values()) {
    if (net.length < 2) continue
    const corners = new Map<string, Point>()
    const segments = new Map<string, [Point, Point]>()
    for (const e of net) {
      e.points.forEach((p, i) => {
        corners.set(`${p.x}:${p.y}`, p)
        if (i > 0) {
          const q = e.points[i - 1]
          segments.set(`${q.x}:${q.y}:${p.x}:${p.y}`, [q, p])
        }
      })
    }
    const found: Point[] = []
    for (const p of corners.values()) {
      // стороны, в которые сеть уходит из точки: влево, вправо, вверх, вниз
      const ways = [false, false, false, false]
      for (const [a, b] of segments.values()) {
        if (a.y === b.y && a.y === p.y) {
          if (Math.min(a.x, b.x) < p.x && p.x <= Math.max(a.x, b.x)) ways[0] = true
          if (Math.min(a.x, b.x) <= p.x && p.x < Math.max(a.x, b.x)) ways[1] = true
        } else if (a.x === b.x && a.x === p.x) {
          if (Math.min(a.y, b.y) < p.y && p.y <= Math.max(a.y, b.y)) ways[2] = true
          if (Math.min(a.y, b.y) <= p.y && p.y < Math.max(a.y, b.y)) ways[3] = true
        }
      }
      if (ways.filter(Boolean).length >= 3) found.push(p)
    }
    out.push(...found.sort((a, b) => a.x - b.x || a.y - b.y))
  }
  return out
}
