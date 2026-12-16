import type { ProcessNode } from '../../api/processes'
import type { ControlPointKind } from '../../api/processModel'
import { FS, textWidth } from '../orgchart/text'
import type { BandTone } from '../processes/layout'
import { displayCode } from '../processes/model'
import {
  corridorH,
  corridorW,
  junctionsOf,
  packTrunks,
  planRoutes,
  portsHeight,
  traceEdges,
  type Cell,
  type LModelEdge,
  type Point,
} from './edges'
import type { ModelGraph, ModelIoItem, ModelNode } from './graph'
import { KIND_ORDER, MARKER } from './points'
import { rankGraph } from './rank'
import { NO_VIEW_FIELDS, type ViewFieldKey } from './viewFields'

/**
 * Раскладка схемы процессной модели «по связям» (спринт 42, ADR-31; заменяет полосы и цепочку
 * ADR-26): колонка и ряд узла — по ранжированию графа (`rankGraph`: обратные рёбра, самая длинная
 * цепочка предшественников, компоненты друг под другом, порядок по медиане соседей); колонки
 * одной ширины, между колонками и рядами — коридоры для стрелок (`edges.ts`), обратные рёбра — по
 * тем же коридорам. Тип процесса — полосой слева и рамкой узла. Чистая функция: на вход —
 * канонический граф `buildModelGraph` (или он же без неактивных — граф ранжируется здесь заново) и
 * переключатели «Показывать на схеме» (спринт 37, ADR-27). Подсветка и трассировка сюда не
 * передаются: они меняют только стили.
 */

export const MODEL = {
  colW: 200,
  padX: 12,
  /** полоса цвета типа у левого края узла (внутри рамки) */
  stripeW: 6,
  /** левый край текста от левого края узла: правее полосы типа */
  textX: 16,
  padY: 10,
  /** строка кода */
  codeH: 18,
  /** строка названия */
  nameLh: 17,
  nameLines: 3,
  /** строк «в составе …» */
  parentLines: 2,
  /** строка «в составе …», владельца, входа и выхода */
  lineLh: 16,
  /** поля плашки кода слева и справа от текста */
  plateX: 6,
  /** отступ перед строкой владельца и перед разделами «Входы» и «Выходы» */
  blockGap: 6,
  ownerLines: 2,
  /** строк в разделе («Входы», «Выходы», «Не используется»); остальные — «ещё K» */
  ioLines: 3,
} as const

/** Раздел узла и панели: «Входы», «Выходы», «не используется» (раздел «Выходы»). */
export type IoSection = 'inputs' | 'outputs' | 'unused'

/**
 * Строка текста: `x` — левый край, `y` — базовая линия. `parent` — «в составе Д.3 — название»
 * (код по карте родителя уровня 2), `owner` — «Владелец: …», `section` — заголовок раздела «Входы» / «Выходы»
 * (пустой раздел — «Входы: —»), `io` — название связи, `blank` — «Связи без содержания: N»,
 * `unused` — блок выходов без передач:
 * заголовок «Не используется» (жирный) и названия выходов (спринт 43), `more` — «ещё K».
 */
export interface LModelText {
  kind: 'code' | 'name' | 'parent' | 'owner' | 'section' | 'io' | 'blank' | 'unused' | 'more'
  text: string
  /** у `more`: раздел, к которому относится «ещё K» */
  section?: IoSection
  x: number
  y: number
  size: number
  bold: boolean
}

/**
 * Маркер контрольных точек одного вида в строке кода узла (спринт 38, ADR-28): квадрат
 * `MARKER` с левым верхним углом (`x`, `y`); `count` — точек этого вида у процесса узла. Число
 * (`numbered`) рисуется справа от маркера, если точек вида больше одной; одна точка — без числа.
 */
export interface LModelMarker {
  kind: ControlPointKind
  x: number
  y: number
  count: number
  numbered: boolean
}

/**
 * Маркер «⚠ N» неиспользуемых выходов процесса (спринт 43, ADR-33) — справа в строке кода, правее
 * маркеров контрольных точек; виден всегда, без переключателя. Треугольник — в квадрате `MARKER`
 * с левым верхним углом (`x`, `y`), справа — число `count` (всегда, и для одного выхода). Высоту
 * узла и координаты не меняет; названий выходов не несёт.
 */
