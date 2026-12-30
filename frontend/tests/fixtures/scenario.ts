import type { Condition, Flow, ProcessConditions, Scenario } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'

/**
 * Условия и сценарии (спринт 39) — синтетика: названия «Синт-…» (по ним тесты проверяют, что
 * тексты не покидают страницу), случайные условия процессов и связей с фиксированным зерном.
 */

const uses = { processes: 0, flows: 0, scenarios: 0, gate_artifacts: 0 }

/** Условие со значениями: id значений — `id * 10 + i`. */
export function condition(
  id: number,
  name: string,
  values: string[],
  extra: Partial<Condition> = {},
): Condition {
  return {
    id,
    name,
    description: null,
    sort: id,
    values: values.map((value, i) => ({
      id: id * 10 + i + 1,
      condition_id: id,
      name: value,
      sort: i + 1,
      uses,
    })),
    ...extra,
  }
}

/**
 * Справочник: «Синт-Генподряд» (11 собственный, 12 внешний) с описанием, «Синт-Паркинг» (21 есть,
 * 22 нет), «Синт-Регион» (31 Москва, 32 область, 33 другой).
 */
export function conditionsFixture(): Condition[] {
  return [
    condition(1, 'Синт-Генподряд', ['Синт-собственный', 'Синт-внешний'], {
      description: 'Синт-описание условия',
    }),
    condition(2, 'Синт-Паркинг', ['Синт-есть', 'Синт-нет']),
    condition(3, 'Синт-Регион', ['Синт-Москва', 'Синт-область', 'Синт-другой']),
  ]
}

export const processConditionsRow = (
  number: string,
  value_ids: number[],
  process_missing = false,
): ProcessConditions => ({ process_number: number, value_ids, process_missing })

/** Два сценария: «собственный» (11) и «внешний» (12, паркинг есть — 21). */
export function scenariosFixture(): Scenario[] {
  return [
    {
      id: 1,
      name: 'Синт-Сценарий собственный',
      description: 'Синт-описание сценария',
      sort: 1,
      values: [{ condition_id: 1, value_id: 11 }],
    },
    {
      id: 2,
      name: 'Синт-Сценарий внешний',
      description: null,
      sort: 2,
      values: [
        { condition_id: 1, value_id: 12 },
        { condition_id: 2, value_id: 21 },
      ],
    },
  ]
}

// ---------- случайные условия ----------

export type Rng = () => number

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const int = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1))

export function shuffle<T>(rng: Rng, items: readonly T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = int(rng, 0, i)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Непустое случайное подмножество значений условия. */
function someValues(rng: Rng, c: Condition): number[] {
  const ids = c.values.map((v) => v.id).filter(() => rng() < 0.5)
  return ids.length > 0 ? ids : [c.values[int(rng, 0, c.values.length - 1)].id]
}

/** Условия элемента: одно-два случайных условия, у каждого — непустой набор значений. */
function someConditions(rng: Rng, conditions: readonly Condition[]): number[] {
  return shuffle(rng, conditions)
    .slice(0, int(rng, 1, 2))
    .flatMap((c) => someValues(rng, c))
}

export interface RandomScenario {
  conditions: Condition[]
  processConditions: ProcessConditions[]
  flows: Flow[]
  /** выбор: у каждого условия с вероятностью 1/2 — случайное значение */
  selection: Map<number, number>
}

/**
 * Случайные условия: у ~30 % процессов уровня 2 и ниже и связей — условия; строка «разрыва»
 * (процесса нет в перечне); случайный выбор.
 */
export function randomScenario(
  rng: Rng,
  processes: readonly ProcessNode[],
  flows: readonly Flow[],
): RandomScenario {
  const conditions = conditionsFixture()
  const processConditions = processes
    .filter((p) => p.depth >= 2 && rng() < 0.3)
    .map((p) => processConditionsRow(p.number, someConditions(rng, conditions)))
  processConditions.push(processConditionsRow('9.9', [11], true))
  const withConditions = flows.map((f) =>
    rng() < 0.3 ? { ...f, condition_value_ids: someConditions(rng, conditions) } : f,
  )
  const selection = new Map<number, number>()
  for (const c of conditions)
    if (rng() < 0.5) selection.set(c.id, c.values[int(rng, 0, c.values.length - 1)].id)
  return { conditions, processConditions, flows: withConditions, selection }
}
