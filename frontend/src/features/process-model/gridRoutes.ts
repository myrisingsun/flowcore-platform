import type { GridSpan } from './gridLayout'

/**
 * Прокладка линий вида «Этапы и гейты» (спринт 59, ADR-47): чистая функция без DOM. Линии идут
 * только по горизонтали и вертикали: вертикально — по каналам (промежутки между столбцами) и пустым
 * ячейкам, горизонтально — по коридорам (промежутки между линиями карточек).
 *
 * Проход под карточкой — только вертикально по каналу и только там, где карточки линии закрывают
 * все каналы и ячейки на пути; путь — столбцы от выхода источника до входа приёмника. Число
 * проходов у линии — наименьшее, затем — изломы и длина.
 */

/** Карточка в сетке: `line` — сквозной номер линии карточек сверху вниз. */
export interface RouteCard extends GridSpan {
  id: string
  line: number
}

export interface RouteGeometry {
  /** x границ этапов слева направо: на одну больше, чем столбцов */
  bounds: readonly number[]
  /** от границы этапа до края карточки */
  gutter: number
  /** верх и низ линий карточек */
  lines: readonly { top: number; bottom: number }[]
  /** нижний край сетки */
  bottom: number
}

export interface RouteLink {
  id: string
  /** id карточек */
  source: string
  target: string
  /** линии одной сети (один источник и один цвет) выходят общим стволом */
  net: string
  /** размер метки у линии; нет — метки нет */
  tag?: { w: number; h: number }
}

export interface Point {
  x: number
  y: number
}

export interface Box extends Point {
  w: number
  h: number
}

export interface Route {
  id: string
  /** ломаная от края источника до края приёмника */
  points: Point[]
  /** проходы под карточками: линия карточек, карточка, x */
  passes: { line: number; card: string; x: number }[]
  /** место метки: не на карточке и не на другой метке */
  tag: Box | null
}

export const ROUTE = {
  /** шаг линий в канале и коридоре; меньше `minStep` — линии сходятся в общий ствол */
  step: 5,
  minStep: 3,
  /** шаг линий у нижнего и верхнего края карточки */
  edgeStep: 10,
  /** шаг и разброс линий у бокового края карточки */
  portStep: 9,
  portSpread: 44,
  /** от карточки слева до первой линии канала; от последней до карточки справа — стрелка */
  before: 3,
  arrow: 9,
  /** у границы этапа линий нет: там пунктир гейта */
  middle: 2,
  /** от карточек до линий коридора */
  pad: 4,
} as const

/** Проход под карточкой дороже любого обхода; излом — как такая длина; занятый канал — чуть дороже. */
const PASS = 1e6
const BEND = 40
const BUSY = 8

/** Отрезок линии в канале, ячейке или коридоре; `lo`–`hi` — в условных единицах вдоль отрезка. */
interface Seg {
  net: string
  lo: number
  hi: number
  /** место среди соседних: меньше — левее или выше */
  key: number
  at: number
}

interface Plan {
  link: RouteLink
  source: RouteCard
  target: RouteCard
  /** выход и вход — у боковых краёв; иначе — у нижнего или верхнего */
  side: boolean
  /** каналы и ячейки по пути: чётный номер — граница этапа, нечётный — середина столбца */
  slots: number[]
  corridors: number[]
  verts: Seg[]
  hors: Seg[]
}

/** Полоса, где можно вести линии. */
type Range = readonly [from: number, to: number]

const roomIn = ([from, to]: Range) => Math.floor(Math.max(0, to - from) / ROUTE.minStep) + 1

/** Места в полосе: посередине, с шагом `step` или теснее. */
function spotsIn([from, to]: Range, count: number, step: number) {
  const gap = count > 1 ? Math.min(step, Math.max(0, to - from) / (count - 1)) : step
  const start = (from + to - gap * (count - 1)) / 2
  return { gap, at: Array.from({ length: count }, (_, i) => start + gap * i) }
}

