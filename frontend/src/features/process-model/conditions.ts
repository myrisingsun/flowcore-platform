import type { Condition, ConditionValue, Scenario } from '../../api/processModel'

/**
 * Условия процессной модели (спринт 39, ADR-29): справочник по id, наборы значений элемента по
 * условиям, выбор сценария «условие → значение» и подписи. Чистые функции. Названия условий,
 * значений и сценариев — свободные тексты: в адрес страницы идут только id (`selectionIds`).
 */

/** Выбор сценария: id условия → id выбранного значения; условия нет — «Любое». */
export type Selection = ReadonlyMap<number, number>

export const EMPTY_SELECTION: Selection = new Map()

/** Справочник по id: значение → условие и место значения в порядке справочника. */
export interface ConditionLookup {
  conditions: ReadonlyMap<number, Condition>
  values: ReadonlyMap<number, ConditionValue>
  /** порядок значения в справочнике: условия по `sort`, значения условия по `sort` */
  order: ReadonlyMap<number, number>
}

const bySort = <T extends { sort: number; id: number }>(a: T, b: T) =>
  a.sort - b.sort || a.id - b.id

/** Условия в порядке справочника, значения каждого — тоже. */
export function sortedConditions(conditions: readonly Condition[]): Condition[] {
  return [...conditions].sort(bySort).map((c) => ({ ...c, values: [...c.values].sort(bySort) }))
}

export function conditionLookup(conditions: readonly Condition[]): ConditionLookup {
  const sorted = sortedConditions(conditions)
  const values = new Map<number, ConditionValue>()
  const order = new Map<number, number>()
  for (const c of sorted)
    for (const v of c.values) {
      values.set(v.id, v)
      order.set(v.id, order.size)
    }
  return { conditions: new Map(sorted.map((c) => [c.id, c])), values, order }
}

/** id значений, известные справочнику, без повторов, в порядке справочника. */
export function orderValueIds(ids: readonly number[], lookup: ConditionLookup): number[] {
  return [...new Set(ids)]
    .filter((id) => lookup.order.has(id))
    .sort((a, b) => (lookup.order.get(a) ?? 0) - (lookup.order.get(b) ?? 0))
}

/** Условие элемента: набор допустимых значений по условию. */
export interface ConditionGroup {
  condition: Condition
  values: ConditionValue[]
}

/** Значения элемента, сгруппированные по условиям, в порядке справочника; неизвестные id — нет. */
export function conditionGroups(ids: readonly number[], lookup: ConditionLookup): ConditionGroup[] {
  const groups = new Map<number, ConditionGroup>()
  for (const id of orderValueIds(ids, lookup)) {
    const value = lookup.values.get(id)
    const condition = value ? lookup.conditions.get(value.condition_id) : undefined
    if (!value || !condition) continue
    const group = groups.get(condition.id) ?? { condition, values: [] }
    group.values.push(value)
    groups.set(condition.id, group)
  }
  return [...groups.values()]
}

/** Условие словами: «Генподряд: собственный, внешний». */
export const groupText = (group: ConditionGroup): string =>
  `${group.condition.name}: ${group.values.map((v) => v.name).join(', ')}`

/** Условия элемента одной строкой («Генподряд: собственный; Паркинг: есть»); нет — null. */
export function conditionsText(ids: readonly number[], lookup: ConditionLookup): string | null {
  const groups = conditionGroups(ids, lookup)
  return groups.length > 0 ? groups.map(groupText).join('; ') : null
}

/**
 * Выбор из списка id значений (параметр `cond` адреса): неизвестные id отбрасываются; два
 * значения одного условия — остаётся первое.
 */
export function selectionOf(ids: readonly number[], lookup: ConditionLookup): Map<number, number> {
  const out = new Map<number, number>()
  for (const id of ids) {
    const value = lookup.values.get(id)
    if (value && !out.has(value.condition_id)) out.set(value.condition_id, id)
  }
  return out
}

/** Выбор сохранённого сценария: только значения справочника, относящиеся к своему условию. */
export function scenarioSelection(
  scenario: Pick<Scenario, 'values'>,
  lookup: ConditionLookup,
): Map<number, number> {
  const out = new Map<number, number>()
  for (const { condition_id, value_id } of scenario.values) {
    if (lookup.values.get(value_id)?.condition_id === condition_id && !out.has(condition_id))
      out.set(condition_id, value_id)
  }
  return out
}

/** id выбранных значений в порядке справочника — для адреса (`cond`) и тела сценария. */
export function selectionIds(selection: Selection, lookup: ConditionLookup): number[] {
  return orderValueIds([...selection.values()], lookup)
}

/** Тело сценария: пары «условие — значение» в порядке справочника. */
export const scenarioValues = (
  selection: Selection,
  lookup: ConditionLookup,
): Array<{ condition_id: number; value_id: number }> =>
  selectionIds(selection, lookup).flatMap((value_id) => {
    const condition_id = lookup.values.get(value_id)?.condition_id
    return condition_id === undefined ? [] : [{ condition_id, value_id }]
  })

/** Выбор словами: «Генподряд: собственный; Паркинг: есть»; пустой — null. */
export function selectionText(selection: Selection, lookup: ConditionLookup): string | null {
  const pairs = selectionIds(selection, lookup).flatMap((id) => {
    const value = lookup.values.get(id)
    const condition = value ? lookup.conditions.get(value.condition_id) : undefined
    return value && condition ? [`${condition.name}: ${value.name}`] : []
  })
  return pairs.length > 0 ? pairs.join('; ') : null
}

/** Одинаковый выбор. */
export function sameSelection(a: Selection, b: Selection): boolean {
  return a.size === b.size && [...a].every(([c, v]) => b.get(c) === v)
}

/**
 * Число мест, где используется значение или условие: «процессов N, связей M, сценариев K»;
 * артефакты гейтов (ADR-45) — только если есть.
 */
export const usesText = (uses: {
  processes: number
  flows: number
  scenarios: number
  gate_artifacts?: number
}): string =>
  `процессов ${uses.processes}, связей ${uses.flows}, сценариев ${uses.scenarios}${
    uses.gate_artifacts ? `, артефактов гейтов ${uses.gate_artifacts}` : ''
  }`

/** Символы-разделители Excel: в названиях условий и значений запрещены. */
export const SEPARATORS_RE = /[:;|]/
export const SEPARATORS_ERROR = 'В названии нельзя использовать «:», «;» и «|»'