export interface LModelUnused {
  x: number
  y: number
  count: number
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * Полоса цвета типа у левого края прямоугольника со скруглением `r` (левый верхний угол — `x`,
 * `y`, высота `h`): ширина `w` ≤ `r`, правый край полосы — по дуге скругления. Путь, без
 * `<clipPath>`: тот же рисунок на экране и в PDF. Узел схемы и образец легенды.
 */
export function stripePath(x: number, y: number, h: number, r: number, w: number): string {
  // высота дуги скругления над прямой y = верх на расстоянии `w` от левого края
  const dy = round2(r - Math.sqrt(r * r - (r - w) * (r - w)))
  const right = round2(x + w)
  const bottom = round2(y + h)
  return (
    `M${right} ${round2(y + dy)} A${r} ${r} 0 0 0 ${round2(x)} ${round2(y + r)} ` +
    `V${round2(bottom - r)} A${r} ${r} 0 0 0 ${right} ${round2(bottom - dy)} Z`
  )
}
/** Между маркером и числом; между маркерами разных видов. */
const MARKER_TEXT_GAP = 3
const MARKER_GAP = 6

/** Ширина маркера с числом (`numbered`) или без него. */
export const markerWidth = (count: number, numbered: boolean): number =>
  MARKER + (numbered ? MARKER_TEXT_GAP + textWidth(String(count), FS.caption, true) : 0)

export interface LModelNode {
  number: string
  process: ProcessNode
  /** тон типа процесса — цвет рамки и полосы слева */
  tone: BandTone
  /** колонка: длина самой длинной цепочки предшественников (`rankGraph`) */
  col: number
  /** сквозной номер ряда сетки сверху вниз */
  row: number
  x: number
  /** узел — по центру высоты ряда: центры узлов ряда на одной линии */
  y: number
  w: number
  /** по тексту узла; выше — только если столько места нужно его портам входа */
  h: number
  /**
   * Код, название (до трёх строк), «в составе Д.3 — название» (у узла глубже 2, до двух строк); по
   * переключателям — владелец (до двух строк), «Входы» и «Выходы» (до трёх строк и «ещё K» в
   * каждом)
   */
  lines: LModelText[]
  /** плашка под кодом узла: левый верхний угол и размер */
  plate: { x: number; y: number; w: number; h: number }
  /**
   * Маркеры контрольных точек по видам — справа в строке кода (переключатель `points`): высоту
   * узла и координаты не меняют
   */
  markers: LModelMarker[]
  /** маркер «⚠ N» неиспользуемых выходов — у правого края строки кода; выходов без передач нет — null */
  unused: LModelUnused | null
}

export interface ModelLayoutOptions {
  /** «Показывать на схеме»: включённые поля; по умолчанию — ни одного */
  fields?: ReadonlySet<ViewFieldKey>
}

export interface ModelLayout {
  width: number
  height: number
  /** точка первого вида: середина левой стороны верхнего узла колонки 0; без узлов — (0, 0) */
  start: Point
  /** узлы в порядке графа */
  nodes: LModelNode[]
  /** рёбра в порядке графа; `back` — по ранжированию этой раскладки */
  edges: LModelEdge[]
  /** точки ветвления сетей — рисуются кружком радиуса `EDGE.dotR` */
  junctions: Point[]
  /** число колонок; в каждой колонке есть узел */
  cols: number
}

/** Строка узла: `dy` — базовая линия от верха блока текста. */
type ContentLine = Omit<LModelText, 'x' | 'y'> & { dy: number }

interface Content {
  lines: ContentLine[]
  h: number
}

/**
 * Перенос по словам, как `wrap` органиграммы, с разрывом и после дефиса внутри слова: длинное
 * составное слово («административно-хозяйственное») переносится по дефису, а не режется
 * посередине. Строка — не длиннее, чем вмещает ширина; лишние строки — «…».
 */
function wrapText(text: string, width: number, size: number, bold: boolean, max: number): string[] {
  const perLine = Math.max(4, Math.floor(width / (size * (bold ? 0.6 : 0.55))))
  const lines: string[] = []
  let current = ''
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    // части слова до дефиса включительно; без просмотра назад (lookbehind): Safari до 16.4
    const parts = word.replace(/(\p{L})-(?=\p{L})/gu, '$1-\u200b').split('\u200b')
    parts.forEach((part, i) => {
      let rest = part
      while (rest.length > perLine) {
        // часть длиннее строки: режем жёстко
        if (current) lines.push(current)
        current = ''
        lines.push(rest.slice(0, perLine))
        rest = rest.slice(perLine)
      }
      const next = current ? `${current}${i === 0 ? ' ' : ''}${rest}` : rest
      if (next.length <= perLine) current = next
      else {
        lines.push(current)
        current = rest
      }
    })
  }
  if (current) lines.push(current)
  if (lines.length <= max) return lines
  const last = lines[max - 1]
  return [
    ...lines.slice(0, max - 1),
    `${last.length >= perLine ? last.slice(0, perLine - 1) : last}…`,
  ]
}

