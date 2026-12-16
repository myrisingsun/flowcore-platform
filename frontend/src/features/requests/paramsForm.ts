import { z } from 'zod'
import type {
  Milestone,
  ParamDef,
  ParamsSchema,
  ParamValue,
  RequestBody,
  RequestDraft,
} from '../../api/requests'
import { parseNumber } from '../structure/schemas'

/** Коэффициент одновременности K в /params/schema не описан — задаём поле здесь (пусто = 1). */
export const K_FIELD = {
  code: 'K',
  name: 'Коэффициент одновременности',
  unit: 'коэф.',
} as const

export type FieldKind = 'number' | 'date' | 'enum'

export interface MilestoneValues {
  name: string
  start: string
  end: string
  phase: string
}

export interface FormValues {
  request_date: string
  initiator: string
  basis: string
  object_name: string
  object_type: string
  special_conditions: string
  params: Record<string, string>
  phases: Record<string, boolean>
  k: string
  milestones: MilestoneValues[]
}

export interface ParamGroup {
  title: string
  params: ParamDef[]
}

export interface RuleWarning {
  key: string
  fields: string[]
  message: string
}

export function fieldKind(param: ParamDef, schema: ParamsSchema): FieldKind {
  if (schema.enums[param.code]) return 'enum'
  return param.unit === 'дата' ? 'date' : 'number'
}

/** Группы параметров в порядке следования в схеме (заголовок берётся из поля group). */
export function groupParams(schema: ParamsSchema): ParamGroup[] {
  const groups: ParamGroup[] = []
  for (const param of schema.object_params) {
    const last = groups[groups.length - 1]
    if (last && last.title === param.group) last.params.push(param)
    else groups.push({ title: param.group, params: [param] })
  }
  return groups
}

const norm = (value: string) => value.trim().toLowerCase()
const isEmpty = (raw: string) => raw.trim() === ''
const isNonNegNumber = (raw: string) => {
  const value = parseNumber(raw)
  return Number.isFinite(value) && value >= 0
}

/** Zod-схема формы строится из /params/schema: тип поля по единице и перечислениям. */
export function buildFormSchema(schema: ParamsSchema) {
  const paramShape: Record<string, z.ZodType<string>> = {}
  for (const param of schema.object_params) {
    const kind = fieldKind(param, schema)
    if (kind === 'enum') {
      const allowed = schema.enums[param.code].map(norm)
      paramShape[param.code] = z
        .string()
        .refine((raw) => isEmpty(raw) || allowed.includes(norm(raw)), {
          message: `Выберите одно из значений: ${schema.enums[param.code].join(', ')}`,
        })
    } else if (kind === 'date') {
      paramShape[param.code] = z
        .string()
        .refine((raw) => isEmpty(raw) || /^\d{4}-\d{2}-\d{2}$/.test(raw), {
          message: 'Укажите дату полностью',
        })
    } else {
      paramShape[param.code] = z.string().refine((raw) => isEmpty(raw) || isNonNegNumber(raw), {
        message: 'Введите число не меньше 0',
      })
    }
  }
  const phaseShape: Record<string, z.ZodBoolean> = {}
  for (const phase of schema.phases) phaseShape[phase.code] = z.boolean()

  return z.object({
    request_date: z.string().min(1, 'Укажите дату запроса'),
    initiator: z.string(),
    basis: z.string(),
    object_name: z.string().trim().min(1, 'Укажите наименование объекта'),
    object_type: z.string(),
    special_conditions: z.string(),
    params: z.object(paramShape),
    phases: z.object(phaseShape),
    k: z.string().refine((raw) => isEmpty(raw) || parseNumber(raw) > 0, {
      message: 'Введите число больше 0 или оставьте поле пустым',
    }),
    milestones: z.array(
      z.object({
        name: z.string().trim().min(1, 'Укажите название вехи'),
        start: z.string(),
        end: z.string(),
        phase: z.string(),
      }),
    ),
  })
}

const todayIso = () => new Date().toISOString().slice(0, 10)

export function emptyValues(schema: ParamsSchema): FormValues {
  return {
    request_date: todayIso(),
    initiator: '',
    basis: '',
    object_name: '',
    object_type: '',
    special_conditions: '',
    params: Object.fromEntries(schema.object_params.map((p) => [p.code, ''])),
    phases: Object.fromEntries(schema.phases.map((p) => [p.code, false])),
    k: '',
    milestones: [],
  }
}

const toText = (value: ParamValue | undefined) =>
  value === undefined || value === null ? '' : String(value).replace('.', ',')

/** Значения формы из сохранённого запроса (или тела запроса, собранного из черновика). */
export function fromRequest(request: RequestBody, schema: ParamsSchema): FormValues {
  const base = emptyValues(schema)
  const saved = request.params ?? {}
  for (const param of schema.object_params) {
    const raw = saved[param.code]
    base.params[param.code] =
      fieldKind(param, schema) === 'number' ? toText(raw) : raw === undefined ? '' : String(raw)
  }
  for (const phase of schema.phases) base.phases[phase.code] = Number(saved[phase.code]) === 1
  return {
    ...base,
    request_date: request.request_date || base.request_date,
    initiator: request.initiator ?? '',
    basis: request.basis ?? '',
    object_name: request.object_name ?? '',
    object_type: request.object_type ?? '',
    special_conditions: request.special_conditions ?? '',
    k: toText(saved.K),
    milestones: Object.values(request.milestones ?? {}).map((m: Milestone) => ({
      name: m.name ?? '',
      start: m.start ?? '',
      end: m.end ?? '',
      phase: m.phase ?? '',
    })),
  }
}

