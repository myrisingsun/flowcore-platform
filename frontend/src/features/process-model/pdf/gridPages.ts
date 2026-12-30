import type { Flow } from '../../../api/processModel'
import type { ProcessNode } from '../../../api/processes'
import { FS } from '../../orgchart/text'
import { displayCode } from '../../processes/model'
import type { ConditionLookup } from '../conditions'
import { gateDocuments, type GateState } from '../gates'
import type { ModelEdge } from '../graph'
import {
  layoutGrid,
  type OwnerRow,
  type PlacedCard,
  type StageCard,
  type StageGridModel,
} from '../gridLayout'
import { gridLinks, TAG_HEIGHT, type GridLink } from '../gridLinks'
import { routeLinks, type Route } from '../gridRoutes'
import { ROLE_WORDS } from '../structure'
import { NO_EXECUTOR_KEY, type StructureRow } from '../structureGrid'
import { measureText } from './measure'
import {
  columnSets,
  MARK,
  markLines,
  textLines,
  type ColumnSet,
  type Mark,
  type PlacedMark,
} from './viewSheets'

/**
 * Сетка «Этапы и гейты» по листам PDF (спринт 62, ADR-47): чистая функция. Источник — раскладка сетки, а
 * не экран. Столбцы делятся на наборы, строки — на страницы; лист — страница строк с одним набором
 * столбцов. Строка целиком уходит на следующую страницу; выше страницы — делится между линиями
 * карточек. Тексты переносятся целиком: высоту линии задаёт самая высокая карточка.
 *
 * Связь рисуется, если обе карточки стоят на одном листе. Остальные названы на самих карточках — «из 1.2
 * · в 3.2» — и вместе со всеми стоят в таблице связей: линии через несколько листов прочитать нельзя.
 */

export const GRID = {
  label: 220,
  column: 150,
  gutter: 14,
  corridor: 18,
  padX: 8,
  padY: 5,
  lh: 16,
  minCard: 40,
  labelPad: 8,
  indent: 12,
} as const

type Row = OwnerRow | StructureRow
const isNode = (row: Row): row is StructureRow => 'depth' in row

export interface GridPagesInput {
  model: StageGridModel
  /** стрелки показанного графа; в разрезе «По структуре» линий без выбора нет — пусто */
  edges: readonly ModelEdge[]
  flows: readonly Flow[]
  lookup: ConditionLookup
  gates: ReadonlyMap<number, GateState>
  /** не действуют в сценарии */
  inactive: ReadonlySet<string>
  /** место под колонтитулом и легендой, px */
  width: number
  height: number
  /** две последние страницы — поровну: без хвоста из одной-двух строк, число страниц то же */
  even?: boolean
}

export interface LabelLine {
  text: string
  bold: boolean
}

/** Карточка на листе: видимая часть интервала. */
export interface SheetCard {
  card: StageCard
  /** столбцы листа, от 0 */
  from: number
  to: number
  /** продолжается на соседнем листе */
  left: boolean
  right: boolean
  x: number
  y: number
  w: number
  h: number
  marks: PlacedMark[][]
  name: string[]
  /** связи с процессами на других листах */
  far: string[]
}

export interface PageRow {
  /** номер строки модели */
  index: number
  y: number
  h: number
  label: LabelLine[]
  depth: number
  tone: 'block' | 'node' | 'owner'
  /** линии карточек: номер в строке, верх на странице, высота */
  lines: { index: number; y: number; h: number }[]
  /** строка выше страницы: часть и число частей */
  part: { n: number; of: number } | null
}

export interface GridPage {
  /** место первой строки в структуре: шапка блока осталась на прежнем листе */
  context: string[]
  rows: PageRow[]
  /** высота строк, px */
  h: number
}

export interface GridHead {
  h: number
  stageH: number
  gateH: number
  /** по столбцам модели */
  stages: string[][]
  gates: (string[] | null)[]
  /** строк с кодом и числом артефактов — остальные строки гейта — название */
  gateCodes: number[]
}

