import type { ProcessModel } from '../../api/processModel'
import { compareNumbers } from '../process-model/rank'

/**
 * Где используются записи справочников (спринт 46, ADR-35): чистые функции над ответом
 * `GET /process-model`. Названия записей — свободные тексты, дальше состояния страницы не идут.
 */

/** Получатель передачи: процесс (с внешней стороной-источником или без) либо внешняя сторона. */
export type Receiver = { number: string; fromParty?: string } | { party: string }

export interface ArtifactUsage {
  /** процессы, у которых есть выход с этой записью */
  creators: string[]
  receivers: Receiver[]
  /** передач с записью */
  flows: number
  /** процессов затронуто — как считает сервер (`impact`) */
  processes: string[]
  /** коды гейтов, где запись — артефакт (ADR-45), по порядку гейтов */
  gates: string[]
}

export interface PartyUsage {
  /** процессы, у которых сторона — получатель */
  sendTo: string[]
  /** процессы, у которых сторона — источник */
  receiveFrom: string[]
  /** передач со стороной */
  flows: number
  /** процессов затронуто — как считает сервер (`impact`) */
  processes: string[]
}

/** Номера без повторов в порядке номеров. */
const sorted = (numbers: Iterable<string>): string[] => [...new Set(numbers)].sort(compareNumbers)

function bucket<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key)
  if (!list) map.set(key, (list = []))
  return list
}

function receiverOrder(a: Receiver, b: Receiver): number {
  if ('party' in a || 'party' in b) {
    if ('party' in a && 'party' in b) return a.party.localeCompare(b.party, 'ru')
    return 'party' in a ? 1 : -1
  }
  return (
    compareNumbers(a.number, b.number) ||
    Number(a.fromParty !== undefined) - Number(b.fromParty !== undefined) ||
    (a.fromParty ?? '').localeCompare(b.fromParty ?? '', 'ru')
  )
}

/** Использование записей «Документы и информация» по id. */
export function artifactUsage(model: ProcessModel): Map<number, ArtifactUsage> {
  const creators = new Map<number, string[]>()
  const flows = new Map<number, ProcessModel['flows']>()
  for (const o of model.outputs) bucket(creators, o.artifact_id).push(o.process_number)
  for (const f of model.flows) if (f.artifact_id !== null) bucket(flows, f.artifact_id).push(f)
  const gates = new Map<number, string[]>()
  for (const g of model.gates ?? [])
    for (const a of g.artifacts) bucket(gates, a.artifact_id).push(g.code)

  const result = new Map<number, ArtifactUsage>()
  for (const id of new Set([...creators.keys(), ...flows.keys(), ...gates.keys()])) {
    const own = creators.get(id) ?? []
    const list = flows.get(id) ?? []
    const receivers = new Map<string, Receiver>()
    const touched = [...own]
    for (const f of list) {
      // сервер считает процесс передачи: источник, а если источник не процесс — получатель
      touched.push(f.source_number ?? f.target_number ?? '')
      if (f.target_number !== null) {
        const fromParty = f.source_number === null ? (f.source_text ?? undefined) : undefined
        const receiver: Receiver =
          fromParty === undefined
            ? { number: f.target_number }
            : { number: f.target_number, fromParty }
        receivers.set(`n\u0000${f.target_number}\u0000${fromParty ?? ''}`, receiver)
      } else if (f.target_text !== null) {
        receivers.set(`p\u0000${f.target_text}`, { party: f.target_text })
      }
    }
    result.set(id, {
      creators: sorted(own),
      receivers: [...receivers.values()].sort(receiverOrder),
      flows: list.length,
      processes: sorted(touched.filter((n) => n !== '')),
      gates: gates.get(id) ?? [],
    })
  }
  return result
}

/** Использование внешних сторон по id. */
export function partyUsage(model: ProcessModel): Map<number, PartyUsage> {
  const sendTo = new Map<number, string[]>()
  const receiveFrom = new Map<number, string[]>()
  const count = new Map<number, number>()
  for (const f of model.flows) {
    for (const id of new Set([f.source_party_id, f.target_party_id])) {
      if (id !== null) count.set(id, (count.get(id) ?? 0) + 1)
    }
    if (f.target_party_id !== null && f.source_number !== null)
      bucket(sendTo, f.target_party_id).push(f.source_number)
    if (f.source_party_id !== null && f.target_number !== null)
      bucket(receiveFrom, f.source_party_id).push(f.target_number)
  }
  const result = new Map<number, PartyUsage>()
  for (const [id, flows] of count) {
    const to = sorted(sendTo.get(id) ?? [])
    const from = sorted(receiveFrom.get(id) ?? [])
    result.set(id, { sendTo: to, receiveFrom: from, flows, processes: sorted([...to, ...from]) })
  }
  return result
}

/** Процессы, у которых есть контрольная точка, по id точки. */
export function pointUsage(model: ProcessModel): Map<number, string[]> {
  const byPoint = new Map<number, string[]>()
  for (const p of model.process_points) bucket(byPoint, p.control_point_id).push(p.process_number)
  return new Map([...byPoint].map(([id, numbers]) => [id, sorted(numbers)]))
}

/** Процессы и передачи с любым значением условия, по id условия. */
export function conditionUsage(
  model: ProcessModel,
): Map<number, { processes: string[]; flows: number }> {
  const owner = new Map<number, number>()
  for (const c of model.conditions) for (const v of c.values) owner.set(v.id, c.id)
  const processes = new Map<number, string[]>()
  const flows = new Map<number, number>()
  for (const pc of model.process_conditions) {
    for (const id of new Set(pc.value_ids.map((v) => owner.get(v)))) {
      if (id !== undefined) bucket(processes, id).push(pc.process_number)
    }
  }
  for (const f of model.flows) {
    for (const id of new Set(f.condition_value_ids.map((v) => owner.get(v)))) {
      if (id !== undefined) flows.set(id, (flows.get(id) ?? 0) + 1)
    }
  }
  const result = new Map<number, { processes: string[]; flows: number }>()
  for (const id of new Set([...processes.keys(), ...flows.keys()])) {
    result.set(id, { processes: sorted(processes.get(id) ?? []), flows: flows.get(id) ?? 0 })
  }
  return result
}

/** Сколько процессов и передач затронет переименование, объединение и удаление записи. */
export function impact(u: ArtifactUsage | PartyUsage): { processes: number; flows: number } {
  return { processes: u.processes.length, flows: u.flows }
}
