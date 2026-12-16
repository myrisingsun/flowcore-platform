import {
  SLICE_FILTER_PARAMS,
  SNAPSHOTS_MAX,
  type Drill,
  type SliceDim,
  type SliceMode,
} from '../../../api/riskAnalytics'
import { dateRu, NO_TEXT, TEXT_PARAMS, type TextFilters } from '../matrix/model'

/** Вкладки «Аналитики»; вкладка — в адресе (?tab=), срезом можно поделиться (FR-S-06). */
export type AnalyticsTab = 'heatmap' | 'pivot' | 'dashboard' | 'compare' | 'profile'

export const TABS: Array<{ id: AnalyticsTab; label: string }> = [
  { id: 'heatmap', label: 'Тепловая карта' },
  { id: 'pivot', label: 'Сводная' },
  { id: 'dashboard', label: 'Дашборд' },
  { id: 'compare', label: 'Сравнение снимков' },
  { id: 'profile', label: 'Профили' },
]

export function parseTab(raw: string | null): AnalyticsTab {
  return TABS.some((tab) => tab.id === raw) ? (raw as AnalyticsTab) : 'heatmap'
}

/** Вкладки, у которых есть срез (режим и фильтры). */
export const SLICE_TABS: AnalyticsTab[] = ['heatmap', 'pivot', 'dashboard']

export const MODES: Array<{ id: SliceMode; label: string }> = [
  { id: 'current', label: 'Текущая' },
  { id: 'target', label: 'Целевая' },
  { id: 'snapshot', label: 'Снимок' },
]

export function parseMode(raw: string | null): SliceMode {
  return raw === 'target' || raw === 'snapshot' ? raw : 'current'
}

/** Снимки среза из адреса: целые положительные, без повторов, не больше SNAPSHOTS_MAX. */
export function snapshotIds(params: URLSearchParams): number[] {
  const ids = params
    .getAll('snapshot_id')
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0)
  return [...new Set(ids)].slice(0, SNAPSHOTS_MAX)
}

/**
 * Строка запроса среза (без «?»): режим, снимки (только в режиме «снимок»), фильтры реестра
 * в каноническом порядке. Свободный текст — только из состояния экрана (в адресе его нет).
 * null — режим «снимок» без выбранного снимка (запрос не отправляется).
 */
export function sliceSearch(params: URLSearchParams, text: TextFilters = NO_TEXT): string | null {
  const mode = parseMode(params.get('mode'))
  const out = new URLSearchParams()
  out.set('mode', mode)
  if (mode === 'snapshot') {
    const ids = snapshotIds(params)
    if (ids.length === 0) return null
    for (const id of [...ids].sort((a, b) => a - b)) out.append('snapshot_id', String(id))
  }
  for (const [key, value] of filterEntries(params, text)) out.append(key, value)
  return out.toString()
}

/** Пары фильтров среза: из адреса (кроме текста) и текст из состояния экрана. */
function filterEntries(params: URLSearchParams, text: TextFilters): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const key of SLICE_FILTER_PARAMS) {
    const raw = TEXT_PARAMS.includes(key as 'q' | 'owner')
      ? [text[key as keyof TextFilters]]
      : params.getAll(key)
    const values = raw.map((v) => v.trim()).filter(Boolean)
    for (const value of [...new Set(values)].sort()) out.push([key, value])
  }
  return out
}

/**
 * Применить изменение фильтров из компонента фильтров реестра: ключи фильтров — из next,
 * остальные параметры адреса (вкладка, режим, снимки, измерения) — без изменений.
 */
export function mergeFilters(current: URLSearchParams, next: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams()
  const filterKeys = new Set<string>(SLICE_FILTER_PARAMS)
  for (const [key, value] of current) if (!filterKeys.has(key)) out.append(key, value)
  for (const [key, value] of next)
    if (filterKeys.has(key) && !TEXT_PARAMS.includes(key as 'q' | 'owner')) out.append(key, value)
  return out
}

/** Новая копия параметров с заменой значений ключа (пусто — ключ убирается). */
export function withValues(params: URLSearchParams, key: string, values: string[]) {
  const next = new URLSearchParams(params)
  next.delete(key)
  for (const value of values) if (value) next.append(key, value)
  return next
}

/**
 * Адрес реестра для перехода из ячейки: фильтры среза из адреса (без текста), поверх —
 * параметры registry (одноимённые заменяются). Режим и снимки реестр не принимает:
 * в режиме «снимок» сервер не даёт registry, и переход идёт в список среза.
 */
export function registrySearch(params: URLSearchParams, registry: Record<string, string[]>) {
  const out = new URLSearchParams()
  for (const [key, value] of filterEntries(params, NO_TEXT)) out.append(key, value)
  for (const [key, values] of Object.entries(registry)) {
    out.delete(key)
    for (const value of values) out.append(key, value)
  }
  return out.toString()
}

