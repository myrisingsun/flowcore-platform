import {
  ACTION_LIST_PARAMS,
  type ActionListParam,
  type RiskActionEffect,
  type RiskActionOrigin,
  type RiskActionStatus,
  type RiskPlanGap,
} from '../../../api/riskActions'
import type { ChipProps } from '../../../components/Chip'
import { fieldLabel } from '../matrix/model'

/** Подсказка у свободных текстов мероприятия: сервер отклоняет ФИО (422). */
export const NO_FIO_HINT = 'Без ФИО — только должности и органы'

export const ACTION_STATUSES: RiskActionStatus[] = [
  'unassigned',
  'planned',
  'in_progress',
  'done',
  'confirmed',
  'cancelled',
]

export const ACTION_STATUS_LABELS: Record<RiskActionStatus, string> = {
  unassigned: 'Не назначено',
  planned: 'Запланировано',
  in_progress: 'В работе',
  done: 'Выполнено',
  confirmed: 'Подтверждено',
  cancelled: 'Отменено',
}

export const ACTION_STATUS_TONES: Record<RiskActionStatus, ChipProps['tone']> = {
  unassigned: 'undefined',
  planned: 'neutral',
  in_progress: 'input',
  done: 'from_fact',
  confirmed: 'from_fact',
  cancelled: 'fixed',
}

export const ORIGINS: RiskActionOrigin[] = ['registry_q', 'dev_plan', 'committee', 'manual']

export const ORIGIN_LABELS: Record<RiskActionOrigin, string> = {
  registry_q: 'Реестр (колонка Q)',
  dev_plan: 'План разработки',
  committee: 'Комитет',
  manual: 'Ручной ввод',
}

export const EFFECT_LABELS: Record<RiskActionEffect, string> = {
  probability: 'На вероятность',
  consequence: 'На последствия',
  both: 'На вероятность и последствия',
}

export const PLAN_GAP_LABELS: Record<RiskPlanGap, string> = {
  no_plan: 'нет мероприятия с ответственным и сроком',
  no_budget: 'нет бюджета (оранжевая зона)',
  no_escalation: 'нет эскалации на генерального директора (красная зона)',
}

/** Возврат в «В работе» из «Выполнено» / «Подтверждено» — только с комментарием. */
export const isReturn = (from: RiskActionStatus, to: RiskActionStatus) =>
  to === 'in_progress' && (from === 'done' || from === 'confirmed')

/** Массовое назначение — не больше стольких мер; слияние — не больше 50 источников. */
export const ACTIONS_BULK_MAX = 200
export const MERGE_MAX = 50

/** Файл-доказательство — не больше 20 МБ. */
export const EVIDENCE_MAX_BYTES = 20 * 1024 * 1024
export const EVIDENCE_ACCEPT = '.pdf,.docx,.xlsx,.png,.jpg,.jpeg'

export const WEEKDAYS = [
  'Понедельник',
  'Вторник',
  'Среда',
  'Четверг',
  'Пятница',
  'Суббота',
  'Воскресенье',
]

/** Бюджет в рублях: «1 250 000 ₽». */
export const rub = (value: number | null) =>
  value === null ? '—' : `${value.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}\u00a0₽`

/** Размер файла: «1,2 МБ», «350 КБ». */
export function sizeRu(bytes: number | null): string {
  if (bytes === null) return ''
  if (bytes >= 1024 * 1024)
    return `${(bytes / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`
}

export const percentRu = (share: number | null) =>
  share === null ? '—' : `${Math.round(share * 100)}\u00a0%`

export const decimalRu = (value: number | null) =>
  value === null ? '—' : value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

// ---------- представление реестра исполнения в адресе (FR-A-10) ----------

export const DEFAULT_SORT = 'code'

/** Реестр исполнения — постранично: размер страницы (НФТ «список ≤ 1 с» на 20 000 мер). */
export const ACTIONS_PAGE_SIZE = 500

/** Номер страницы реестра из адреса (?page=N); всё некорректное — первая страница. */
export const pageOf = (params: URLSearchParams) => {
  const page = Math.floor(Number(params.get('page')))
  return Number.isFinite(page) && page > 1 ? page : 1
}

export type ActionSortField =
  'code' | 'due_plan' | 'status' | 'transfers' | 'overdue_days' | 'updated_at'

