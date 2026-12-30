import type { Gate, GateArtifact } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { conditionsText, type ConditionLookup, type Selection } from './conditions'
import { ownerRelation } from './highlight'
import { conditionsMet } from './scenario'

/**
 * Артефакты гейта при выбранном сценарии (спринт 59, ADR-47). Счётчик на карточке гейта, в окне
 * этапа, в паспорте и в строке пояснения — длина одного и того же `required`. Чистые функции.
 */

export interface GateItem {
  artifact: GateArtifact
  /** процесс-источник; нет в перечне или не указан — null */
  source: ProcessNode | null
  /** артефакт нужен, а его источник в сценарии не действует */
  stopped: boolean
  /** условия словами; без условий — null */
  when: string | null
}

export interface GateState {
  /** обязательные при выбранных значениях; без условия — всегда */
  required: GateItem[]
  /** не требуются в сценарии */
  skipped: GateItem[]
  /** процессы-источники обязательных артефактов */
  sources: ReadonlySet<string>
  /** владельцы источников: по процессу на владельца, в порядке артефактов */
  owners: ProcessNode[]
}

export interface GateContext {
  selection: Selection
  lookup: ConditionLookup
  index: ReadonlyMap<string, ProcessNode>
  inactive: ReadonlySet<string>
}

export function gateState(gate: Gate, context: GateContext): GateState {
  const { selection, lookup, index, inactive } = context
  const required: GateItem[] = []
  const skipped: GateItem[] = []
  for (const artifact of gate.artifacts) {
    const number = artifact.source_missing ? null : artifact.source_number
    const source = number === null ? null : (index.get(number) ?? null)
    const needed = conditionsMet(artifact.condition_value_ids, selection, lookup)
    ;(needed ? required : skipped).push({
      artifact,
      source,
      stopped: needed && source !== null && inactive.has(source.number),
      when: conditionsText(artifact.condition_value_ids, lookup),
    })
  }
  const processes = required.flatMap((item) => item.source ?? [])
  const owners: ProcessNode[] = []
  for (const p of processes)
    if (ownerRelation(p, p) === 'same' && !owners.some((o) => ownerRelation(o, p) === 'same'))
      owners.push(p)
  return { required, skipped, sources: new Set(processes.map((p) => p.number)), owners }
}

/** Документ процесса для гейта; `needed` — нужен при выбранном сценарии. */
export interface GateDocument {
  gate: Gate
  item: GateItem
  needed: boolean
}

/** Что процесс даёт гейтам — из тех же состояний, что счётчики гейтов. */
export function gateDocuments(
  number: string,
  gates: readonly Gate[],
  states: ReadonlyMap<number, GateState>,
): GateDocument[] {
  return gates.flatMap((gate) => {
    const { required = [], skipped = [] } = states.get(gate.id) ?? {}
    const own = (items: readonly GateItem[], needed: boolean) =>
      items.filter((i) => i.source?.number === number).map((item) => ({ gate, item, needed }))
    return [...own(required, true), ...own(skipped, false)]
  })
}
