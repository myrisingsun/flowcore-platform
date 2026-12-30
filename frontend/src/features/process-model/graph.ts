import type { ProcessNode } from '../../api/processes'
import type {
  ControlPoint,
  ControlPointKind,
  Flow,
  Output,
  ProcessPoint,
} from '../../api/processModel'
import { bandTone, type BandTone } from '../processes/layout'
import { displayCode, flowNameText } from '../processes/model'
import { compareNumbers, rankGraph } from './rank'

export { compareNumbers }

/**
 * Граф схемы процессной модели «по связям» (спринт 42, ADR-31; заменяет полосы и уровни
 * декомпозиции ADR-26/27): узел — процесс любого уровня ≥ 2, конец хотя бы одной связи (с
 * процессом, внешней стороной или без второй стороны). Связи к предкам не поднимаются: связь
 * 2.3.1 → 2.4.2 — ребро между узлами 2.3.1 и 2.4.2. Связи одной упорядоченной пары процессов —
 * одно ребро со счётчиком; обратные рёбра — по ранжированию (`rankGraph`). Граф канонический:
 * узлы, рёбра и «Не связаны» отсортированы, порядок входных данных на результат не влияет.
 */

/**
 * Другая сторона связи во входах и выходах узла: процесс (`number` — номер конца как в связи;
 * `missing` — «разрыв»: процесса с таким номером нет в перечне), внешняя сторона текстом или
 * сторона не указана.
 */
export type ModelCounterpart =
  | { kind: 'process'; number: string; missing: boolean }
  | { kind: 'external'; text: string }
  | { kind: 'none' }

/**
 * Вход или выход узла — одна связь. Название и внешняя сторона — свободные тексты (ADR-25):
 * могут содержать ФИО, в адрес страницы, localStorage и консоль не попадают.
 */
export interface ModelIoItem {
  /** id связи */
  flowId: number
  /** выход справочника, передачей которого является связь (спринт 43, ADR-33); null — без выхода */
  outputId: number | null
  /** название выхода; пустое показывается как «Без названия» (`flowNameText`) */
  name: string
  /** связь запускает процесс-получатель */
  isTrigger: boolean
  /** для входа — источник, для выхода — получатель */
  counterpart: ModelCounterpart
  /** другая сторона — внешняя (`counterpart.kind === 'external'`): переключатель «Внешние стороны» */
  external: boolean
}

/**
 * Выход процесса из справочника (спринт 43, ADR-33). `used` — у выхода есть хотя бы одна передача
 * (связь с этим `output_id`): процессу, внешней стороне или номеру вне перечня; иначе выход «не
 * используется». Название — свободный текст (может содержать ФИО): в адрес страницы,
 * localStorage и консоль не попадает.
 */
export interface ModelOutputItem {
  id: number
  name: string
  used: boolean
}

/**
 * Контрольная точка процесса (спринт 38, ADR-28): привязка точки к процессу — у его узла схемы
 * или строки списка «Не связаны» (спринт 42: без подъёма к предку). Без названия: оно — в
 * справочнике по `pointId`.
 */
export interface ModelPointItem {
  /** id привязки */
  linkId: number
  /** id точки справочника */
  pointId: number
  kind: ControlPointKind
  /** номер процесса привязки */
  number: string
}

export interface ModelNode {
  number: string
  process: ProcessNode
  /** тон типа процесса (корня ветки) */
  tone: BandTone
  /**
   * родитель уровня 2 для узла глубже 2: «в составе Д.3 — название» (`code` — код по карте,
   * `displayCode`); иначе null
   */
  parent: { number: string; code: string; name: string } | null
  /** входы: связи с получателем — этот процесс, по `sort` и id связи */
  inputs: ModelIoItem[]
  /** исходящие связи (передачи): источник — этот процесс, порядок — как у входов */
  outgoing: ModelIoItem[]
  /** выходы процесса из справочника по `sort` и id, с признаком «используется» (спринт 43) */
  outputs: ModelOutputItem[]
  /** выходов без передач — маркер «⚠ N» узла (спринт 43); выходов нет — 0 */
  unusedOutputs: number
  /** свои контрольные точки — по `sort` и id привязки */
  points: ModelPointItem[]
}

/** Строка раздела «Выходы»: выход справочника или передачи без выхода (по названию). */
export interface OutputRow {
  key: string
  name: string
  output: ModelOutputItem | null
  transfers: ModelIoItem[]
}