/**
 * Строка запроса к API из адреса: только известные параметры, пустые отброшены, порядок
 * канонический. Свободный текст (q — в нём могут оказаться ФИО) — только из состояния экрана.
 * limit/offset — только из номера страницы, из адреса не берутся.
 */
export function actionSearch(params: URLSearchParams, q: string, page = 1): string {
  const out = new URLSearchParams()
  for (const key of ACTION_LIST_PARAMS) {
    if (key === 'limit' || key === 'offset') continue
    const values = (key === 'q' ? [q] : params.getAll(key)).map((v) => v.trim()).filter(Boolean)
    for (const value of [...new Set(values)].sort()) out.append(key, value)
  }
  if (!out.has('sort')) out.set('sort', DEFAULT_SORT)
  out.set('limit', String(ACTIONS_PAGE_SIZE))
  out.set('offset', String((page - 1) * ACTIONS_PAGE_SIZE))
  return out.toString()
}

/** Новая копия параметров адреса с заменой значений ключа (пусто — ключ убирается). */
export function withParam(
  params: URLSearchParams,
  key: ActionListParam,
  values: string[],
): URLSearchParams {
  const next = new URLSearchParams(params)
  next.delete(key)
  for (const value of values) if (value) next.append(key, value)
  return next
}

export function toggleParam(
  params: URLSearchParams,
  key: ActionListParam,
  value: string,
): URLSearchParams {
  const current = params.getAll(key)
  return withParam(
    params,
    key,
    current.includes(value) ? current.filter((v) => v !== value) : [...current, value],
  )
}

/** Параметры адреса без свободного текста (старые ссылки с ?q= текст дальше не переносят). */
export function withoutText(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params)
  next.delete('q')
  return next
}

/** Адрес с номером страницы (первая — без параметра). */
export function withPage(params: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(params)
  if (page > 1) next.set('page', String(page))
  else next.delete('page')
  return next
}

/** Поля мероприятия в журнале. */
const ACTION_FIELD_LABELS: Record<string, string> = {
  created: 'Создание',
  deleted: 'Удаление',
  name: 'Название',
  purpose: 'Цель',
  action_type_id: 'Тип',
  effect: 'Эффект',
  status: 'Статус',
  responsible_position_key: 'Ответственный',
  co_executor_keys: 'Соисполнители',
  legal_entities: 'Юрлица',
  legal_entity_ids: 'Юрлица',
  risk_codes: 'Риски',
  risks: 'Риски',
  actions: 'Мероприятия',
  due_plan: 'Срок (план)',
  due_fact: 'Срок (факт)',
  due_changes: 'История переносов',
  budget: 'Бюджет',
  escalation: 'Эскалация',
  priority: 'Приоритет',
  result_comment: 'Комментарий результата',
  evidence: 'Доказательство',
  confirmed_position: 'Подтверждение контролем',
  cancel_reason: 'Причина отмены',
  committee_record_id: 'Запись комитета',
  vnd_id: 'ВНД',
  merged_into: 'Слито с',
  merged: 'Присоединено',
  reassess: 'Переоценить риск',
}

export const actionFieldLabel = (field: string) => ACTION_FIELD_LABELS[field] ?? fieldLabel(field)

export const isActionStatus = (value: string | null | undefined): value is RiskActionStatus =>
  (ACTION_STATUSES as string[]).includes(value ?? '')

/** Поля журнала, значения которых — ключи должностей (через «, » для списков). */
const POSITION_FIELDS = ['responsible_position_key', 'co_executor_keys', 'confirmed_position']

/**
 * Значение журнала мероприятия для показа: статус — русским названием, эффект — подписью,
 * ключи должностей — названиями из справочника должностей (если ключ в нём есть).
 */
export function journalValue(
  field: string,
  value: string | null,
  positionName: (key: string) => string | undefined,
): string | null {
  if (value === null || value === '') return value
  if (field === 'status') return isActionStatus(value) ? ACTION_STATUS_LABELS[value] : value
  if (field === 'effect' && value in EFFECT_LABELS) return EFFECT_LABELS[value as RiskActionEffect]
  if (POSITION_FIELDS.includes(field))
    return value
      .split(', ')
      .map((key) => positionName(key) ?? key)
      .join(', ')
  return value
}