/** Строки раздела: подписи связей с названием («← …», «→ …») и число связей без содержания. */
export interface IoLines {
  names: string[]
  blank: number
}

/** Одна строка: длиннее колонки — обрезается по измеренной ширине и получает «…». */
const oneLine = (text: string, width: number): string => {
  const flat = text.trim().replace(/\s+/g, ' ')
  const fits = (t: string) => textWidth(t, FS.caption) <= width
  if (fits(flat)) return flat
  let n = flat.length
  while (n > 1 && !fits(`${flat.slice(0, n).trimEnd()}…`)) n -= 1
  return `${flat.slice(0, n).trimEnd()}…`
}

/**
 * Входы узла: «название»; без названия, от внешней стороны — «от сторона»; без названия от
 * процесса (или без второй стороны) — связь «без содержания», в `blank`.
 */
export function inputLines(node: ModelNode, visible: (item: ModelIoItem) => boolean): IoLines {
  const names: string[] = []
  let blank = 0
  for (const item of node.inputs.filter(visible)) {
    const name = item.name.trim()
    if (name) names.push(`← ${name}`)
    else if (item.counterpart.kind === 'external') names.push(`← от ${item.counterpart.text}`)
    else blank += 1
  }
  return { names, blank }
}

/**
 * Выходы узла (спринт 43, ADR-33): выходы справочника с видимыми передачами — каждый один раз, по
 * `sort`, сколько бы последователей его ни получали; затем передачи без выхода справочника — по
 * одной. Без названия: внешней стороне — «сторона», процессу или без получателя — в `blank`.
 */
export function outputLines(node: ModelNode, visible: (item: ModelIoItem) => boolean): IoLines {
  const shown = node.outgoing.filter(visible)
  const ids = new Set(shown.map((item) => item.outputId))
  const own = node.outputs.filter((o) => ids.has(o.id))
  const listed = new Set(own.map((o) => o.id))
  const names = own.map((o) => `→ ${o.name}`)
  let blank = 0
  for (const item of shown) {
    if (item.outputId !== null && listed.has(item.outputId)) continue
    const name = item.name.trim()
    if (name) names.push(`→ ${name}`)
    else if (item.counterpart.kind === 'external') names.push(`→ ${item.counterpart.text}`)
    else blank += 1
  }
  return { names, blank }
}

/**
 * Текст узла сверху вниз. Сжатый вид (без `expanded`): код, название, владелец — всегда.
 * Расширенный: код, название, «в составе …», владелец (`owner`), «Входы» и «Выходы» (`io`; не
 * больше `MODEL.ioLines` строк и «ещё K», связи без содержания — одной строкой последней) и
 * выходы без передач блоком «Не используется» (спринт 43). Связи с внешней стороной входят в
 * разделы только с переключателем `external`.
 */
