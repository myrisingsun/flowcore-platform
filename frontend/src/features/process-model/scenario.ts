import type { Flow, ProcessConditions } from '../../api/processModel'
import type { ConditionLookup, Selection } from './conditions'
import type { ModelGraph } from './graph'
import { rankGraph } from './rank'

/**
 * Сценарий схемы процессной модели (спринт 39, ADR-29): какие процессы и связи активны при
 * выбранных значениях условий. Чистые функции, расчёт — только на клиенте; раскладку не меняют
 * (результат идёт в стили), кроме «Скрыть неактивные» — тогда на вход раскладки идёт граф без
 * неактивных узлов и связей (`hideInactive`).
 *
 * Элемент активен, если по каждому его условию значение не выбрано или выбранное входит в его
 * набор. Процесс неактивен и тогда, когда неактивен любой его предок — процесс перечня, номер
 * которого — начало номера процесса («2.1» для «2.1.5.1», даже если «2.1.5» в перечне нет).
 * Связь неактивна, если не
 * выполнены её собственные условия или неактивен её конец-процесс; внешняя сторона, пустой конец
 * и «разрыв» (процесса нет в перечне) неактивными не бывают.
 */

/** Пунктир неактивного по сценарию: стрелка и рамка узла (экран и PDF — тот же рисунок). */
export const INACTIVE_DASH = { edge: '5 4', node: '6 4' } as const

/** Процесс перечня: номер; предки — по началу номера («2.1.5» → «2.1»). */
export interface ScenarioProcess {
  number: string
}

export type ScenarioFlow = Pick<
  Flow,
  | 'id'
  | 'source_number'
  | 'source_missing'
  | 'target_number'
  | 'target_missing'
  | 'condition_value_ids'
>

export interface ScenarioInput {
  processes: readonly ScenarioProcess[]
  flows: readonly ScenarioFlow[]
  /** условия процессов; строки «разрывов» (`process_missing`) не действуют */
  processConditions: readonly Pick<
    ProcessConditions,
    'process_number' | 'value_ids' | 'process_missing'
  >[]
  lookup: ConditionLookup
}

export interface Activity {
  /** неактивные процессы: свои условия не выполнены или неактивен предок */
  inactiveProcesses: ReadonlySet<string>
  /** процессы с невыполненными собственными условиями → id таких условий (порядок справочника) */
  failing: ReadonlyMap<string, readonly number[]>
  /** неактивные связи */
  inactiveFlows: ReadonlySet<number>
}

/** Набор значений элемента по условиям: id условия → допустимые id значений. */
function setsOf(ids: readonly number[], lookup: ConditionLookup): Map<number, Set<number>> {
  const sets = new Map<number, Set<number>>()
  for (const id of ids) {
    const condition = lookup.values.get(id)?.condition_id
    if (condition === undefined) continue
    const set = sets.get(condition) ?? new Set<number>()
    set.add(id)
    sets.set(condition, set)
  }
  return sets
}

/** Условия набора, не выполненные при выборе, — в порядке справочника. */
function failed(
  sets: ReadonlyMap<number, ReadonlySet<number>>,
  selection: Selection,
  lookup: ConditionLookup,
): number[] {
  const out: number[] = []
  for (const [condition, allowed] of sets) {
    const chosen = selection.get(condition)
    if (chosen !== undefined && !allowed.has(chosen)) out.push(condition)
  }
  const at = (condition: number) => {
    const first = lookup.conditions.get(condition)?.values[0]
    return first ? (lookup.order.get(first.id) ?? 0) : 0
  }
  return out.sort((a, b) => at(a) - at(b) || a - b)
}

/** Все условия набора выполнены при выборе; без условий — всегда. */
export const conditionsMet = (
  ids: readonly number[],
  selection: Selection,
  lookup: ConditionLookup,
): boolean => failed(setsOf(ids, lookup), selection, lookup).length === 0

