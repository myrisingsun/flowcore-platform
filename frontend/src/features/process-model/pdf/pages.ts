import { BASE_SCALE } from '../../orgchart/pdf/pages'
import { FS, wrap } from '../../orgchart/text'
import { displayCode } from '../../processes/model'
import { EDGE, junctionsOf, type LModelEdge, type Point } from '../edges'
import { MODEL, type LModelNode, type ModelLayout } from '../layout'

/**
 * Листы по участкам PDF процессной модели (спринт 40, ADR-30): раскладка схемы режется по
 * колонкам, не по пикселям. Колонка не делится: участок — колонки с первой по последнюю целиком
 * со всеми рядами (полос со спринта 42 нет, ADR-31). Ширина участка —
 * сколько колонок помещается на лист в читаемом масштабе `SECTION_SCALE`.
 *
 * Стрелка, оба конца которой на одном участке, рисуется на нём целиком. Стрелка между участками
 * рисуется на листе источника до края участка и обрывается заглушкой «→ код получателя», на листе
 * получателя — от края участка до наконечника с заглушкой «код источника →»; на листах между ними
 * её нет. Заглушка — у края листа на ряду или в коридоре, где стрелка пересекает край: выноска,
 * наконечник по направлению связи (путь, без `<marker>`: символа «→» в шрифте Open Sans нет) и
 * код; заглушки одной точки пересечения объединяются, коды — через запятую.
 * Чистые функции.
 */

/**
 * Читаемый масштаб листа участка относительно 100 % (1 px = 0,75 pt): названия процессов —
 * не мельче ~7 pt. Обзорный лист не мельче этого масштаба — листов по участкам нет.
 */
export const SECTION_SCALE = BASE_SCALE

/** Заглушки у края участка, px схемы. */
export const STUB = {
  /** поле заглушек слева и справа от колонок участка (у внешних краёв схемы поля нет) */
  margin: 104,
  /** от края колонок до текста: выноска и наконечник */
  lead: 17,
  /** выноска: горизонтальный отрезок от точки пересечения края, дальше — наклонный к наконечнику */
  jog: 2,
  /** наконечник: от края колонок до основания (или острия) и длина */
  arrowAt: 6,
  arrowL: 8,
  size: FS.label,
  lh: 13,
} as const

/** Заглушка стрелки, уходящей за край участка. */
export interface SectionStub {
  side: 'left' | 'right'
  /** `out` — стрелка уходит на лист получателя («→ код»), `in` — пришла с листа источника («код →») */
  dir: 'out' | 'in'
  /** точка пересечения края, px листа */
  x: number
  y: number
  /** базовая линия первой строки текста — после разведения заглушек по высоте */
  textY: number
  /** коды процессов на другом листе */
  codes: string[]
  /** id стрелок (`источник>получатель`) */
  edgeIds: string[]
  /** коды по строкам (направление — нарисованным наконечником перед кодами) */
  lines: string[]
}

export interface SectionSheet {
  /** номер участка с 1 */
  n: number
  /** колонки участка: первая и последняя */
  cols: [number, number]
  /** масштаб схемы листа относительно 100 % */
  scale: number
  /**
   * Раскладка листа в координатах листа: поле заглушек, колонки
   * участка; узлы участка, стрелки — целиком или до края с заглушкой
   */
  layout: ModelLayout
  /** стрелки, нарисованные на листе целиком */
  whole: string[]
  stubs: SectionStub[]
}

const pathOf = (points: readonly Point[]): string =>
  points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join(' ')

const arrowOf = (base: Point): string =>
  `M${base.x + EDGE.arrowL} ${base.y} L${base.x} ${base.y - EDGE.arrowW / 2} L${base.x} ${base.y + EDGE.arrowW / 2} Z`

const inside = (x: number, lo: number, hi: number) => x >= lo - 1e-6 && x <= hi + 1e-6

/** Точка выхода отрезка за [lo, hi] по x: отрезки ортогональны — выходит только горизонтальный. */
const cross = (a: Point, b: Point, lo: number, hi: number): Point => ({
  x: b.x < lo ? lo : hi,
  y: a.y,
})

/**
 * Начало ломаной до первого выхода за [lo, hi]. Не выходит — конец продлевается до правого края:
 * получатель — первая колонка следующего участка, наконечник стоит в общем коридоре.
 */
function head(points: readonly Point[], lo: number, hi: number): Point[] {
  const out: Point[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    if (!inside(points[i].x, lo, hi)) {
      out.push(cross(points[i - 1], points[i], lo, hi))
      return out
    }
    out.push(points[i])
  }
  const last = out[out.length - 1]
  if (last.x < hi) out.push({ x: hi, y: last.y })
  return out
}