/** Строка запроса списка ячейки: срез + cell (+ страница; без страницы — весь список). */
export function drillSearch(slice: string, cell: string[], limit?: number, offset = 0) {
  const out = new URLSearchParams(slice)
  for (const item of cell) out.append('cell', item)
  if (limit !== undefined) {
    out.set('limit', String(limit))
    out.set('offset', String(offset))
  }
  return out.toString()
}

/** Список ячейки, открытый в окне: подпись и ограничения. */
export interface DrillTarget extends Drill {
  title: string
}

// ---------- сводная ----------

export const DIMENSIONS: Array<{ id: SliceDim; label: string }> = [
  { id: 'category', label: 'Категория' },
  { id: 'source', label: 'Источник' },
  { id: 'zone', label: 'Зона' },
  { id: 'priority', label: 'Код (приоритет)' },
  { id: 'consequence', label: 'Тип последствий' },
  { id: 'owner', label: 'Владелец' },
  { id: 'subdivision', label: 'Подразделение' },
  { id: 'legal_entity', label: 'Юрлицо' },
  { id: 'process', label: 'Процесс' },
  { id: 'status', label: 'Статус' },
  { id: 'action_origin', label: 'Происхождение мер' },
  { id: 'flag', label: 'Флаги' },
  { id: 'actions', label: 'Мероприятия' },
  { id: 'version', label: 'Версия методологии' },
  { id: 'snapshot', label: 'Снимок' },
]

export const dimLabel = (id: string | null) => DIMENSIONS.find((dim) => dim.id === id)?.label ?? '—'

export function parseDim(raw: string | null, fallback: SliceDim): SliceDim {
  return DIMENSIONS.some((dim) => dim.id === raw) ? (raw as SliceDim) : fallback
}

/** Колонки сводной: пусто — без колонок (только итог по строкам). */
export function parseCols(raw: string | null): SliceDim | null {
  if (raw === null) return 'zone'
  return DIMENSIONS.some((dim) => dim.id === raw) ? (raw as SliceDim) : null
}

export type PivotValue = 'count' | 'avg_score' | 'max_score' | 'orange' | 'red' | 'overdue_actions'

export const VALUES: Array<{ id: PivotValue; label: string }> = [
  { id: 'count', label: 'Число рисков' },
  { id: 'avg_score', label: 'Средний балл' },
  { id: 'max_score', label: 'Максимальный балл' },
  { id: 'orange', label: 'В оранжевой зоне' },
  { id: 'red', label: 'В красной зоне' },
  { id: 'overdue_actions', label: 'Просроченные мероприятия' },
]

export function parseValue(raw: string | null): PivotValue {
  return VALUES.some((v) => v.id === raw) ? (raw as PivotValue) : 'count'
}

const defaultCols = (rows: SliceDim): SliceDim => (rows === 'zone' ? 'category' : 'zone')

/**
 * Параметры сводной из адреса: строки, колонки (пусто — без колонок), значение. Измерение
 * «снимок» — только в режиме «снимок»; колонки не совпадают со строками. Невалидное —
 * значения по умолчанию.
 */
export function pivotParams(params: URLSearchParams) {
  const snapshot = parseMode(params.get('mode')) === 'snapshot'
  const allowed = (dim: SliceDim) => dim !== 'snapshot' || snapshot
  let rows = parseDim(params.get('rows'), 'category')
  if (!allowed(rows)) rows = 'category'
  let cols = parseCols(params.get('cols'))
  if (cols !== null && (!allowed(cols) || cols === rows)) cols = defaultCols(rows)
  return { rows, cols, value: parseValue(params.get('value')) }
}

/** Измерения, доступные в режиме среза («снимок» — только в режиме «снимок»). */
export const dimsFor = (mode: SliceMode) =>
  DIMENSIONS.filter((dim) => dim.id !== 'snapshot' || mode === 'snapshot')

/**
 * Нормализация адреса «Аналитики»: свободный текст из старых ссылок вырезается (152-ФЗ);
 * на карте и дашборде — один снимок (последний по дате); у сводной — валидные измерения.
 */
export function normalizeParams(
  params: URLSearchParams,
  snapshots?: Array<{ id: number; snapshot_date: string }>,
): URLSearchParams {
  const out = new URLSearchParams(params)
  for (const key of TEXT_PARAMS) out.delete(key)
  const tab = parseTab(out.get('tab'))
  const mode = parseMode(out.get('mode'))
  if (mode === 'snapshot' && (tab === 'heatmap' || tab === 'dashboard')) {
    const ids = snapshotIds(out)
    // Пока список снимков не загружен, «последний по дате» неизвестен — адрес не трогаем.
    if (ids.length > 1 && snapshots) {
      const dated = snapshots.filter((s) => ids.includes(s.id))
      const latest =
        dated.length > 0
          ? [...dated].sort(
              (a, b) => b.snapshot_date.localeCompare(a.snapshot_date) || b.id - a.id,
            )[0].id
          : ids[ids.length - 1]
      out.delete('snapshot_id')
      out.append('snapshot_id', String(latest))
    }
  }
  if (tab === 'pivot') {
    const { rows, cols } = pivotParams(out)
    if (out.has('rows') && out.get('rows') !== rows) out.set('rows', rows)
    const rawCols = out.get('cols')
    if (rawCols !== null && rawCols !== (cols ?? '')) out.set('cols', cols ?? '')
  }
  return out
}