/** Активность процессов и связей при выборе; пустой выбор — активно всё. */
export function scenarioActivity(input: ScenarioInput, selection: Selection): Activity {
  const { lookup } = input
  const numbers = new Set(input.processes.map((p) => p.number))
  // условия одного процесса могут прийти несколькими строками — объединяются
  const own = new Map<string, number[]>()
  for (const row of input.processConditions) {
    if (row.process_missing || !numbers.has(row.process_number)) continue
    own.set(row.process_number, [...(own.get(row.process_number) ?? []), ...row.value_ids])
  }
  const failing = new Map<string, number[]>()
  if (selection.size > 0)
    for (const [number, ids] of own) {
      const bad = failed(setsOf(ids, lookup), selection, lookup)
      if (bad.length > 0) failing.set(number, bad)
    }

  // процесс неактивен, если не выполнены условия его самого или процесса с началом его номера:
  // «2.1.5.1» → «2.1.5», «2.1», «2»; пропуск в цепочке (процесса «2.1.5» нет) её не обрывает
  const inactive = (number: string): boolean => {
    const parts = number.split('.')
    for (let depth = parts.length; depth > 0; depth--)
      if (failing.has(parts.slice(0, depth).join('.'))) return true
    return false
  }
  const inactiveProcesses = new Set<string>()
  for (const number of numbers) if (inactive(number)) inactiveProcesses.add(number)

  const endInactive = (number: string | null, missing: boolean) =>
    number !== null && !missing && inactiveProcesses.has(number)
  const inactiveFlows = new Set<number>()
  for (const f of input.flows) {
    if (
      endInactive(f.source_number, f.source_missing) ||
      endInactive(f.target_number, f.target_missing) ||
      (selection.size > 0 &&
        failed(setsOf(f.condition_value_ids, lookup), selection, lookup).length > 0)
    )
      inactiveFlows.add(f.id)
  }
  return { inactiveProcesses, failing, inactiveFlows }
}

/** Активных и всего — у стрелки (связей) и узла (подпроцессов). */
export interface ActiveCount {
  active: number
  total: number
}

/**
 * Сценарий на схеме по связям (спринт 42, ADR-31; правила ADR-29). Узел неактивен, если неактивен
 * его процесс (в том числе по предку). Стрелка — по её связям: неактивна, если неактивны все
 * (связь — по своим условиям и по неактивному концу); «активных / всего» — у стрелки со смешанной
 * активностью. У активного узла — «активных подпроцессов N из M», если активны не все его
 * подпроцессы следующего уровня (дети процесса узла).
 */
export interface LevelScenario {
  inactiveNodes: ReadonlySet<string>
  inactiveEdges: ReadonlySet<string>
  /** стрелки со смешанной активностью */
  mixedEdges: ReadonlyMap<string, ActiveCount>
  /** активные узлы с неактивными подпроцессами */
  subprocesses: ReadonlyMap<string, ActiveCount>
}

export function levelScenario(
  graph: Pick<ModelGraph, 'nodes' | 'edges'>,
  activity: Activity,
): LevelScenario {
  const off = activity.inactiveProcesses
  const inactiveNodes = new Set(
    graph.nodes.filter((n) => off.has(n.process.number)).map((n) => n.number),
  )
  const inactiveEdges = new Set<string>()
  const mixedEdges = new Map<string, ActiveCount>()
  for (const edge of graph.edges) {
    const total = edge.flowIds.length
    const active = edge.flowIds.filter((id) => !activity.inactiveFlows.has(id)).length
    if (active === 0) inactiveEdges.add(edge.id)
    else if (active < total) mixedEdges.set(edge.id, { active, total })
  }
  const subprocesses = new Map<string, ActiveCount>()
  for (const node of graph.nodes) {
    if (inactiveNodes.has(node.number)) continue
    const total = node.process.children.length
    const active = node.process.children.filter((c) => !off.has(c.number)).length
    if (active < total) subprocesses.set(node.number, { active, total })
  }
  return { inactiveNodes, inactiveEdges, mixedEdges, subprocesses }
}

/**
 * «Скрыть неактивные» (ADR-29: скрываются неактивные узлы и стрелки, и только они): на вход — граф
 * по всем связям контура. Убираются узлы неактивных процессов и неактивные связи — из входов и
 * выходов узлов и из стрелок (стрелка остаётся со своими активными связями, без них — убирается).
 * Активный процесс, у которого остались только неактивные связи, остаётся узлом — без стрелок.
 * Обратные рёбра — по ранжированию оставшегося графа; раскладка — заново по нему. Список «Не
 * связаны» не меняется.
 */
export function hideInactive(graph: ModelGraph, activity: Activity): ModelGraph {
  const off = activity.inactiveProcesses
  const on = (id: number) => !activity.inactiveFlows.has(id)
  const nodes = graph.nodes
    .filter((n) => !off.has(n.process.number))
    .map((n) => ({
      ...n,
      inputs: n.inputs.filter((item) => on(item.flowId)),
      outgoing: n.outgoing.filter((item) => on(item.flowId)),
    }))
  const keep = new Set(nodes.map((n) => n.number))
  const kept = graph.edges.flatMap((e) => {
    if (!keep.has(e.source) || !keep.has(e.target)) return []
    const flowIds = e.flowIds.filter(on)
    return flowIds.length > 0 ? [{ ...e, flowIds, count: flowIds.length }] : []
  })
  const { back } = rankGraph([...keep], kept)
  const edges = kept.map((e) => ({ ...e, back: back.has(e.id) }))
  return { ...graph, nodes, edges }
}