/** Связь сетки: лист, на котором нарисована, — или листы концов. */
export interface PlacedLink {
  link: GridLink
  sheet: number | null
  ends: [number, number]
}

export interface GridPlan {
  rows: readonly Row[]
  sets: ColumnSet[]
  /** ширина столбца */
  column: number
  head: GridHead
  pages: GridPage[]
  /** на последней странице одна-две строки: стоит разложить с `even` */
  tail: boolean
  links: PlacedLink[]
  cardsOf: (set: number, page: number) => SheetCard[]
  routesOf: (set: number, page: number) => { link: GridLink; route: Route }[]
}

const CONTINUED = '(продолжение)'
/** Метка условия длиннее — отсылка к таблице связей: там условие целиком. */
const LONG_TAG = 40

const text = (value: string, width: number, bold = false): LabelLine[] =>
  textLines(value, width, FS.caption, bold).map((line) => ({ text: line, bold }))

const upper = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

function labelOf(row: Row, continued: boolean): LabelLine[] {
  const node = isNode(row)
  const width = GRID.label - 2 * GRID.labelPad - (node ? row.depth * GRID.indent : 0)
  const title = node
    ? row.key === NO_EXECUTOR_KEY
      ? `${row.title} · ${row.count}`
      : row.title
    : (row.title ?? `Без владельца · ${row.processes}`)
  const notes = node
    ? [row.person, continued ? null : row.caption]
    : [row.unit, row.person && upper(row.person), row.missing ? 'Нет в оргструктуре' : null]
  return [
    ...text(continued ? `${title} ${CONTINUED}` : title, width, true),
    ...notes.flatMap((note) => (note ? text(note, width) : [])),
  ]
}

function marksOf(
  card: StageCard,
  gates: GridPagesInput['gates'],
  off: boolean,
  { left, right }: Pick<SheetCard, 'left' | 'right'>,
): Mark[] {
  const gives = card.gates.filter((gate) =>
    gateDocuments(card.process.number, [gate], gates).some((d) => d.needed),
  )
  const { index, total } = card.span
  return [
    ...(card.role
      ? [{ kind: 'role', role: card.role, text: ROLE_WORDS[card.role].mark } as const]
      : []),
    { kind: 'text', text: displayCode(card.process), struck: off },
    ...(total > 1 ? [{ kind: 'text', text: `· ${index} из ${total}` } as const] : []),
    ...(off ? [{ kind: 'frame', text: 'не действует' } as const] : []),
    ...(card.conditions ? [{ kind: 'chip', text: 'условие' } as const] : []),
    ...(gives.length > 0
      ? [{ kind: 'gate', text: `для ${gives.map((g) => g.code).join(', ')}` } as const]
      : []),
    ...(left ? [{ kind: 'frame', text: 'продолжение' } as const] : []),
    ...(right ? [{ kind: 'frame', text: 'продолжается' } as const] : []),
  ]
}

const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0)
/** Высота линий карточек с промежутками; без карточек — 0. */
const trackH = (heights: readonly number[]) =>
  heights.length === 0 ? 0 : sum(heights) + GRID.corridor * heights.length