/** Места для `count` линий: в одной полосе или в двух — поделены так, чтобы стоять просторнее. */
function spotsOf(ranges: readonly Range[], count: number, step: number): number[] {
  const [left, right] = ranges
  if (!right) return spotsIn(left, Math.min(count, roomIn(left)), step).at
  const total = Math.min(count, roomIn(left) + roomIn(right))
  let best: { gap: number; at: number[] } | null = null
  for (let n = Math.min(total, roomIn(left)); total - n <= roomIn(right) && n > 0; n--) {
    const [a, b] = [spotsIn(left, n, step), spotsIn(right, total - n, step)]
    const gap = Math.min(a.gap, b.gap)
    if (!best || gap > best.gap) best = { gap, at: [...a.at, ...b.at] }
  }
  return best!.at
}

/**
 * Отрезки одного канала или коридора — по местам: пересекающиеся вдоль — рядом, разные сети не
 * сливаются. Мест не хватает — соседние сходятся в общий ствол.
 */
function pack(segs: readonly Seg[], ranges: readonly Range[], step: number): void {
  const blocks: { net: string; lo: number; hi: number; segs: Seg[]; lane: number }[] = []
  const latest = new Map<string, (typeof blocks)[number]>()
  for (const seg of [...segs].sort((a, b) => a.lo - b.lo || a.hi - b.hi)) {
    const own = latest.get(seg.net)
    if (own && own.hi >= seg.lo) {
      own.hi = Math.max(own.hi, seg.hi)
      own.segs.push(seg)
    } else {
      const block = { net: seg.net, lo: seg.lo, hi: seg.hi, segs: [seg], lane: 0 }
      latest.set(seg.net, block)
      blocks.push(block)
    }
  }
  const place = (group: typeof blocks, count: number) => {
    const own: Seg[][] = Array.from({ length: count }, () => [])
    for (const block of group) own[block.lane].push(...block.segs)
    const lanes = own
      .map((list) => ({ own: list, key: list.reduce((sum, s) => sum + s.key, 0) / list.length }))
      .sort((a, b) => a.key - b.key)
    const spots = spotsOf(ranges, count, step)
    lanes.forEach(({ own }, i) => {
      for (const seg of own) seg.at = spots[Math.floor((i * spots.length) / count)]
    })
  }
  // связанные перекрытием отрезки делят место между собой: одиночный стоит посередине
  let group: typeof blocks = []
  let ends: number[] = []
  let reach = -Infinity
  for (const block of blocks.sort((a, b) => a.lo - b.lo)) {
    if (block.lo > reach && group.length > 0) {
      place(group, ends.length)
      group = []
      ends = []
    }
    const free = ends.findIndex((end) => end < block.lo)
    block.lane = free >= 0 ? free : ends.length
    ends[block.lane] = block.hi
    reach = Math.max(reach, block.hi)
    group.push(block)
  }
  if (group.length > 0) place(group, ends.length)
}

const byKey = <T>(items: readonly T[], keyOf: (item: T) => string | number) => {
  const out = new Map<string | number, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const own = out.get(key)
    if (own) own.push(item)
    else out.set(key, [item])
  }
  return out
}

