import type {
  RiskFlagKind,
  RiskListParam,
  RiskQuestionStatus,
  RiskStatusKind,
  RiskAssessment,
} from '../../../api/riskMatrix'
import { RISK_LIST_PARAMS } from '../../../api/riskMatrix'
import type { ChipProps } from '../../../components/Chip'

export { dateRu, orNull, zoneLabel, zoneTone, ZONE_ORDER, ROLE_HINT } from '../methodology/model'

/** Подсказка к полям участников заседания: только должности и органы (152-ФЗ). */
export const PARTICIPANTS_HINT = 'Должности и органы, без ФИО'

export const STATUS_KINDS: RiskStatusKind[] = ['open', 'in_progress', 'accepted', 'closed']

export const STATUS_KIND_LABELS: Record<RiskStatusKind, string> = {
  open: 'Открыт',
  in_progress: 'В работе',
  accepted: 'Принят',
  closed: 'Закрыт',
}

/** Смысл статуса по началу названия — как на сервере (справочник можно переименовать). */
const STATUS_PREFIX: Array<[string, RiskStatusKind]> = [
  ['откр', 'open'],
  ['в работ', 'in_progress'],
  ['приня', 'accepted'],
  ['закр', 'closed'],
]

export function statusKindOf(name: string | null | undefined): RiskStatusKind | null {
  const low = (name ?? '').trim().toLowerCase()
  return STATUS_PREFIX.find(([prefix]) => low.startsWith(prefix))?.[1] ?? null
}

/** «Принят» вне зелёной зоны (и без зоны) требует решения комитета (FR-R-06). */
export const acceptanceNeedsDecision = (zone: string | null | undefined) => zone !== 'green'

export const FLAG_KINDS: RiskFlagKind[] = ['clarify', 'gap', 'mismatch']

export const FLAG_LABELS: Record<RiskFlagKind, string> = {
  clarify: 'Уточнить',
  gap: 'Разрыв',
  mismatch: 'Расхождение',
}

export const flagLabel = (kind: string) => FLAG_LABELS[kind as RiskFlagKind] ?? kind

export const CHANNEL_LABELS: Record<RiskAssessment['channel'], string> = {
  ui: 'Интерфейс',
  file: 'Книга v3',
  recalc: 'Пересчёт',
}

export const QUESTION_STATUSES: RiskQuestionStatus[] = ['open', 'answered', 'closed']

export const QUESTION_STATUS_LABELS: Record<RiskQuestionStatus, string> = {
  open: 'Открыт',
  answered: 'Отвечен',
  closed: 'Закрыт',
}

export const QUESTION_STATUS_TONES: Record<RiskQuestionStatus, ChipProps['tone']> = {
  open: 'input',
  answered: 'from_fact',
  closed: 'fixed',
}

/** Объекты пометок качества и журнала. */
export const ENTITY_LABELS: Record<string, string> = {
  risk: 'Риск',
  risk_assessment: 'Оценка риска',
  risk_action: 'Мероприятие',
  checklist_item: 'Позиция чек-листа',
  risk_checklist: 'Позиция чек-листа',
  committee_record: 'Запись комитета',
  risk_committee: 'Комитет',
  question: 'Вопрос калибровки',
  risk_question: 'Вопрос калибровки',
  risk_snapshot: 'Снимок',
  methodology: 'Методология',
  grade_rule: 'Правило грейда',
}

/** Поля риска в пометках и журнале. */
export const FIELD_LABELS: Record<string, string> = {
  name: 'Название',
  scenario: 'Сценарий',
  legal_basis: 'Нормативная база',
  measures: 'Меры',
  owner: 'Владелец',
  control: 'Внутренний контроль',
  oversight: 'Внешний надзор',
  kri: 'KRI',
  links: 'Связи',
  links_comment: 'Комментарий к связям',
  source: 'Источник',
  category: 'Категория',
  origin: 'Происхождение',
  status: 'Статус',
  status_reason: 'Причина статуса',
  target_level: 'Целевой уровень',
  target_probability_code: 'Целевая вероятность',
  target_due: 'Срок целевой оценки',
  legal_entities: 'Юрлица',
  deleted: 'Удаление',
}