/** Конец ломаной от последнего входа в [lo, hi]; начинается внутри — вся ломаная. */
function tail(points: readonly Point[], lo: number, hi: number): Point[] {
  const out: Point[] = [points[points.length - 1]]
  for (let i = points.length - 2; i >= 0; i--) {
    if (!inside(points[i].x, lo, hi)) {
      out.unshift(cross(points[i + 1], points[i], lo, hi))
      return out
    }
    out.unshift(points[i])
  }
  return out
}

/** Левый край колонок и коридоров по узлам: в каждой колонке раскладки есть узел. */
function columnsOf(layout: ModelLayout): { colX: number[]; cols: number } {
  const colX: number[] = []
  for (const n of layout.nodes) colX[n.col] = n.x
  return { colX, cols: colX.length }
}

/** Участки по колонкам: жадно, пока ширина листа (с полями заглушек) не больше `maxW`. */
export function sectionColumns(layout: ModelLayout, maxW: number): Array<[number, number]> {
  const { colX, cols } = columnsOf(layout)
  if (cols === 0) return []
  const left = (c: number) => (c === 0 ? 0 : colX[c - 1] + MODEL.colW)
  const right = (c: number) => (c + 1 < cols ? colX[c + 1] : layout.width)
  const widthOf = (c0: number, c1: number) =>
    (c0 > 0 ? STUB.margin : 0) + (right(c1) - left(c0)) + (c1 + 1 < cols ? STUB.margin : 0)
  const out: Array<[number, number]> = []
  let c0 = 0
  while (c0 < cols) {
    let c1 = c0
    while (c1 + 1 < cols && widthOf(c0, c1 + 1) <= maxW) c1 += 1
    out.push([c0, c1])
    c0 = c1 + 1
  }
  return out
}

/** Разводит тексты заглушек одной стороны по высоте: сверху вниз без наложений, в пределах листа. */
export function spreadStubs(stubs: SectionStub[], height: number): void {
  const sorted = [...stubs].sort((a, b) => a.y - b.y)
  const blockH = (s: SectionStub) => s.lines.length * STUB.lh
  let bottom = Number.NEGATIVE_INFINITY
  const tops = sorted.map((s) => {
    const top = Math.max(s.y - STUB.lh / 2, bottom + 2)
    bottom = top + blockH(s)
    return top
  })
  // ушло ниже листа — снизу вверх
  let limit = height
  for (let i = sorted.length - 1; i >= 0; i--) {
    tops[i] = Math.max(0, Math.min(tops[i], limit - blockH(sorted[i])))
    limit = tops[i] - 2
  }
  sorted.forEach((s, i) => {
    s.textY = tops[i] + STUB.lh - 3
  })
}

/**
 * Выноска заглушки: от точки пересечения края — короткий горизонтальный отрезок, затем наклонный
 * к наконечнику на середине первой строки текста. У каждой заглушки — своя линия: тексты разведены
 * по высоте в порядке точек пересечения, поэтому выноски соседних заглушек не сливаются и не
 * пересекаются (общей вертикали нет).
 */
export function stubLeader(st: SectionStub): Point[] {
  const sign = st.side === 'right' ? 1 : -1
  const midY = st.textY - 4
  return [
    { x: st.x, y: st.y },
    { x: st.x + sign * STUB.jog, y: st.y },
    { x: st.x + sign * STUB.arrowAt, y: midY },
  ]
}

/**
 * Коды заглушки по строкам в ширину поля. Стрелка «→» — не символом (в Open Sans его нет), а
 * наконечником-путём рядом с кодами (`StubsSvg`).
 */
function stubLines(codes: readonly string[]): string[] {
  return wrap(
    codes.join(', '),
    STUB.margin - STUB.lead - 6,
    STUB.size,
    true,
    Number.POSITIVE_INFINITY,
  )
}

/**
 * Почему листов по участкам нет (для подсказки окна «Выгрузить PDF»):
 * - `readable` — схема на обзорном листе уже в читаемом масштабе (или помещается на один участок);
 * - `tall` — обзорный лист ограничен высотой схемы: участки режут только по колонкам, по высоте
 *   масштаб не крупнее обзорного — увеличить нечего.
 */
export type SectionsReason = 'readable' | 'tall'

/** Масштаб листов участков; без них — причина. */
function sectionScale(
  layout: ModelLayout,
  area: { w: number; h: number },
  overview: number,
): { scale: number; reason: null } | { scale: null; reason: SectionsReason } {
  if (overview >= SECTION_SCALE || layout.nodes.length === 0)
    return { scale: null, reason: 'readable' }
  const scale = Math.min(SECTION_SCALE, area.h / (layout.height * BASE_SCALE || 1))
  if (scale <= overview + 1e-6) return { scale: null, reason: 'tall' }
  return { scale, reason: null }
}

/**
 * Будут ли листы по участкам при обзорном листе с областью `area` и масштабом `overview`:
 * null — будут, иначе причина (`SectionsReason`).
 */