/** Строка запроса сводной: срез + измерения. */
export function pivotSearch(slice: string, params: URLSearchParams) {
  const { rows, cols } = pivotParams(params)
  const out = new URLSearchParams(slice)
  out.set('rows', rows)
  if (cols) out.set('cols', cols)
  return out.toString()
}

/** Число с запятой (средний балл — один знак); пусто — «—». */
export function numberRu(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
}

/** Доля 0…1 → «37 %». */
export const shareRu = (share: number) =>
  `${(share * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`

/** Месяц «2026-10» → «окт. 2026». */
export function monthRu(month: string): string {
  const [year, m] = month.split('-').map(Number)
  if (!year || !m) return month
  return `${new Date(year, m - 1, 1).toLocaleDateString('ru-RU', { month: 'short' })} ${year}`
}

const MODE_CAPTIONS: Record<SliceMode, string> = {
  current: 'Текущая оценка',
  target: 'Целевая оценка',
  snapshot: 'Снимок',
}

/** Подпись среза: режим, снимки, версия методологии. */
export function sliceCaption(head: {
  mode: SliceMode
  snapshots: Array<{ snapshot_date: string }>
  version_number: string
}): string {
  const parts = [MODE_CAPTIONS[head.mode]]
  if (head.mode === 'snapshot' && head.snapshots.length > 0)
    parts[0] = `Снимок на ${head.snapshots.map((s) => dateRu(s.snapshot_date)).join(', ')}`
  parts.push(`методология ${head.version_number}`)
  return parts.join(' · ')
}

/** Режим «снимок»: что в ответе взято на сегодня, а не из снимка (current_fields сервера). */
const CURRENT_FIELD_LABELS: Record<string, string> = {
  subdivision: 'подразделение владельца',
  owner_subdivision_id: 'подразделение владельца',
  action_origin: 'происхождение мероприятий',
  flag: 'флаги качества',
  has_flags: 'наличие флагов',
  actions: 'мероприятия / «Нет плана»',
  no_plan: '«Нет плана»',
  overdue_actions: 'просроченные мероприятия',
  risks_with_flags: 'риски с флагами',
  open_flags: 'открытые флаги',
  open_questions: 'вопросы калибровки',
  execution: 'исполнение по месяцам',
}

/** «На сегодня, не из снимка: …» или null, если всё из снимка. */
export function currentFieldsNote(fields: string[]): string | null {
  const labels = [...new Set(fields.map((f) => CURRENT_FIELD_LABELS[f] ?? f))]
  return labels.length ? `На сегодня, не из снимка: ${labels.join(', ')}` : null
}

// ---------- переходы дашборда ----------

/** Переход показателя: адрес и признак «по всему контуру» (фильтры среза не выражаются). */
export interface MetricTarget {
  href: string
  wholeContour: boolean
}

/** Фильтры среза из адреса (без текста). */
const activeFilters = (params: URLSearchParams) =>
  SLICE_FILTER_PARAMS.filter((key) => params.getAll(key).some(Boolean))

/**
 * Просроченные мероприятия → реестр исполнения (?overdue=true). Из фильтров среза реестр
 * исполнения выражает только юрлицо (та же применимость); снимок, текст и прочие фильтры —
 * переход по всему контуру.
 */
export function overdueTarget(params: URLSearchParams, textSet: boolean): MetricTarget {
  const filters = activeFilters(params)
  const expressible =
    !textSet &&
    parseMode(params.get('mode')) !== 'snapshot' &&
    filters.every((key) => key === 'legal_entity_id')
  const out = new URLSearchParams({ overdue: 'true' })
  if (expressible)
    for (const id of params.getAll('legal_entity_id')) out.append('legal_entity_id', id)
  return { href: `/risk-actions?${out.toString()}`, wholeContour: !expressible }
}

/** Риски с флагами → реестр с has_flags=true и фильтрами среза; в режиме снимка и с текстом — флаги контура. */
export function flagsTarget(params: URLSearchParams, textSet: boolean): MetricTarget {
  if (textSet || parseMode(params.get('mode')) === 'snapshot')
    return { href: '/flags', wholeContour: true }
  return { href: `/risks?${registrySearch(params, { has_flags: ['true'] })}`, wholeContour: false }
}

/**
 * Зона дашборда → переход: реестр (zone / target_zone поверх фильтров среза), если фильтр
 * зоны среза не противоречит; иначе и в режиме снимка — список ячейки (cell «zone:…»).
 */
export function zoneDrill(params: URLSearchParams, zone: string): Drill {
  const mode = parseMode(params.get('mode'))
  const key = mode === 'target' ? 'target_zone' : 'zone'
  const base = params.getAll(key).filter(Boolean)
  const conflict = base.length > 0 && !(base.length === 1 && base[0] === zone)
  return {
    cell: [`zone:${zone}`],
    registry: mode === 'snapshot' || conflict ? null : { [key]: [zone] },
  }
}
