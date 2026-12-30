import type { Gate, Stage } from '../../api/processModel'
import { conditionsText, type ConditionLookup } from '../process-model/conditions'

/**
 * Черновик окна этапа (спринт 56, ADR-45). Окно помнит состояние сервера, с которого начата правка
 * (`StageBase`): с ним сравниваются и введённое (что отправить), и свежие данные сервера (не
 * изменил ли их кто-то ещё). Чистые функции.
 */
export interface StageDraft {
  name: string
  description: string
  /** у этапа есть гейт (или его добавляют) */
  gate: boolean
  code: string
  gateName: string
  decidedBy: string
  artifacts: { name: string; source: string; conditions: number[] }[]
}
type Field = keyof StageDraft

export interface StageBase {
  draft: StageDraft
  gateId: number | null
}

export const gateDraft = (gate: Gate | undefined): Omit<StageDraft, 'name' | 'description'> => ({
  gate: gate !== undefined,
  code: gate?.code ?? '',
  gateName: gate?.name ?? '',
  decidedBy: gate?.decided_by ?? '',
  artifacts: (gate?.artifacts ?? []).map((a) => ({
    name: a.name,
    source: a.source_number ?? '',
    conditions: [...a.condition_value_ids],
  })),
})

export const baseOf = (stage: Stage | undefined, gate: Gate | undefined): StageBase => ({
  draft: { name: stage?.name ?? '', description: stage?.description ?? '', ...gateDraft(gate) },
  gateId: gate?.id ?? null,
})

/** Значение для сравнения: без пробелов по краям, условия — без учёта порядка. */
const plain = (draft: StageDraft, field: Field): string => {
  const value = draft[field]
  return Array.isArray(value)
    ? JSON.stringify(
        value.map((a) => [a.name.trim(), a.source, [...a.conditions].sort((x, y) => x - y)]),
      )
    : String(value).trim()
}
export const sameField = (a: StageDraft, b: StageDraft, field: Field): boolean =>
  plain(a, field) === plain(b, field)

const STAGE_FIELDS: Field[] = ['name', 'description']
const GATE_FIELDS: Field[] = ['gate', 'code', 'gateName', 'decidedBy']
const FIELDS: Field[] = [...STAGE_FIELDS, ...GATE_FIELDS, 'artifacts']

/** Сервер в том же состоянии, что и при открытии окна. */
export const sameBase = (a: StageBase, b: StageBase): boolean =>
  a.gateId === b.gateId && FIELDS.every((f) => sameField(a.draft, b.draft, f))

export type StagePart = 'этап' | 'гейт' | 'артефакты гейта'

/** Несохранённые части — в порядке отправки. */
export function unsavedParts(draft: StageDraft, base: StageDraft): StagePart[] {
  const changed = (fields: Field[]) => fields.some((f) => !sameField(draft, base, f))
  return [
    ...(changed(STAGE_FIELDS) ? (['этап'] as const) : []),
    ...(changed(GATE_FIELDS) ? (['гейт'] as const) : []),
    ...(changed(['artifacts']) ? (['артефакты гейта'] as const) : []),
  ]
}

const LABELS: Record<Exclude<Field, 'gate'>, string> = {
  name: 'Название этапа',
  description: 'Описание',
  code: 'Код гейта',
  gateName: 'Название гейта',
  decidedBy: 'Кто принимает решение',
  artifacts: 'Артефакты гейта',
}

/**
 * Значение поля на сервере словами. Условия артефактов называются, если они есть хотя бы у одной
 * из сторон: иначе артефакты, отличающиеся только условиями, выглядели бы одинаково.
 */
const shown = (
  server: StageDraft,
  draft: StageDraft,
  field: Exclude<Field, 'gate'>,
  lookup: ConditionLookup,
): string => {
  const value = server[field]
  if (!Array.isArray(value)) return value.trim() || 'пусто'
  const conditional = [...value, ...draft.artifacts].some((a) => a.conditions.length > 0)
  const line = (a: StageDraft['artifacts'][number]) => {
    const when = conditionsText(a.conditions, lookup)
    const details = [
      ...(a.source ? [`источник ${a.source}`] : []),
      ...(conditional ? [when ? `обязателен при ${when}` : 'обязателен всегда'] : []),
    ].join(', ')
    return details ? `${a.name} (${details})` : a.name
  }
  return value.map(line).join('; ') || 'нет'
}

/**
 * Перенос введённого на свежие данные сервера: нетронутые поля берутся с сервера, введённое
 * остаётся. `clashes` — где введённое расходится с чужой правкой: что сейчас на сервере.
 */
export function rebase(
  draft: StageDraft,
  base: StageDraft,
  server: StageDraft,
  lookup: ConditionLookup,
): { draft: StageDraft; clashes: string[] } {
  const touched = (f: Field) => !sameField(draft, base, f)
  const gateGone = base.gate && !server.gate && [...GATE_FIELDS, 'artifacts' as const].some(touched)
  const next: StageDraft = { ...server }
  const clashes: string[] = []
  const keep = <K extends Field>(field: K) => {
    next[field] = draft[field]
  }
  for (const field of FIELDS) {
    if (gateGone && !STAGE_FIELDS.includes(field)) {
      keep(field)
      continue
    }
    if (!touched(field)) continue
    keep(field)
    if (field !== 'gate' && !sameField(server, base, field) && !sameField(server, draft, field))
      clashes.push(`${LABELS[field]}: ${shown(server, draft, field, lookup)}`)
  }
  if (gateGone) clashes.push('Гейт: удалён. «Сохранить» создаст его заново с вашими данными')
  return { draft: next, clashes }
}