/**
 * Строки «Выходов» узла, как в колонке «Выходы» карточки процесса: выходы справочника по порядку
 * с их передачами, затем передачи без выхода (связь без названия, ADR-31), сгруппированные по
 * названию. Число выходов в панели и в строке пояснения сетки — длина этого списка.
 */
export function outputRows(node: Pick<ModelNode, 'outputs' | 'outgoing'>): OutputRow[] {
  const ids = new Set(node.outputs.map((o) => o.id))
  const rows: OutputRow[] = node.outputs.map((o) => ({
    key: `o:${o.id}`,
    name: o.name,
    output: o,
    transfers: node.outgoing.filter((f) => f.outputId === o.id),
  }))
  const loose = new Map<string, OutputRow>()
  for (const f of node.outgoing) {
    if (f.outputId !== null && ids.has(f.outputId)) continue
    const title = flowNameText(f.name)
    const row = loose.get(title) ?? { key: `n:${title}`, name: f.name, output: null, transfers: [] }
    row.transfers.push(f)
    loose.set(title, row)
  }
  return [...rows, ...loose.values()]
}

export interface ModelEdge {
  /** «источник>получатель» — ключ ребра */
  id: string
  source: string
  target: string
  /** число связей пары */
  count: number
  /** id связей по возрастанию */
  flowIds: number[]
  /** обратное ребро ранжирования: рисуется, но в расчёте колонок не участвует */
  back: boolean
}

export interface ModelGraph {
  /** узлы по номеру процесса */
  nodes: ModelNode[]
  /** рёбра по номеру источника, затем получателя */
  edges: ModelEdge[]
  /** процессы уровня ≥ 2 без связей, по номеру */
  unlinked: ProcessNode[]
  /** номер типа → тон, для легенды; типы в порядке `sort` */
  tones: Array<{ number: string; title: string; tone: BandTone }>
}

export interface ModelGraphOptions {
  /** контрольные точки: справочник и привязки (спринт 38); без ключа — точек нет */
  points?: {
    dictionary: readonly ControlPoint[]
    links: readonly ProcessPoint[]
  }
  /** выходы процессов (спринт 43, ADR-33); без ключа — выходов нет */
  outputs?: readonly Output[]
}

const byOrder = (a: ProcessNode, b: ProcessNode) =>
  a.sort - b.sort || compareNumbers(a.number, b.number)

/** Узел схемы для процесса: сам процесс, если он на схеме; иначе null. */
export function nodeOf(graph: Pick<ModelGraph, 'nodes'>, number: string): string | null {
  return graph.nodes.some((n) => n.number === number) ? number : null
}

/**
 * Контрольные точки по номеру процесса: привязки к процессам перечня (без «разрывов») и точкам
 * справочника, по `sort` и id привязки. Один расчёт для узлов схемы и строк списка «Не связаны».
 */
export function pointItems(
  dictionary: readonly ControlPoint[],
  links: readonly ProcessPoint[],
): Map<string, ModelPointItem[]> {
  const kinds = new Map(dictionary.map((p) => [p.id, p.kind]))
  const out = new Map<string, ModelPointItem[]>()
  for (const link of [...links].sort((a, b) => a.sort - b.sort || a.id - b.id)) {
    const kind = kinds.get(link.control_point_id)
    if (!kind || link.process_missing) continue
    const list = out.get(link.process_number) ?? []
    list.push({
      linkId: link.id,
      pointId: link.control_point_id,
      kind,
      number: link.process_number,
    })
    out.set(link.process_number, list)
  }
  return out
}

/**
 * Выходы по номеру процесса: справочник по `sort` и id, признак «используется» — по связям с
 * `output_id` выхода (получатель любой). Один расчёт для узлов схемы, строк списка «Не связаны»,
 * подсветки и проверки модели.
 */
export function outputItems(
  outputs: readonly Output[],
  flows: readonly Flow[],
): Map<string, ModelOutputItem[]> {
  const used = new Set<number>()
  for (const f of flows) if (f.output_id !== null) used.add(f.output_id)
  const out = new Map<string, ModelOutputItem[]>()
  for (const o of [...outputs].sort((a, b) => a.sort - b.sort || a.id - b.id)) {
    const list = out.get(o.process_number) ?? []
    list.push({ id: o.id, name: o.name, used: used.has(o.id) })
    out.set(o.process_number, list)
  }
  return out
}

/** Число выходов без передач. */
export const unusedCount = (items: readonly ModelOutputItem[]): number =>
  items.filter((o) => !o.used).length

