import type { DistributionLink, Flow, Output } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { displayCode } from './model'

/**
 * Выходы процесса и наборы связей (спринт 43, ADR-33) — чистые функции для вкладки «Входы и
 * выходы», форм выхода и связи и распределения выходов. Связь A → B — все передачи с
 * `source_number = A` и `target_number = B`; набор связи — `output_id` её передач.
 */

/** Выходы процесса по порядку (`sort`, `id`). */
export function ownOutputs(outputs: readonly Output[], number: string): Output[] {
  return outputs
    .filter((o) => o.process_number === number)
    .sort((a, b) => a.sort - b.sort || a.id - b.id)
}

/** Передачи выхода: процессам и внешним сторонам. */
export const transfersOf = (flows: readonly Flow[], outputId: number): Flow[] =>
  flows.filter((f) => f.output_id === outputId)

/** Передачи связи source → target (оба — процессы). */
export const pairFlows = (flows: readonly Flow[], source: string, target: string): Flow[] =>
  flows.filter((f) => f.source_number === source && f.target_number === target)

/** Набор связи source → target — id выходов её передач. */
export function pairSet(flows: readonly Flow[], source: string, target: string): Set<number> {
  const ids = new Set<number>()
  for (const f of pairFlows(flows, source, target)) if (f.output_id !== null) ids.add(f.output_id)
  return ids
}

/**
 * Последователи-процессы: получатели связей процесса по порядку первой передачи; номер, которого
 * нет в перечне («разрыв»), не входит — у такой связи набор не меняется.
 */
export function successorsOf(flows: readonly Flow[], number: string): string[] {
  const out: string[] = []
  for (const f of flows)
    if (
      f.source_number === number &&
      f.target_number !== null &&
      !f.target_missing &&
      !out.includes(f.target_number)
    )
      out.push(f.target_number)
  return out
}

/** Получатели нового выхода по умолчанию: один последователь — он, несколько — никто. */
export const defaultTargets = (successors: readonly string[]): string[] =>
  successors.length === 1 ? [...successors] : []

/** id в порядке выходов источника; чужие и неизвестные отброшены. */
export const orderedIds = (ids: Iterable<number>, order: readonly Output[]): number[] => {
  const set = new Set(ids)
  return order.filter((o) => set.has(o.id)).map((o) => o.id)
}

export const sameSet = (a: ReadonlySet<number>, b: ReadonlySet<number>): boolean =>
  a.size === b.size && [...a].every((id) => b.has(id))

/**
 * Передачи пары, которые снимет новый набор (`PUT …/links`, ADR-33): передачи выходов вне
 * набора и передачи с названием без выхода (до справочника выходов). Безымянная передача
 * остаётся или становится передачей первого нового выхода — она не снимается.
 */
export const removedBy = (pair: readonly Flow[], checked: ReadonlySet<number>): Flow[] =>
  pair.filter((f) => (f.output_id !== null ? !checked.has(f.output_id) : f.name.trim() !== ''))

/**
 * Передачи-триггеры (`is_trigger`), которые снимет распределение выходов процесса source
 * (`PUT …/distribution`): по каждой изменённой связи — `removedBy` её нового набора.
 */
export const lostTriggers = (
  flows: readonly Flow[],
  source: string,
  links: readonly DistributionLink[],
): Flow[] =>
  links.flatMap((l) =>
    removedBy(pairFlows(flows, source, l.target), new Set(l.output_ids)).filter(
      (f) => f.is_trigger,
    ),
  )

/** Процесс текстом: «код «название»»; нет в перечне — номер. */
export const processName = (number: string, process: ProcessNode | undefined): string =>
  process ? `${displayCode(process)} «${process.name}»` : number

/**
 * Предупреждение о снятии триггера: снимаемая передача запускает процесс-получатель (окно связи,
 * распределение выходов, «Передать…»).
 */
export const triggerWarning = (target: string, process: ProcessNode | undefined): string =>
  `Этот вход запускает процесс ${processName(target, process)} — триггер будет снят`

/**
 * Тело распределения: только последователи, чей набор изменился, — весь новый набор пары в
 * порядке выходов процесса.
 */
export function distributionLinks(
  initial: ReadonlyMap<string, ReadonlySet<number>>,
  draft: ReadonlyMap<string, ReadonlySet<number>>,
  order: readonly Output[],
): DistributionLink[] {
  const links: DistributionLink[] = []
  for (const [target, ids] of draft)
    if (!sameSet(ids, initial.get(target) ?? new Set()))
      links.push({ target, output_ids: orderedIds(ids, order) })
  return links
}

/** «получателю» / «получателям» — дательный падеж после числа. */
export function recipientsWord(n: number): string {
  const tail = n % 100
  return tail % 10 === 1 && tail !== 11 ? 'получателю' : 'получателям'
}

/** Строки столбца «Входы» или «Выходы» перечня: названия по порядку и число связей без содержания. */
export interface IoList {
  names: string[]
  blank: number
}

export interface ProcessIo {
  inputs: IoList
  outputs: IoList
}

/** У процесса нет ни входов, ни выходов. */
export const NO_IO: ProcessIo = {
  inputs: { names: [], blank: 0 },
  outputs: { names: [], blank: 0 },
}

/**
 * Входы и выходы процессов для столбцов перечня (данные `GET /process-model`), подписи — как в
 * узле схемы процессной модели. Вход — название передачи; без названия от внешней стороны —
 * «от <сторона>»; без названия от процесса — связь без содержания. Выходы — выходы процесса по
 * порядку (и неиспользуемые), затем передачи без выхода справочника: название, без названия
 * внешней стороне — «<сторона>», процессу — связь без содержания. Тексты могут содержать ФИО —
 * только на странице, не в адрес, хранилища и консоль.
 */
export function processIo(
  flows: readonly Flow[],
  outputs: readonly Output[],
): Map<string, ProcessIo> {
  const map = new Map<string, ProcessIo>()
  const of = (number: string): ProcessIo => {
    let io = map.get(number)
    if (!io) {
      io = { inputs: { names: [], blank: 0 }, outputs: { names: [], blank: 0 } }
      map.set(number, io)
    }
    return io
  }
  const sorted = [...outputs].sort((a, b) => a.sort - b.sort || a.id - b.id)
  const own = new Set<number>()
  for (const o of sorted) {
    of(o.process_number).outputs.names.push(o.name)
    own.add(o.id)
  }
  for (const f of flows) {
    const name = f.name.trim()
    if (f.target_number !== null) {
      const list = of(f.target_number).inputs
      const party = f.source_number === null ? (f.source_text ?? '').trim() : ''
      if (name) list.names.push(name)
      else if (party) list.names.push(`от ${party}`)
      else list.blank += 1
    }
    if (f.source_number !== null && (f.output_id === null || !own.has(f.output_id))) {
      const list = of(f.source_number).outputs
      const party = f.target_number === null ? (f.target_text ?? '').trim() : ''
      if (name) list.names.push(name)
      else if (party) list.names.push(party)
      else list.blank += 1
    }
  }
  return map
}
