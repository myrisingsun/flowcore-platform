import type { Artifact, Flow, Output, Party } from '../../../src/api/processModel'
import { artifact, flow, output, party } from '../../fixtures/processes'

/** Передачи и выходы процессов в памяти мока; ответы читают их на каждый запрос. */
export interface ModelStore {
  flows: Flow[]
  outputs: Output[]
  /** справочники (спринт 45): записи создаются по названию выхода и внешней стороны */
  artifacts?: Artifact[]
  parties?: Party[]
}

/** Ответ мока: статус и тело (204 — без тела). */
export interface ModelReply {
  status: number
  body?: unknown
}

const keyOf = (name: string) => name.trim().toLowerCase()
/** Название в записи справочника — без учёта регистра и повторных пробелов, как на сервере. */
const dictKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
const detail = (status: number, text: string): ModelReply => ({ status, body: { detail: text } })

/**
 * Запись процессной модели, как на сервере (спринт 35, ADR-25; спринт 43, ADR-33): передачи
 * (`/flows`: дубль — 409, запускающий вход у процесса один), выходы (`/outputs`: повтор названия
 * у процесса — 409; удаление оставляет связь без названия), наборы связей (`/links`: лишние
 * передачи удаляются, безымянная остаётся при пустом наборе или становится передачей первого
 * нового выхода) и распределение (`/processes/{n}/distribution`). Не запись процессной модели —
 * null. Синтетика: названия и стороны — «Синт-…».
 */