export function routeLinks(
  cards: readonly RouteCard[],
  links: readonly RouteLink[],
  geometry: RouteGeometry,
): Route[] {
  const { bounds, gutter, lines, bottom } = geometry
  const columns = bounds.length - 1
  const slots = 2 * columns + 1
  const byId = new Map(cards.map((c) => [c.id, c]))
  const xOf = (slot: number) =>
    slot % 2 === 0 ? bounds[slot / 2] : (bounds[(slot - 1) / 2] + bounds[(slot + 1) / 2]) / 2

  /** карточка, закрывающая канал или ячейку линии */
  const cover: (RouteCard | undefined)[][] = lines.map(() => Array.from({ length: slots }))
  for (const c of cards)
    for (let slot = 2 * c.from + 1; slot <= 2 * c.to + 1; slot++) cover[c.line][slot] = c
  /** линий в канале или ячейке у этой линии карточек */
  const used = lines.map(() => new Uint16Array(slots))
  const usedCorridor = new Uint16Array(lines.length + 1)

  // каналы — только между столбцами: поля сетки слева и справа промежутком не считаются
  const first = columns > 1 ? 2 : 1
  const last = columns > 1 ? slots - 3 : slots - 1

  // ---------- путь ----------

  /**
   * Каналы и ячейки, по которым линия пересекает линии карточек `crossed`, — с наименьшей ценой.
   * Первый элемент — выход, последний — вход.
   */
  function walk(
    crossed: readonly number[],
    starts: ReadonlyMap<number, number>,
    ends: ReadonlyMap<number, number>,
    lo: number,
    hi: number,
  ): number[] {
    const size = hi - lo + 1
    const x = Array.from({ length: size }, (_, i) => xOf(lo + i))
    let cost = Array.from({ length: size }, (_, i) => starts.get(lo + i) ?? Infinity)
    const from: number[][] = []
    /** цена с горизонтальным переходом: лучший сосед слева и справа — двумя проходами */
    const move = () => {
      const next = [...cost]
      const source = Array.from({ length: size }, (_, i) => i)
      for (const step of [1, -1]) {
        let best = Infinity
        let at = -1
        for (let i = step > 0 ? 0 : size - 1; i >= 0 && i < size; i += step) {
          if (at >= 0) {
            const price = best + BEND + Math.abs(x[i] - x[at])
            if (price < next[i]) {
              next[i] = price
              source[i] = at
            }
          }
          if (at < 0 || cost[i] < best + Math.abs(x[i] - x[at])) {
            best = cost[i]
            at = i
          }
        }
      }
      from.push(source)
      cost = next
    }
    for (const line of crossed) {
      move()
      for (let i = 0; i < size; i++) {
        const slot = lo + i
        const card = cover[line][slot]
        cost[i] += BUSY * used[line][slot] + (!card ? 0 : slot % 2 === 1 ? Infinity : PASS)
      }
    }
    move()
    let end = -1
    let price = Infinity
    for (const [slot, extra] of ends)
      if (cost[slot - lo] + extra < price) {
        price = cost[slot - lo] + extra
        end = slot - lo
      }
    const path = [end]
    for (let i = from.length - 1; i >= 0; i--) path.unshift(from[i][path[0]])
    return path.map((i) => i + lo)
  }

  const cells = (span: GridSpan, prefer: number) => {
    const out = new Map<number, number>()
    for (let c = span.from; c <= span.to; c++) out.set(2 * c + 1, Math.abs(prefer - c))
    return out
  }

  function plan(link: RouteLink): Plan | null {
    const source = byId.get(link.source)
    const target = byId.get(link.target)
    if (!source || !target || source === target) return null
    const s = source.line
    const t = target.line
    const side = target.from > source.to
    const exit = 2 * (source.to + 1)
    const enter = 2 * target.from
    const base = { link, source, target, side, verts: [], hors: [] }
    if (s === t && side && cover[s].slice(exit, enter + 1).every((c) => !c))
      return { ...base, slots: [], corridors: [] }

    let starts: Map<number, number>
    let ends: Map<number, number>
    let lo: number
    let hi: number
    if (side) {
      starts = new Map([[exit, 0]])
      ends = new Map([[enter, 0]])
      lo = exit
      hi = enter
    } else {
      const common = {
        from: Math.max(source.from, target.from),
        to: Math.min(source.to, target.to),
      }
      if (common.from <= common.to) {
        starts = cells(common, common.to)
        ends = cells(common, common.to)
        lo = Math.max(first, 2 * common.from)
        hi = Math.min(last, 2 * common.to + 2)
        // крайний столбец: канал — только с одной стороны
        lo = Math.min(lo, 2 * common.from + 1)
        hi = Math.max(hi, 2 * common.to + 1)
      } else {
        // приёмник закончился раньше начала источника: линия идёт назад
        starts = cells({ from: source.from, to: source.from }, source.from)
        ends = cells({ from: target.to, to: target.to }, target.to)
        lo = 2 * target.to + 1
        hi = 2 * source.from + 1
      }
    }
    if (s === t) {
      // на той же линии, но между карточками стоят другие: по соседнему коридору
      const [a] = starts.keys()
      const [b] = ends.keys()
      const below = s + 1 === lines.length ? 1 : 0
      const above = s === 0 ? 1 : 0
      const corridor =
        below + usedCorridor[s + 1] * 0.1 <= above + usedCorridor[s] * 0.1 ? s + 1 : s
      usedCorridor[corridor] += 1
      return { ...base, slots: [a, b], corridors: [corridor] }
    }
    const down = t > s
    const crossed: number[] = []
    for (let l = down ? s + 1 : s - 1; l !== t; l += down ? 1 : -1) crossed.push(l)
    const path = walk(crossed, starts, ends, lo, hi)
    crossed.forEach((line, i) => (used[line][path[i + 1]] += 1))
    // коридор перед линией, которую пересекают; последний — перед приёмником
    const planned: Plan = { ...base, slots: [path[0]], corridors: [] }
    for (let i = 1; i < path.length; i++) {
      if (path[i] === path[i - 1]) continue
      const line = i <= crossed.length ? crossed[i - 1] : t
      planned.corridors.push(down ? line : line + 1)
      planned.slots.push(path[i])
    }
    return planned
  }

  const plans = links.flatMap((link) => plan(link) ?? [])

  // ---------- места в каналах и коридорах ----------

  // вдоль канала: коридор k — 2k, линия карточек k — 2k + 1; вдоль коридора — номера каналов
  for (const p of plans) {
    const { net } = p.link
    p.slots.forEach((slot, i) => {
      const a = i === 0 ? 2 * p.source.line + 1 : 2 * p.corridors[i - 1]
      const b = i === p.slots.length - 1 ? 2 * p.target.line + 1 : 2 * p.corridors[i]
      // куда отходят концы: влево −1, вправо +1
      const start = i === 0 ? (p.side ? -1 : 0) : Math.sign(p.slots[i - 1] - slot)
      const end = i === p.slots.length - 1 ? (p.side ? 1 : 0) : Math.sign(p.slots[i + 1] - slot)
      const lean = start + end
      const nested =
        lean === 0 ? Math.sign(end) * (b > a ? -a : a) : -Math.sign(lean) * Math.abs(b - a)
      p.verts.push({ net, lo: Math.min(a, b), hi: Math.max(a, b), key: lean * 1e4 + nested, at: 0 })
    })
    p.corridors.forEach((corridor, i) => {
      const [a, b] = [p.slots[i], p.slots[i + 1]]
      const [before, after] = [p.verts[i], p.verts[i + 1]]
      // концы: вверх −1, вниз +1
      const start = before.lo < 2 * corridor ? -1 : 1
      const end = after.hi > 2 * corridor ? 1 : -1
      const lean = start + end
      const nested = lean === 0 ? -end * Math.sign(b - a) * a : -Math.sign(lean) * Math.abs(b - a)
      p.hors.push({ net, lo: Math.min(a, b), hi: Math.max(a, b), key: lean * 1e4 + nested, at: 0 })
    })
  }
  const placed = plans.flatMap((p) => p.verts.map((seg, i) => ({ seg, slot: p.slots[i] })))
  for (const [slot, own] of byKey(placed, (v) => v.slot) as Map<number, typeof placed>) {
    const segs = own.map((v) => v.seg)
    if (slot % 2 === 0) {
      const x = bounds[slot / 2]
      const halves = [
        [x - gutter + ROUTE.before, x - ROUTE.middle],
        [x + ROUTE.middle, x + gutter - ROUTE.arrow],
      ] as const
      pack(segs, halves, ROUTE.step)
    } else {
      const pad = gutter + ROUTE.edgeStep
      pack(segs, [[bounds[(slot - 1) / 2] + pad, bounds[(slot + 1) / 2] - pad]], ROUTE.edgeStep)
    }
  }
  const across = plans.flatMap((p) => p.hors.map((seg, i) => ({ seg, corridor: p.corridors[i] })))
  for (const [k, own] of byKey(across, (h) => h.corridor) as Map<number, typeof across>)
    pack(
      own.map((h) => h.seg),
      [
        [
          (k === 0 ? 0 : lines[k - 1].bottom) + ROUTE.pad,
          (k === lines.length ? bottom : lines[k].top) - ROUTE.pad,
        ],
      ],
      ROUTE.step,
    )

  // ---------- боковые края карточек ----------

  /** концы у промежутка линии карточек: выходы карточки слева и входы карточки справа */
  const ports: { node: string; id: string; line: number; key: number }[] = []
  const straight = new Map(
    plans.filter((p) => p.slots.length === 0).map((p) => [p.source.id, 2 * p.target.from]),
  )
  const exitNode = (p: Plan) =>
    `${p.source.line}/${straight.get(p.source.id) ?? 2 * (p.source.to + 1)}`
  const enterNode = (p: Plan) => `${p.target.line}/${2 * p.target.from}`
  const exitPort = (p: Plan) => `${exitNode(p)}<${p.link.net}`
  const enterPort = (p: Plan) => `${enterNode(p)}>${p.link.id}`
  const nets = byKey(plans, (p) => p.link.net)
  const seen = new Set<string>()
  for (const p of plans.filter((q) => q.side)) {
    if (!seen.has(exitPort(p))) {
      seen.add(exitPort(p))
      const own = nets.get(p.link.net)!.filter((q) => q.slots.length > 0)
      const lean = own.reduce((sum, q) => sum + Math.sign(q.target.line - q.source.line), 0)
      ports.push({ node: exitNode(p), id: exitPort(p), line: p.source.line, key: Math.sign(lean) })
    }
    if (p.slots.length === 0) continue
    // линия, которая поворачивает ближе к карточке, входит дальше от середины: без пересечений
    const seg = p.verts.at(-1)!
    const above = seg.lo < 2 * p.target.line + 1
    ports.push({
      node: enterNode(p),
      id: enterPort(p),
      line: p.target.line,
      key: (above ? -1 : 1) * (1e4 + seg.at),
    })
  }
  const portY = new Map<string, number>()
  for (const own of byKey(ports, (port) => port.node).values()) {
    own.sort((a, b) => a.key - b.key)
    const { top, bottom: low } = lines[own[0].line]
    const gap = own.length > 1 ? Math.min(ROUTE.portStep, ROUTE.portSpread / (own.length - 1)) : 0
    own.forEach((port, i) => portY.set(port.id, (top + low) / 2 + (i - (own.length - 1) / 2) * gap))
  }

  // ---------- ломаные ----------

  const routes = plans.map((p): Route => {
    const left = bounds[p.source.to + 1] - gutter
    const right = bounds[p.target.from] + gutter
    const y0 = portY.get(exitPort(p)) ?? 0
    if (p.slots.length === 0)
      return {
        id: p.link.id,
        points: [
          { x: left, y: y0 },
          { x: right, y: y0 },
        ],
        passes: [],
        tag: null,
      }
    const points: Point[] = []
    const passes: Route['passes'] = []
    const [head, tail] = [p.verts[0], p.verts[p.verts.length - 1]]
    /** край карточки, обращённый к соседнему коридору */
    const edge = (line: number, seg: Seg) =>
      seg.lo < 2 * line + 1 ? lines[line].top : lines[line].bottom
    if (p.side) points.push({ x: left, y: y0 }, { x: head.at, y: y0 })
    else points.push({ x: head.at, y: edge(p.source.line, head) })
    p.verts.forEach((seg, i) => {
      if (i > 0) points.push({ x: seg.at, y: p.hors[i - 1].at })
      if (i < p.hors.length) points.push({ x: seg.at, y: p.hors[i].at })
      for (let line = Math.ceil(seg.lo / 2); 2 * line + 1 <= seg.hi; line++) {
        if (line === p.source.line || line === p.target.line) continue
        const card = cover[line][p.slots[i]]
        if (card) passes.push({ line, card: card.id, x: seg.at })
      }
    })
    if (p.side) {
      const y1 = portY.get(enterPort(p)) ?? 0
      points.push({ x: tail.at, y: y1 }, { x: right, y: y1 })
    } else points.push({ x: tail.at, y: edge(p.target.line, tail) })
    return { id: p.link.id, points: corners(points), passes, tag: null }
  })
  placeTags(routes, plans, cards, geometry)
  return routes
}