function contentOf(node: ModelNode, fields: ReadonlySet<ViewFieldKey>): Content {
  const width = MODEL.colW - MODEL.textX - MODEL.padX
  const expanded = fields.has('expanded')
  const lines: ContentLine[] = []
  let y: number = MODEL.padY
  const add = (
    kind: LModelText['kind'],
    text: string,
    lh: number,
    size: number,
    bold = false,
    section?: LModelText['section'],
  ) => {
    // базовая линия: 13 от верха строки
    lines.push({ kind, text, dy: y + 13, size, bold, ...(section ? { section } : {}) })
    y += lh
  }
  const small = (
    kind: LModelText['kind'],
    text: string,
    bold = false,
    section?: LModelText['section'],
  ) => add(kind, text, MODEL.lineLh, FS.caption, bold, section)

  add('code', displayCode(node.process), MODEL.codeH, FS.caption, true)
  for (const text of wrapText(node.process.name, width, FS.body, true, MODEL.nameLines))
    add('name', text, MODEL.nameLh, FS.body, true)
  if (expanded && node.parent) {
    const text = `в составе ${node.parent.code} — ${node.parent.name}`
    for (const line of wrapText(text, width, FS.caption, false, MODEL.parentLines))
      small('parent', line)
  }
  if (!expanded || fields.has('owner')) {
    y += MODEL.blockGap
    const owner = `Владелец: ${node.process.owner?.trim() || '—'}`
    for (const text of wrapText(owner, width, FS.caption, false, MODEL.ownerLines))
      small('owner', text)
  }
  if (expanded && fields.has('io')) {
    const visible = (item: ModelIoItem) => fields.has('external') || !item.external
    const sections = [
      ['ВХОДЫ', 'Входы', 'inputs', inputLines(node, visible)],
      ['ВЫХОДЫ', 'Выходы', 'outputs', outputLines(node, visible)],
    ] as const
    for (const [upper, title, section, { names, blank }] of sections) {
      y += MODEL.blockGap
      if (names.length === 0 && blank === 0) {
        add('section', `${title}: —`, MODEL.lineLh, FS.label, true)
        continue
      }
      add('section', `${upper} · ${names.length}`, MODEL.lineLh, FS.label, true)
      for (const name of names.slice(0, MODEL.ioLines)) small('io', oneLine(name, width))
      if (names.length > MODEL.ioLines)
        small('more', `ещё ${names.length - MODEL.ioLines}`, false, section)
      if (blank > 0) small('blank', `Связи без содержания: ${blank}`)
    }
    const unused = node.outputs.filter((o) => !o.used)
    if (unused.length > 0) {
      y += MODEL.blockGap
      small('unused', unused.length > 1 ? 'Не используются' : 'Не используется', true)
      for (const o of unused.slice(0, MODEL.ioLines)) small('unused', oneLine(o.name, width))
      if (unused.length > MODEL.ioLines)
        small('more', `ещё ${unused.length - MODEL.ioLines}`, false, 'unused')
    }
  }
  return { lines, h: y + MODEL.padY }
}

/** Высота узла с одной строкой названия — пустой ряд не схлопывается. */
const MIN_ROW_H = MODEL.padY * 2 + MODEL.codeH + MODEL.nameLh

const even = (n: number): number => 2 * Math.ceil(n / 2)

/** Строки узла: блок текста — по центру высоты узла. */
function nodeLines(content: Content, x: number, y: number, h: number): LModelText[] {
  const left = x + MODEL.textX
  const top = y + Math.floor((h - content.h) / 2)
  return content.lines.map(({ dy, ...line }) => ({ ...line, x: left, y: top + dy }))
}

/**
 * Маркеры строки кода, прижаты вправо: у правого края — «⚠ N» неиспользуемых выходов (всегда),
 * левее — точки по видам (веха, контроль, решение; с переключателем `points`). Строка есть у
 * каждого узла, код короткий — высота узла от маркеров не зависит.
 */
function nodeMarkers(
  node: ModelNode,
  x: number,
  top: number,
  points: boolean,
): { markers: LModelMarker[]; unused: LModelUnused | null } {
  let right = x + MODEL.colW - MODEL.padX
  const y = top + MODEL.padY + (MODEL.codeH - MARKER) / 2
  let unused: LModelUnused | null = null
  if (node.unusedOutputs > 0) {
    right -= markerWidth(node.unusedOutputs, true)
    unused = { x: right, y, count: node.unusedOutputs }
    right -= MARKER_GAP
  }
  const groups = points
    ? KIND_ORDER.map((kind) => {
        const items = node.points.filter((p) => p.kind === kind)
        return { kind, count: items.length, numbered: items.length > 1 }
      }).filter((g) => g.count > 0)
    : []
  const markers: LModelMarker[] = []
  for (const { kind, count, numbered } of [...groups].reverse()) {
    right -= markerWidth(count, numbered)
    markers.unshift({ kind, x: right, y, count, numbered })
    right -= MARKER_GAP
  }
  return { markers, unused }
}