export const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field

/** Массовая операция — не больше стольких рисков за раз. */
export const BULK_MAX = 200

export const LEVELS = [1, 2, 3, 4, 5]
export const PROBABILITIES = ['A', 'B', 'C', 'D', 'E']

/** Пусто → «—». */
export const dash = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? '—' : String(value)

export const dateTimeRu = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'

/** Коды рисков из текста «R-1, r-02 R-3» → ['R-01', 'R-02', 'R-03']; неверные — в invalid. */
export function parseRiskCodes(raw: string): { codes: string[]; invalid: string[] } {
  const parts = raw
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  const codes: string[] = []
  const invalid: string[] = []
  for (const part of parts) {
    const match = /^[Rr]-(\d{1,4})$/.exec(part)
    if (!match) invalid.push(part)
    else {
      const code = `R-${match[1].padStart(2, '0')}`
      if (!codes.includes(code)) codes.push(code)
    }
  }
  return { codes, invalid }
}

// ---------- представление реестра в адресе (FR-R-01) ----------

/** Сортировка реестра по умолчанию — по коду. */
export const DEFAULT_SORT = 'code'

/** Колонки, по которым сервер умеет сортировать. */
export type SortField =
  | 'code'
  | 'name'
  | 'score'
  | 'priority'
  | 'zone'
  | 'level'
  | 'probability'
  | 'category'
  | 'source'
  | 'status'
  | 'origin'
  | 'owner'
  | 'updated_at'
  | 'target_due'

export interface SortState {
  field: string
  desc: boolean
}

export function parseSort(raw: string | null): SortState {
  const value = raw || DEFAULT_SORT
  return value.startsWith('-')
    ? { field: value.slice(1), desc: true }
    : { field: value, desc: false }
}

/** Клик по заголовку: та же колонка — смена направления, другая — по возрастанию. */
export function nextSort(current: SortState, field: SortField): string {
  if (current.field === field) return current.desc ? field : `-${field}`
  return field
}

/**
 * Строка запроса к API из адреса реестра: только известные параметры, пустые — отбрасываются,
 * порядок — канонический (ключ кэша не зависит от порядка кликов по фильтрам).
 */
export function apiSearch(params: URLSearchParams, text: TextFilters = NO_TEXT): string {
  const out = new URLSearchParams()
  for (const key of RISK_LIST_PARAMS) {
    // Свободный текст (могут быть ФИО) — только из состояния экрана, не из адреса.
    const values = (
      TEXT_PARAMS.includes(key) ? [text[key as keyof TextFilters]] : params.getAll(key)
    )
      .map((v) => v.trim())
      .filter(Boolean)
    for (const value of [...new Set(values)].sort()) out.append(key, value)
  }
  if (!out.has('sort')) out.set('sort', DEFAULT_SORT)
  return out.toString()
}

/**
 * Текстовые фильтры реестра (поиск, владелец). В них может оказаться ФИО (152-ФЗ), поэтому
 * они живут в состоянии экрана и уходят только в запрос к API, но не в адрес страницы.
 */
export interface TextFilters {
  q: string
  owner: string
}

export const NO_TEXT: TextFilters = { q: '', owner: '' }
export const TEXT_PARAMS: RiskListParam[] = ['q', 'owner']

/** Параметры адреса без свободного текста (старые ссылки с ?q= не переносят текст дальше). */
export function withoutText(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params)
  for (const key of TEXT_PARAMS) next.delete(key)
  return next
}

/** Новая копия параметров адреса с заменой значений ключа (пусто — ключ убирается). */
export function withParam(
  params: URLSearchParams,
  key: RiskListParam,
  values: string[],
): URLSearchParams {
  const next = new URLSearchParams(params)
  next.delete(key)
  for (const value of values) if (value) next.append(key, value)
  return next
}

/** Переключить значение повторяющегося параметра (zone=orange&zone=red). */
export function toggleParam(
  params: URLSearchParams,
  key: RiskListParam,
  value: string,
): URLSearchParams {
  const current = params.getAll(key)
  return withParam(
    params,
    key,
    current.includes(value) ? current.filter((v) => v !== value) : [...current, value],
  )
}