export function sectionsReason(
  layout: ModelLayout,
  area: { w: number; h: number },
  overview: number,
): SectionsReason | null {
  const { scale, reason } = sectionScale(layout, area, overview)
  if (scale === null) return reason
  // все колонки на одном участке — схема и так целиком на обзорном листе
  return sectionColumns(layout, area.w / (BASE_SCALE * scale)).length < 2 ? 'readable' : null
}

/**
 * Листы участков. `area` — место под схему на листе (pt), как у обзорного листа (под колонтитулом
 * и легендой); `overview` — масштаб обзорного листа. Участков нет, если обзор не мельче
 * `SECTION_SCALE`, если схема по высоте не крупнее обзора или помещается одним участком.
 */
export function planSections(
  layout: ModelLayout,
  area: { w: number; h: number },
  overview: number,
): SectionSheet[] {
  const { scale } = sectionScale(layout, area, overview)
  if (scale === null) return []
  const ranges = sectionColumns(layout, area.w / (BASE_SCALE * scale))
  if (ranges.length < 2) return []

  const { colX, cols } = columnsOf(layout)
  const sheetOf = new Map<number, number>()
  ranges.forEach(([c0, c1], s) => {
    for (let c = c0; c <= c1; c++) sheetOf.set(c, s)
  })
  const byNumber = new Map(layout.nodes.map((n) => [n.number, n]))
  const codeOf = (number: string) => {
    const node = byNumber.get(number)
    return node ? displayCode(node.process) : number
  }

  return ranges.map(([c0, c1], s) => {
    const lo = c0 === 0 ? 0 : colX[c0 - 1] + MODEL.colW
    const hi = c1 + 1 < cols ? colX[c1 + 1] : layout.width
    const leftM = c0 > 0 ? STUB.margin : 0
    const rightM = c1 + 1 < cols ? STUB.margin : 0
    const dx = leftM - lo
    const width = leftM + (hi - lo) + rightM
    const shift = (p: Point): Point => ({ x: p.x + dx, y: p.y })
    const loX = lo + dx

    const nodes: LModelNode[] = layout.nodes
      .filter((n) => n.col >= c0 && n.col <= c1)
      .map((n) => ({
        ...n,
        x: n.x + dx,
        plate: { ...n.plate, x: n.plate.x + dx },
        lines: n.lines.map((l) => ({ ...l, x: l.x + dx })),
        markers: n.markers.map((m) => ({ ...m, x: m.x + dx })),
        unused: n.unused ? { ...n.unused, x: n.unused.x + dx } : null,
      }))

    const edges: LModelEdge[] = []
    const whole: string[] = []
    const groups = new Map<string, SectionStub>()
    const stub = (dir: SectionStub['dir'], at: Point, code: string, edgeId: string) => {
      const side = Math.abs(at.x - loX) < 1e-6 ? 'left' : 'right'
      const key = `${side}|${dir}|${at.y}`
      const found = groups.get(key)
      if (found) {
        if (!found.codes.includes(code)) found.codes.push(code)
        found.edgeIds.push(edgeId)
        return
      }
      groups.set(key, {
        side,
        dir,
        x: at.x,
        y: at.y,
        textY: at.y,
        codes: [code],
        edgeIds: [edgeId],
        lines: [],
      })
    }
    for (const e of layout.edges) {
      const from = sheetOf.get(byNumber.get(e.source)?.col ?? -1)
      const to = sheetOf.get(byNumber.get(e.target)?.col ?? -1)
      if (from === s && to === s) {
        const points = e.points.map(shift)
        whole.push(e.id)
        edges.push({
          ...e,
          points,
          path: pathOf(points),
          arrow: arrowOf(points[points.length - 1]),
          badge: e.badge ? { ...e.badge, x: e.badge.x + dx } : null,
        })
      } else if (from === s) {
        const points = head(e.points, lo, hi).map(shift)
        edges.push({ ...e, points, path: pathOf(points), arrow: '', badge: null })
        stub('out', points[points.length - 1], codeOf(e.target), e.id)
      } else if (to === s) {
        const points = tail(e.points, lo, hi).map(shift)
        edges.push({
          ...e,
          points,
          path: pathOf(points),
          arrow: arrowOf(points[points.length - 1]),
          badge: e.badge ? { ...e.badge, x: e.badge.x + dx } : null,
        })
        stub('in', points[0], codeOf(e.source), e.id)
      }
    }
    const stubs = [...groups.values()]
    for (const st of stubs) st.lines = stubLines(st.codes)
    spreadStubs(
      stubs.filter((st) => st.side === 'left'),
      layout.height,
    )
    spreadStubs(
      stubs.filter((st) => st.side === 'right'),
      layout.height,
    )

    return {
      n: s + 1,
      cols: [c0, c1] as [number, number],
      scale: Math.min(scale, area.w / (width * BASE_SCALE)),
      layout: {
        ...layout,
        width,
        start: { x: 0, y: 0 },
        cols: c1 - c0 + 1,
        nodes,
        edges,
        junctions: junctionsOf(edges),
      },
      whole,
      stubs,
    }
  })
}