export function buildModelLayout(graph: ModelGraph, options: ModelLayoutOptions = {}): ModelLayout {
  if (graph.nodes.length === 0)
    return {
      width: 0,
      height: 0,
      cols: 0,
      start: { x: 0, y: 0 },
      nodes: [],
      edges: [],
      junctions: [],
    }
  const fields = options.fields ?? NO_VIEW_FIELDS
  // ранжирование — по рёбрам этого графа: после «Скрыть неактивные» обратные рёбра другие
  const ranking = rankGraph(
    graph.nodes.map((n) => n.number),
    graph.edges,
  )
  const graphEdges = graph.edges.map((e) => ({ ...e, back: ranking.back.has(e.id) }))
  const cells = new Map<string, Cell>(
    graph.nodes.map((n) => [
      n.number,
      {
        number: n.number,
        col: ranking.col.get(n.number) ?? 0,
        row: ranking.row.get(n.number) ?? 0,
      },
    ]),
  )
  const cellList = [...cells.values()]
  const cols = Math.max(...cellList.map((c) => c.col)) + 1
  const rows = Math.max(...cellList.map((c) => c.row)) + 1
  const contents = new Map(graph.nodes.map((n) => [n.number, contentOf(n, fields)]))

  // порты и горизонтальные коридоры → высоты узлов и рядов, все координаты Y; высоты чётные:
  // узел стоит по центру ряда на целых координатах
  const plan = planRoutes(cells, graphEdges, rows)
  const nodeH = new Map<string, number>()
  const rowH = Array.from({ length: rows }, () => even(MIN_ROW_H))
  for (const cell of cellList) {
    const ports = portsHeight(plan.half.get(cell.number) ?? 0)
    const h = even(Math.max(contents.get(cell.number)?.h ?? 0, ports))
    nodeH.set(cell.number, h)
    rowH[cell.row] = Math.max(rowH[cell.row], h)
  }
  const rowY: number[] = []
  const hY: number[] = []
  let y = 0
  for (let row = 0; row <= rows; row++) {
    hY[row] = y
    y += corridorH(plan.hTracks[row])
    if (row < rows) {
      rowY[row] = y
      y += rowH[row]
    }
  }
  const height = y

  // вертикальные коридоры → координаты X
  const trunks = packTrunks(plan, { rowY, rowH, hY }, cols)
  const colX: number[] = []
  const vX: number[] = []
  let x = 0
  for (let col = 0; col <= cols; col++) {
    vX[col] = x
    x += corridorW(trunks.vTracks[col])
    if (col < cols) {
      colX[col] = x
      x += MODEL.colW
    }
  }
  const width = x

  const nodes: LModelNode[] = graph.nodes.flatMap((node) => {
    const cell = cells.get(node.number)
    const content = contents.get(node.number)
    const h = nodeH.get(node.number)
    if (!cell || !content || h === undefined) return []
    const y = rowY[cell.row] + (rowH[cell.row] - h) / 2
    const box = { x: colX[cell.col], y, w: MODEL.colW, h }
    // верх блока текста — как в `nodeLines`
    const top = box.y + Math.floor((box.h - content.h) / 2)
    return [
      {
        number: node.number,
        process: node.process,
        tone: node.tone,
        col: cell.col,
        row: cell.row,
        ...box,
        lines: nodeLines(content, box.x, box.y, box.h),
        plate: {
          x: box.x + MODEL.textX - MODEL.plateX,
          y: top + MODEL.padY,
          w: textWidth(displayCode(node.process), FS.caption, true) + 2 * MODEL.plateX,
          h: MODEL.codeH,
        },
        ...nodeMarkers(node, box.x, top, fields.has('points')),
      },
    ]
  })

  let first: LModelNode | undefined
  for (const n of nodes) if (n.col === 0 && (!first || n.row < first.row)) first = n
  const edges = traceEdges(plan, trunks, { colW: MODEL.colW, colX, vX, rowY, rowH, hY })
  return {
    width,
    height,
    start: first ? { x: first.x, y: first.y + first.h / 2 } : { x: 0, y: 0 },
    nodes,
    edges,
    junctions: junctionsOf(edges),
    cols,
  }
}