/** Сторона связи как «другая сторона» входа или выхода. */
function counterpartOf(
  number: string | null,
  text: string | null,
  missing: boolean,
): ModelCounterpart {
  if (number) return { kind: 'process', number, missing }
  const external = text?.trim()
  return external ? { kind: 'external', text: external } : { kind: 'none' }
}

export function buildModelGraph(
  tree: readonly ProcessNode[],
  flows: readonly Flow[],
  options: ModelGraphOptions = {},
): ModelGraph {
  const tones = [...tree].sort(byOrder).map((type, index) => ({
    number: type.number,
    title: type.name || type.kind || type.number,
    tone: bandTone(type, index),
  }))
  const toneOf = new Map(tones.map((t) => [t.number, t.tone]))

  /** Процессы уровня ≥ 2 по номеру. */
  const processes = new Map<string, ProcessNode>()
  const collect = (list: readonly ProcessNode[]) => {
    for (const p of list) {
      if (p.number.includes('.')) processes.set(p.number, p)
      collect(p.children)
    }
  }
  collect(tree)

  const nodes = new Map<string, ModelNode>()
  /** Узел конца связи: процесс уровня ≥ 2 из перечня; «разрыв», тип и пустая сторона — нет. */
  const end = (number: string | null, missing: boolean): ModelNode | undefined => {
    if (!number || missing) return undefined
    const known = nodes.get(number)
    if (known) return known
    const process = processes.get(number)
    if (!process) return undefined
    const parts = number.split('.')
    const top = parts.length > 2 ? processes.get(`${parts[0]}.${parts[1]}`) : undefined
    const node: ModelNode = {
      number,
      process,
      tone: toneOf.get(parts[0]) ?? 'core',
      parent: top ? { number: top.number, code: displayCode(top), name: top.name } : null,
      inputs: [],
      outgoing: [],
      outputs: [],
      unusedOutputs: 0,
      points: [],
    }
    nodes.set(number, node)
    return node
  }

  const pairs = new Map<string, Omit<ModelEdge, 'back'>>()
  const bySort = [...flows].sort((a, b) => a.sort - b.sort || a.id - b.id)
  for (const f of bySort) {
    const source = end(f.source_number, f.source_missing)
    const target = end(f.target_number, f.target_missing)
    const item = { flowId: f.id, outputId: f.output_id, name: f.name, isTrigger: f.is_trigger }
    if (source) {
      const counterpart = counterpartOf(f.target_number, f.target_text, f.target_missing)
      source.outgoing.push({ ...item, counterpart, external: counterpart.kind === 'external' })
    }
    if (target) {
      const counterpart = counterpartOf(f.source_number, f.source_text, f.source_missing)
      target.inputs.push({ ...item, counterpart, external: counterpart.kind === 'external' })
    }
    if (!source || !target || source === target) continue
    const id = `${source.number}>${target.number}`
    const edge = pairs.get(id)
    if (edge) {
      edge.count += 1
      edge.flowIds.push(f.id)
    } else {
      pairs.set(id, { id, source: source.number, target: target.number, count: 1, flowIds: [f.id] })
    }
  }

  // контрольные точки — только у своего процесса; точки процессов без связей в граф не входят
  if (options.points)
    for (const [number, items] of pointItems(options.points.dictionary, options.points.links)) {
      const node = nodes.get(number)
      if (node) node.points = items
    }
  // выходы — только у своего процесса; выходы процессов без связей в граф не входят
  if (options.outputs)
    for (const [number, items] of outputItems(options.outputs, flows)) {
      const node = nodes.get(number)
      if (!node) continue
      node.outputs = items
      node.unusedOutputs = unusedCount(items)
    }

  const sortedNodes = [...nodes.values()].sort((a, b) => compareNumbers(a.number, b.number))
  const unsorted = [...pairs.values()]
  const { back } = rankGraph(
    sortedNodes.map((n) => n.number),
    unsorted,
  )
  const edges: ModelEdge[] = unsorted
    .sort((a, b) => compareNumbers(a.source, b.source) || compareNumbers(a.target, b.target))
    .map((e) => ({ ...e, flowIds: [...e.flowIds].sort((x, y) => x - y), back: back.has(e.id) }))
  const unlinked = [...processes.values()]
    .filter((p) => !nodes.has(p.number))
    .sort((a, b) => compareNumbers(a.number, b.number))
  return { nodes: sortedNodes, edges, unlinked, tones }
}