export function modelWrites(store: ModelStore) {
  let nextId =
    1000 + Math.max(0, ...store.flows.map((f) => f.id), ...store.outputs.map((o) => o.id))
  const outputByName = (number: string, name: string) =>
    store.outputs.find((o) => o.process_number === number && keyOf(o.name) === keyOf(name))
  /** Запись справочника по названию; нет — создаётся (вид не указан). */
  const entryOf = <T extends { id: number; name: string }>(
    list: T[],
    name: string,
    make: (id: number, name: string) => T,
  ): T => {
    const found = list.find((e) => dictKey(e.name) === dictKey(name))
    if (found) return found
    const created = make(nextId++, name.trim())
    list.push(created)
    return created
  }
  const pair = (source: string, target: string) =>
    store.flows.filter((f) => f.source_number === source && f.target_number === target)
  const setOf = (source: string, target: string) =>
    pair(source, target).flatMap((f) => (f.output_id !== null ? [f.output_id] : []))
  /** Запускающий вход у процесса один: отметка переносится. */
  const setTrigger = (target: string | null, id: number | null) => {
    store.flows = store.flows.map((f) =>
      f.target_number === target ? { ...f, is_trigger: f.id === id } : f,
    )
  }
  const applySet = (source: string, target: string, ids: number[]) => {
    const flows = pair(source, target)
    const keep = new Set(ids)
    const have = new Set(setOf(source, target))
    const add = ids.filter((id) => !have.has(id))
    const unnamed = flows.find((f) => f.output_id === null && f.name === '')
    const gone = new Set(
      flows
        .filter((f) => (f.output_id !== null ? !keep.has(f.output_id) : f !== unnamed))
        .map((f) => f.id),
    )
    if (keep.size > 0 && unnamed && add.length === 0) gone.add(unnamed.id)
    store.flows = store.flows.filter((f) => !gone.has(f.id))
    const named = (id: number) => store.outputs.find((o) => o.id === id)?.name ?? ''
    const rest = [...add]
    if (keep.size > 0 && unnamed && rest.length > 0) {
      const first = rest.shift() as number
      store.flows = store.flows.map((f) =>
        f.id === unnamed.id ? { ...f, output_id: first, name: named(first) } : f,
      )
    }
    for (const id of rest)
      store.flows.push(
        flow(nextId++, named(id), { output_id: id, source_number: source, target_number: target }),
      )
    if (keep.size === 0 && !unnamed)
      store.flows.push(flow(nextId++, '', { source_number: source, target_number: target }))
  }

  return (method: string, path: string, body: unknown): ModelReply | null => {
    if (path === '/process-model/flows' && method === 'POST') {
      const data = body as Partial<Flow>
      const twin = store.flows.find(
        (f) =>
          keyOf(f.name) === keyOf(data.name ?? '') &&
          f.source_number === (data.source_number ?? null) &&
          f.target_number === (data.target_number ?? null) &&
          f.source_text === (data.source_text ?? null) &&
          f.target_text === (data.target_text ?? null),
      )
      if (twin) return detail(409, 'Такая связь уже есть')
      const own =
        data.source_number && data.name ? outputByName(data.source_number, data.name) : undefined
      const created = flow(nextId++, data.name ?? '', { ...data, output_id: own?.id ?? null })
      store.flows = [...store.flows, created]
      if (created.is_trigger) setTrigger(created.target_number, created.id)
      return { status: 201, body: created }
    }
    const oneFlow = /^\/process-model\/flows\/(\d+)$/.exec(path)
    if (oneFlow) {
      const id = Number(oneFlow[1])
      const found = store.flows.find((f) => f.id === id)
      if (!found) return detail(404, 'Связь не найдена')
      if (method === 'DELETE') {
        store.flows = store.flows.filter((f) => f.id !== id)
        return { status: 204 }
      }
      const next = { ...found, ...(body as Partial<Flow>) }
      store.flows = store.flows.map((f) => (f.id === id ? next : f))
      if (next.is_trigger) setTrigger(next.target_number, id)
      return { status: 200, body: next }
    }
    if (path === '/process-model/outputs' && method === 'POST') {
      const data = body as {
        process_number: string
        name: string
        targets?: string[]
        external?: string[]
      }
      if (outputByName(data.process_number, data.name)) return detail(409, 'Такой выход уже есть')
      const entry = entryOf((store.artifacts ??= []), data.name, (id, name) => artifact(id, name))
      const created = {
        ...output(nextId++, data.process_number, data.name.trim(), 500),
        artifact_id: entry.id,
      }
      store.outputs = [...store.outputs, created]
      for (const target of data.targets ?? [])
        applySet(data.process_number, target, [...setOf(data.process_number, target), created.id])
      for (const text of data.external ?? []) {
        const side = entryOf((store.parties ??= []), text, (id, name) => party(id, name))
        store.flows.push(
          flow(nextId++, created.name, {
            output_id: created.id,
            artifact_id: entry.id,
            source_number: data.process_number,
            target_text: side.name,
            target_party_id: side.id,
          }),
        )
      }
      return { status: 201, body: created }
    }
    const oneOutput = /^\/process-model\/outputs\/(\d+)$/.exec(path)
    if (oneOutput) {
      const id = Number(oneOutput[1])
      const found = store.outputs.find((o) => o.id === id)
      if (!found) return detail(404, 'Выход не найден')
      if (method === 'DELETE') {
        const targets = store.flows
          .filter((f) => f.output_id === id && f.target_number)
          .map((f) => f.target_number as string)
        store.outputs = store.outputs.filter((o) => o.id !== id)
        store.flows = store.flows.filter((f) => f.output_id !== id)
        for (const target of targets)
          if (pair(found.process_number, target).length === 0)
            applySet(found.process_number, target, [])
        return { status: 204 }
      }
      const name = String((body as { name: string }).name).trim()
      const twin = outputByName(found.process_number, name)
      if (twin && twin.id !== id) return detail(409, 'Такой выход уже есть')
      store.outputs = store.outputs.map((o) => (o.id === id ? { ...o, name } : o))
      store.flows = store.flows.map((f) => (f.output_id === id ? { ...f, name } : f))
      return { status: 200, body: { ...found, name } }
    }
    const link = /^\/process-model\/links\/([^/]+)\/([^/]+)$/.exec(path)
    if (link) {
      const [, source, target] = link
      if (method === 'DELETE') {
        if (pair(source, target).length === 0) return detail(404, 'Связь не найдена')
        store.flows = store.flows.filter(
          (f) => !(f.source_number === source && f.target_number === target),
        )
        return { status: 204 }
      }
      applySet(source, target, (body as { output_ids: number[] }).output_ids)
      return { status: 200, body: pair(source, target) }
    }
    const distribution = /^\/process-model\/processes\/([^/]+)\/distribution$/.exec(path)
    if (distribution && method === 'PUT') {
      const number = distribution[1]
      for (const l of (body as { links: Array<{ target: string; output_ids: number[] }> }).links)
        applySet(number, l.target, l.output_ids)
      return {
        status: 200,
        body: store.flows.filter((f) => f.source_number === number && f.target_number),
      }
    }
    return null
  }
}