export function planGrid(input: GridPagesInput): GridPlan {
  const { model, gates, inactive, width, height } = input
  const { columns, rows } = model
  const placed = layoutGrid<StageCard>(rows)
  const { sets, width: column } = columnSets(
    columns.length,
    width - GRID.label - GRID.gutter,
    GRID.column,
  )

  // ---------- шапка ----------
  const plate = column - 2 * GRID.gutter - 2 * GRID.padX
  const stages = columns.map(({ stage }) =>
    textLines(`${stage.number} · ${stage.name}`, plate, FS.table, true),
  )
  const gateHeads = columns.map(({ gate }) =>
    gate
      ? textLines(
          `${gate.code} · артефактов: ${gates.get(gate.id)?.required.length ?? 0}`,
          plate,
          FS.caption,
          true,
        )
      : [],
  )
  const gateLines = columns.map(({ gate }, i) =>
    gate ? [...gateHeads[i], ...textLines(gate.name, plate, FS.caption)] : null,
  )
  const most = (list: readonly (string[] | null)[]) =>
    Math.max(0, ...list.map((l) => l?.length ?? 0))
  const stageH = most(stages) * GRID.lh + 8
  const gateH = most(gateLines) > 0 ? most(gateLines) * GRID.lh + 10 : 0
  const head: GridHead = {
    stages,
    gates: gateLines,
    gateCodes: gateHeads.map((l) => l.length),
    stageH,
    gateH,
    h: 10 + stageH + (gateH ? 8 + gateH : 0) + 10,
  }
  const room = height - head.h

  // ---------- карточки ----------
  /** часть карточки на наборе столбцов; нет — карточка на других листах */
  const partOf = (card: StageCard, set: ColumnSet) => {
    if (card.to < set.from || card.from > set.to) return null
    const left = card.from < set.from
    const right = card.to > set.to
    const from = Math.max(card.from, set.from) - set.from
    const to = Math.min(card.to, set.to) - set.from
    const x = GRID.label + from * column + (left ? 0 : GRID.gutter)
    const end = GRID.label + (to + 1) * column - (right ? 0 : GRID.gutter)
    return { from, to, left, right, x, w: end - x }
  }
  const all = placed.flatMap((row) => row.cards)
  const texts = new Map(
    all.map(({ item }) => [
      item.id,
      sets.map((set) => {
        const part = partOf(item, set)
        if (!part) return null
        const inner = part.w - 2 * GRID.padX
        return {
          ...part,
          marks: markLines(marksOf(item, gates, inactive.has(item.process.number), part), inner),
          name: textLines(item.process.name, inner, FS.caption, true),
        }
      }),
    ]),
  )

  // ---------- связи ----------
  const links = gridLinks(placed, input.edges, input.flows, input.lookup, Infinity).map(
    (link): GridLink => {
      if (!link.condition) return link
      const { short, full } = link.condition
      const tag = short.length > LONG_TAG ? 'условие — в таблице связей' : short
      return {
        ...link,
        condition: { short: tag, full },
        tag: { w: Math.ceil(measureText(tag, FS.label)) + 10, h: TAG_HEIGHT },
      }
    },
  )
  const codeOf = new Map<string, ProcessNode>(
    all.map((c) => [c.item.process.number, c.item.process]),
  )
  const code = (number: string) => displayCode(codeOf.get(number)!)
  /** «из 1.2 · в 3.2, 4.1» по карточкам */
  const farTexts = (far: readonly GridLink[]) => {
    const ends = new Map<string, { from: Set<string>; to: Set<string> }>()
    const at = (id: string) => {
      const own = ends.get(id) ?? { from: new Set<string>(), to: new Set<string>() }
      ends.set(id, own)
      return own
    }
    for (const link of far) {
      at(link.source).to.add(code(link.to))
      at(link.target).from.add(code(link.from))
    }
    return new Map(
      [...ends].map(([id, { from, to }]) => [
        id,
        [
          from.size > 0 ? `из ${[...from].join(', ')}` : null,
          to.size > 0 ? `в ${[...to].join(', ')}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
      ]),
    )
  }
  const farLines = (value: string | undefined, w: number) =>
    value ? textLines(value, w - 2 * GRID.padX, FS.caption) : []

  // ---------- страницы ----------
  const heightsOf = (far: ReadonlyMap<string, string>) =>
    placed.map((row) => {
      const lines = Array.from({ length: row.lines }, () => GRID.minCard as number)
      for (const { item, line } of row.cards)
        for (const part of texts.get(item.id)!)
          if (part)
            lines[line] = Math.max(
              lines[line],
              2 * GRID.padY +
                part.marks.length * MARK.lh +
                (part.name.length + farLines(far.get(item.id), part.w).length) * GRID.lh,
            )
      return lines
    })
  const contextOf = (row: Row) =>
    isNode(row) && row.path.length > 0
      ? textLines(`${row.path.join(' · ')} ${CONTINUED}`, width - 2 * GRID.labelPad, FS.caption)
      : []
  const contextH = (lines: readonly string[]) => (lines.length > 0 ? lines.length * GRID.lh + 8 : 0)
  const labelH = (lines: readonly LabelLine[]) => lines.length * GRID.lh + 2 * GRID.labelPad

  /** `breakAt` — строка, с которой начинается новая страница. */
  const paginate = (heights: readonly number[][], breakAt: number | null): GridPage[] => {
    const pages: GridPage[] = [{ context: [], rows: [], h: 0 }]
    const page = () => pages[pages.length - 1]
    const open = (row: Row) => {
      const context = contextOf(row)
      pages.push({ context, rows: [], h: contextH(context) })
    }
    const full = (i: number) => Math.max(labelH(labelOf(rows[i], false)), trackH(heights[i]))
    const add = (i: number, from: number, to: number, part: PageRow['part']) => {
      const row = rows[i]
      const own = heights[i].slice(from, to)
      const label = labelOf(row, part !== null && part.n > 1)
      const h = Math.max(labelH(label), trackH(own))
      let y = page().h + (h - trackH(own)) / 2 + GRID.corridor / 2
      page().rows.push({
        index: i,
        y: page().h,
        h,
        label,
        depth: isNode(row) ? row.depth : 0,
        tone: !isNode(row) ? 'owner' : row.depth === 0 && !row.position ? 'block' : 'node',
        lines: own.map((lineH, k) => {
          const at = { index: from + k, y, h: lineH }
          y += lineH + GRID.corridor
          return at
        }),
        part,
      })
      page().h += h
    }
    rows.forEach((row, i) => {
      // раскрытый узел — вместе со строкой под ним: заголовок не остаётся внизу листа один. Лист
      // выбирается один раз — у верхнего заголовка; строка под ним с листа не уходит, а делится
      const above: Row | undefined = rows[i - 1]
      if (!(above && isNode(above) && above.open)) {
        let need = 0
        let last = i
        for (
          let next: Row = row;
          isNode(next) && next.open && last + 1 < rows.length;
          next = rows[last]
        )
          need += full(last++)
        const tall = need + full(last) > room - contextH(contextOf(row))
        need += tall
          ? Math.max(labelH(labelOf(rows[last], false)), trackH(heights[last].slice(0, 1)))
          : full(last)
        if (page().rows.length > 0 && (i === breakAt || page().h + need > room)) open(row)
      }
      if (page().h + full(i) <= room) return add(i, 0, heights[i].length, null)
      const parts: PageRow[] = []
      for (let from = 0; from < heights[i].length;) {
        const top = labelH(labelOf(row, from > 0))
        let to = from
        while (
          to < heights[i].length &&
          page().h + Math.max(top, trackH(heights[i].slice(from, to + 1))) <= room
        )
          to += 1
        if (to === from) {
          if (page().rows.length > 0) {
            open(row)
            continue
          }
          to += 1
        }
        add(i, from, to, { n: parts.length + 1, of: 0 })
        parts.push(page().rows[page().rows.length - 1])
        from = to
      }
      parts.forEach((part, n) => {
        part.part = parts.length > 1 ? { n: n + 1, of: parts.length } : null
      })
    })
    return pages
  }

  const rowOf = new Map(all.map((c) => [c.item.id, c]))
  const pagesOf = (pages: readonly GridPage[]) => {
    const at = new Map<string, number>()
    pages.forEach((p, n) =>
      p.rows.forEach((r) => r.lines.forEach((l) => at.set(`${r.index}/${l.index}`, n))),
    )
    return ({ row, line }: PlacedCard<StageCard>) => at.get(`${row}/${line}`)!
  }
  const locate = (pages: readonly GridPage[]): PlacedLink[] => {
    const pageOf = pagesOf(pages)
    return links.map((link) => {
      const [a, b] = [rowOf.get(link.source)!, rowOf.get(link.target)!]
      const [p, q] = [pageOf(a), pageOf(b)]
      const setOf = (card: StageCard) => sets.findIndex((s) => partOf(card, s))
      const common = p === q ? sets.findIndex((s) => partOf(a.item, s) && partOf(b.item, s)) : -1
      return {
        link,
        sheet: common < 0 ? null : common * pages.length + p,
        ends: [setOf(a.item) * pages.length + p, setOf(b.item) * pages.length + q],
      }
    })
  }
  // подпись о связях делает карточку выше и может сдвинуть строки: место, однажды отведённое, остаётся
  const settle = (breakAt: number | null) => {
    const reserved = new Set<GridLink>()
    for (;;) {
      const pages = paginate(heightsOf(farTexts([...reserved])), breakAt)
      const located = locate(pages)
      const fresh = located.filter((l) => l.sheet === null && !reserved.has(l.link))
      if (fresh.length === 0) return { pages, located }
      for (const { link } of fresh) reserved.add(link)
    }
  }
  let { pages, located } = settle(null)
  const [before, end] = pages.slice(-2)
  const tail = end !== undefined && end.rows.length <= 2 && end.rows.every((r) => r.part === null)
  if (tail && input.even) {
    // граница там, где страницы выходят поровну; под раскрытым узлом страница не рвётся
    const list = [...before.rows, ...end.rows]
    const cut = before.rows
      .slice(1)
      .filter((r) => {
        const above = rows[r.index - 1]
        return r.part === null && !(isNode(above) && above.open)
      })
      .map((r) => {
        const upper = sum(list.filter((x) => x.index < r.index).map((x) => x.h))
        return { index: r.index, gap: Math.abs(2 * upper - sum(list.map((x) => x.h))) }
      })
      .sort((a, b) => a.gap - b.gap)[0]
    const other = cut ? settle(cut.index) : null
    if (other && other.pages.length === pages.length) ({ pages, located } = other)
  }
  const far = farTexts(located.filter((l) => l.sheet === null).map((l) => l.link))

  // ---------- лист ----------
  const cardsOf = (set: number, page: number): SheetCard[] =>
    pages[page].rows.flatMap((row) =>
      row.lines.flatMap((line) =>
        placed[row.index].cards
          .filter((c) => c.line === line.index)
          .flatMap(({ item }) => {
            const part = texts.get(item.id)![set]
            return part
              ? [
                  {
                    card: item,
                    ...part,
                    y: line.y,
                    h: line.h,
                    far: farLines(far.get(item.id), part.w),
                  },
                ]
              : []
          }),
      ),
    )
  const routesOf = (set: number, page: number) => {
    const own = located.flatMap((l) => (l.sheet === set * pages.length + page ? [l.link] : []))
    if (own.length === 0) return []
    const lines = pages[page].rows.flatMap((r) => r.lines)
    const cards = cardsOf(set, page).map((c) => ({
      id: c.card.id,
      from: c.from,
      to: c.to,
      line: lines.findIndex((l) => l.y === c.y),
    }))
    const count = sets[set].to - sets[set].from + 1
    const routes = new Map(
      routeLinks(cards, own, {
        bounds: Array.from({ length: count + 1 }, (_, i) => GRID.label + i * column),
        gutter: GRID.gutter,
        lines: lines.map((l) => ({ top: l.y, bottom: l.y + l.h })),
        bottom: pages[page].h,
      }).map((r) => [r.id, r]),
    )
    return own.flatMap((link) => {
      const route = routes.get(link.id)
      return route ? [{ link, route }] : []
    })
  }
  return { rows, sets, column, head, pages, tail, links: located, cardsOf, routesOf }
}
