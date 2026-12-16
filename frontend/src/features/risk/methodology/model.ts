import type { ChipProps } from '../../../components/Chip'
import type {
  RiskDictionaryKind,
  RiskGrade,
  RiskGradeIn,
  RiskVersion,
  RiskVersionBrief,
  RiskVersionStatus,
  RiskZone,
} from '../../../api/risk'

/** Подсказка для полей «кто реагирует» и «эскалация — кому»: ФИО сюда не вносятся (152-ФЗ). */
export const ROLE_HINT = 'Должность или орган, без ФИО'

export const STATUS_LABELS: Record<RiskVersionStatus, string> = {
  draft: 'Черновик',
  published: 'Опубликована',
  archived: 'Архив',
}

export const STATUS_TONES: Record<RiskVersionStatus, ChipProps['tone']> = {
  draft: 'input',
  published: 'fixed',
  archived: 'neutral',
}

/** Порядок зон по возрастанию — и порядок смены зоны кликом по ячейке карты. */
export const ZONE_ORDER: RiskZone[] = ['green', 'yellow', 'orange', 'red']

const ZONE_FALLBACK: Record<RiskZone, string> = {
  green: 'Зелёная',
  yellow: 'Жёлтая',
  orange: 'Оранжевая',
  red: 'Красная',
}

export const isZone = (code: string | null | undefined): code is RiskZone =>
  (ZONE_ORDER as string[]).includes(code ?? '')

/** Тон чипа зоны риска; неизвестная зона — нейтральный. */
export const zoneTone = (code: string | null | undefined): ChipProps['tone'] =>
  isZone(code) ? `risk_${code}` : 'neutral'

/** Короткое название зоны («Жёлтая»): из книги приходит длинное («Жёлтая — мониторинг…»). */
export function zoneLabel(code: string | null | undefined): string {
  return isZone(code) ? ZONE_FALLBACK[code] : 'Не назначена'
}

/** Следующая зона по кругу: зелёная → жёлтая → оранжевая → красная → зелёная. */
export function nextZone(code: string | null | undefined): RiskZone {
  if (!isZone(code)) return 'green'
  return ZONE_ORDER[(ZONE_ORDER.indexOf(code) + 1) % ZONE_ORDER.length]
}

export const NORM_UNITS: Array<{ value: NonNullable<RiskGradeIn['norm_unit']>; label: string }> = [
  { value: 'minutes', label: 'мин.' },
  { value: 'hours', label: 'ч' },
  { value: 'work_days', label: 'р. д.' },
  { value: 'months', label: 'мес.' },
]

export const normUnitLabel = (unit: RiskGrade['norm_unit']) =>
  NORM_UNITS.find((item) => item.value === unit)?.label ?? ''

export const DICTIONARY_KINDS: Array<{ value: RiskDictionaryKind; label: string }> = [
  { value: 'sources', label: 'Источники риска' },
  { value: 'categories', label: 'Категории риска' },
  { value: 'risk_statuses', label: 'Статусы риска' },
  { value: 'action_types', label: 'Типы мероприятий' },
  { value: 'origins', label: 'Происхождение записи' },
  { value: 'checklist_areas', label: 'Области чек-листа' },
  { value: 'checklist_categories', label: 'Категории чек-листа' },
  { value: 'violation_groups', label: 'Группы нарушений' },
]

export const DIFF_SECTIONS: Record<string, string> = {
  passport: 'Паспорт',
  rating: 'Параметры рейтинга',
  object_coefficients: 'Коэффициенты объектов',
  consequence_types: 'Типы последствий',
  consequence_levels: 'Уровни последствий',
  criteria: 'Критерии',
  fin_thresholds: 'Пороги ФИН',
  probability: 'Вероятность',
  zones: 'Зоны',
  zone_map: 'Карта зон',
  grades: 'Грейды',
  rules: 'Правила реагирования',
}

export const DIFF_CHANGES: Record<string, string> = {
  changed: 'Изменено',
  added: 'Добавлено',
  removed: 'Удалено',
}

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })

/** Сумма в рублях: «1 000 000 ₽»; пусто — «—». */
export const formatRub = (value: number | null) => (value === null ? '—' : `${rub.format(value)} ₽`)

/** Число в поле ввода: «1 000 000,5» → '1000000.5' (Decimal строкой — без потерь). */
export const toDecimal = (raw: string) => raw.replace(/\s/g, '').replace(',', '.')

export const isDecimal = (raw: string) => /^\d+(\.\d+)?$/.test(toDecimal(raw.trim()))

/** Число для поля ввода: дробная часть через запятую. */
export const fromNumber = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : String(value).replace('.', ',')

export const versionLabel = (v: RiskVersionBrief) =>
  `Версия ${v.number} · ${STATUS_LABELS[v.status].toLowerCase()}`

export const dateRu = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('ru-RU') : '—'

/** Ранг вероятности по коду в версии (балл ячейки = уровень × ранг). */
export function rankOf(version: RiskVersion): Record<string, number> {
  return Object.fromEntries(version.probability.map((p) => [p.code, p.rank]))
}

/** Пустую строку формы — в null для необязательных текстовых полей API. */
export const orNull = (raw: string | null | undefined) => {
  const value = (raw ?? '').trim()
  return value === '' ? null : value
}