/** Значения формы из черновика POST /requests/parse: null — пустое поле, вехи — словарь или список. */
export function fromDraft(draft: RequestDraft, schema: ParamsSchema): FormValues {
  const params: Record<string, ParamValue> = {}
  for (const [code, value] of Object.entries(draft.params ?? {})) {
    if (value === null || value === undefined) continue
    params[code] = typeof value === 'boolean' ? Number(value) : value
  }
  const milestones: Record<string, Milestone> = {}
  Object.values(draft.milestones ?? {}).forEach((m, index) => {
    milestones[String(index + 1)] = {
      name: m.name ?? '',
      start: m.start ?? '',
      end: m.end ?? m.date ?? '',
      phase: m.phase ?? '',
    }
  })
  return fromRequest(
    {
      request_date: draft.request_date ?? '',
      initiator: draft.initiator ?? '',
      basis: draft.basis ?? '',
      object_name: draft.object_name ?? '',
      object_type: draft.object_type ?? '',
      params,
      milestones,
      special_conditions: draft.special_conditions ?? '',
    },
    schema,
  )
}

/** Путь поля формы по коду из черновика: P01 → params.P01, F1 → phases.F1, K → k. */
export function formPath(field: string, schema: ParamsSchema): string {
  if (schema.object_params.some((p) => p.code === field)) return `params.${field}`
  if (schema.phases.some((p) => p.code === field)) return `phases.${field}`
  return field === K_FIELD.code ? 'k' : field
}

/** Поля для подсветки после загрузки: нераспознанные и все P, которых нет в recognized. */
export function draftHighlights(draft: RequestDraft, schema: ParamsSchema): Set<string> {
  const paths = new Set(draft.unrecognized.map((item) => formPath(item.field, schema)))
  for (const param of schema.object_params)
    if (!draft.recognized.includes(param.code)) paths.add(`params.${param.code}`)
  return paths
}

/** Есть ли в форме введённые пользователем данные (дата запроса по умолчанию не считается). */
export function hasUserInput(values: FormValues): boolean {
  return (
    [
      values.initiator,
      values.basis,
      values.object_name,
      values.object_type,
      values.special_conditions,
      values.k,
      ...Object.values(values.params),
    ].some((value) => !isEmpty(value ?? '')) ||
    Object.values(values.phases).some(Boolean) ||
    values.milestones.length > 0
  )
}

/** Тело запроса к API: пустые числовые = 0, пустые даты/перечисления и K не отправляются. */
export function toBody(values: FormValues, schema: ParamsSchema): RequestBody {
  const params: Record<string, ParamValue> = {}
  for (const param of schema.object_params) {
    const raw = values.params[param.code] ?? ''
    if (fieldKind(param, schema) === 'number')
      params[param.code] = isEmpty(raw) ? 0 : parseNumber(raw)
    else if (!isEmpty(raw)) params[param.code] = raw.trim()
  }
  for (const phase of schema.phases) params[phase.code] = values.phases[phase.code] ? 1 : 0
  if (!isEmpty(values.k)) params.K = parseNumber(values.k)
  return {
    request_date: values.request_date,
    initiator: values.initiator.trim(),
    basis: values.basis.trim(),
    object_name: values.object_name.trim(),
    object_type: values.object_type.trim(),
    params,
    milestones: Object.fromEntries(values.milestones.map((m, index) => [String(index + 1), m])),
    special_conditions: values.special_conditions.trim(),
  }
}

interface Rule {
  left: string[]
  op: '<=' | '=='
  right: string
}

/** «P04+P05<=P03», «P07+P08+P09==P06». */
export function parseRule(rule: string): Rule | null {
  const match = /^\s*([A-Z]\d+(?:\s*\+\s*[A-Z]\d+)*)\s*(<=|==)\s*([A-Z]\d+)\s*$/.exec(rule)
  if (!match) return null
  return {
    left: match[1].split('+').map((code) => code.trim()),
    op: match[2] as '<=' | '==',
    right: match[3],
  }
}

const number = (params: Record<string, string>, code: string) => {
  const raw = params[code] ?? ''
  const value = isEmpty(raw) ? 0 : parseNumber(raw)
  return Number.isFinite(value) ? value : 0
}

const ru = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 })

/** Предупреждения согласованности (правила — из schema.validation); блокируют расчёт. */
export function evaluateWarnings(
  params: Record<string, string>,
  schema: ParamsSchema,
): RuleWarning[] {
  const warnings: RuleWarning[] = []
  for (const source of schema.validation) {
    const rule = parseRule(source)
    if (!rule) continue
    const sum = rule.left.reduce((acc, code) => acc + number(params, code), 0)
    const limit = number(params, rule.right)
    const sumLabel = `${rule.left.join(' + ')} (${ru.format(sum)})`
    const limitLabel = `${rule.right} (${ru.format(limit)})`
    if (rule.op === '<=' && sum > limit + 1e-9)
      warnings.push({
        key: source,
        fields: [...rule.left, rule.right],
        message: `Сумма ${sumLabel} больше, чем ${limitLabel}. Уточните значения.`,
      })
    if (rule.op === '==' && Math.abs(sum - limit) > 1e-9)
      warnings.push({
        key: source,
        fields: [...rule.left, rule.right],
        message: `Сумма ${sumLabel} должна равняться ${limitLabel}. Уточните значения.`,
      })
  }
  return warnings
}