/** Без повторов и точек посреди прямой. */
function corners(points: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const p of points) {
    const [a, b] = [out[out.length - 2], out[out.length - 1]]
    if (b && b.x === p.x && b.y === p.y) continue
    if (a && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y))) out.pop()
    out.push(p)
  }
  return out
}

const hits = (a: Box, b: Box, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap

/** Высота полосы, по которым ищутся соседи метки: проверять все линии сетки не нужно. */
const BAND = 40

function inBands<T extends Box>(items: readonly T[]): (box: Box) => T[] {
  const bands = new Map<number, T[]>()
  const each = (box: Box, run: (band: number) => void) => {
    for (let k = Math.floor(box.y / BAND); k * BAND <= box.y + box.h; k++) run(k)
  }
  for (const item of items)
    each(item, (k) => {
      const own = bands.get(k)
      if (own) own.push(item)
      else bands.set(k, [item])
    })
  return (box) => {
    const out = new Set<T>()
    each(box, (k) => bands.get(k)?.forEach((item) => out.add(item)))
    return [...out]
  }
}

/**
 * Метки: на своей линии, где нет карточек, других меток и — по возможности — чужих линий; иначе — в
 * коридоре рядом с выходом. Коридор свободен по всей ширине сетки, поэтому место есть всегда.
 */
function placeTags(
  routes: Route[],
  plans: readonly Plan[],
  cards: readonly RouteCard[],
  { bounds, gutter, lines, bottom }: RouteGeometry,
): void {
  if (!plans.some((p) => p.link.tag)) return
  const boxes = cards.map((c) => ({
    x: bounds[c.from] + gutter,
    y: lines[c.line].top,
    w: bounds[c.to + 1] - bounds[c.from] - 2 * gutter,
    h: lines[c.line].bottom - lines[c.line].top,
  }))
  const strokes = routes.flatMap(({ id, points }) =>
    points.slice(1).map((p, i) => ({
      id,
      x: Math.min(p.x, points[i].x),
      y: Math.min(p.y, points[i].y),
      w: Math.abs(p.x - points[i].x),
      h: Math.abs(p.y - points[i].y),
    })),
  )
  const [min, max] = [bounds[0], bounds[bounds.length - 1]]
  const boxesNear = inBands(boxes)
  const strokesNear = inBands(strokes)
  const tags: Box[] = []
  routes.forEach((route, n) => {
    const size = plans[n].link.tag
    if (!size) return
    const at = (x: number, y: number): Box => ({
      x: Math.min(Math.max(x - size.w / 2, min), Math.max(min, max - size.w)),
      y: y - size.h / 2,
      ...size,
    })
    const spots: Box[] = []
    route.points.slice(1).forEach((p, i) => {
      const q = route.points[i]
      for (const part of [0.5, 0.25, 0.75, 0.1, 0.9])
        spots.push(at(q.x + (p.x - q.x) * part, q.y + (p.y - q.y) * part))
    })
    const line = plans[n].source.line
    const start = route.points[0].x
    for (let far = 0; far < lines.length + 1; far++)
      for (const k of far === 0 ? [line + 1] : [line + 1 - far, line + 1 + far]) {
        if (k < 0 || k > lines.length) continue
        const y =
          ((k === 0 ? 0 : lines[k - 1].bottom) + (k === lines.length ? bottom : lines[k].top)) / 2
        for (let shift = 0; shift * size.w <= max - min; shift++)
          spots.push(at(start + shift * size.w, y), at(start - shift * size.w, y))
      }
    let best: Box | null = null
    let fewest = Infinity
    for (const [i, spot] of spots.entries()) {
      // на своей линии все места равны; в коридорах — первое свободное
      if (fewest === 0 || (best && i >= 5 * (route.points.length - 1))) break
      if (boxesNear(spot).some((b) => hits(spot, b)) || tags.some((b) => hits(spot, b, 2))) continue
      const others = strokesNear(spot).filter((s) => s.id !== route.id && hits(spot, s)).length
      if (others < fewest) {
        fewest = others
        best = spot
      }
    }
    route.tag = best
    if (best) tags.push(best)
  })
}

// ---------- рисунок линии: экран и PDF ----------

export const pathOf = (points: readonly Point[]) =>
  `M${points.map((p) => `${Math.round(p.x * 10) / 10} ${Math.round(p.y * 10) / 10}`).join('L')}`

/** Наконечник у края карточки приёмника. */
export function arrowOf(points: readonly Point[]): string {
  const b = points[points.length - 1]
  const a = points[points.length - 2] ?? b
  const [dx, dy] = [Math.sign(b.x - a.x), Math.sign(b.y - a.y)]
  const back = { x: b.x - dx * 7, y: b.y - dy * 7 }
  return `${pathOf([
    b,
    { x: back.x - dy * 3.5, y: back.y - dx * 3.5 },
    { x: back.x + dy * 3.5, y: back.y + dx * 3.5 },
  ])}Z`
}
