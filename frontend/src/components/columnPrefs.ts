import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { tablePreferencesQuery, tablePrefKey, type TablePrefsValue } from '../api/uiPreferences'
import { prefsStore } from './prefsStore'
import { useOptionalToast } from './Toast'

/**
 * Настройка столбцов таблицы (спринт 25): видимость и ширина, хранятся в учётной записи
 * (`/me/ui-preferences/table:<id>`). Модель и чистые функции + хук состояния `useTableColumns`.
 */

/** Описание столбца, нужное настройке (та же форма у `Column` таблицы и `CardColumn`). */
export interface ColumnMeta {
  key: string
  header: string
  /** Столбец нельзя скрыть (код, название). По умолчанию — первый столбец с подписью. */
  required?: boolean
  /** Наименьшая ширина при изменении, px (не меньше 40) */
  minWidth?: number
  /** Ширина «по умолчанию» (двойной щелчок, Home); без неё — естественная ширина столбца */
  defaultWidth?: number
  /**
   * Скрыт по умолчанию (новые поля, спринт 33). Ключ такого столбца в `hidden` настройки
   * означает «показан»: в списке — отличия от умолчания, формат API и старые настройки прежние.
   */
  defaultHidden?: boolean
}

/** Лимиты API: ширина 40…2000 px, не больше 100 элементов, ключ столбца — латиница и `_.-`. */
export const WIDTH_MIN = 40
export const WIDTH_MAX = 2000
const MAX_ITEMS = 100
const COLUMN_KEY = /^[A-Za-z0-9_.-]{1,64}$/
/** Наименьшая ширина столбца без `minWidth`: подпись заголовка в одну-две строки. */
export const DEFAULT_MIN_WIDTH = 56
/** Пауза перед сохранением (перетаскивание, стрелки, серия отметок — одним запросом). */
export const SAVE_DELAY_MS = 500

export const EMPTY_PREFS: TablePrefsValue = { hidden: [], widths: {} }

/** Столбец настраивается: есть подпись (служебные столбцы действий — нет) и допустимый ключ. */
export const isConfigurable = (column: ColumnMeta) =>
  Boolean(column.header) && COLUMN_KEY.test(column.key)

/** Обязательные столбцы: отмеченные `required` и первый столбец с подписью (если не `false`). */
export function requiredKeys(columns: readonly ColumnMeta[]): Set<string> {
  const keys = new Set(columns.filter((c) => c.required).map((c) => c.key))
  const first = columns.find(isConfigurable)
  if (first && first.required !== false) keys.add(first.key)
  return keys
}

export const minWidthOf = (column: ColumnMeta) =>
  Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(column.minWidth ?? DEFAULT_MIN_WIDTH)))

/** Ширина в допустимых границах столбца, целые px. */
export const clampWidth = (column: ColumnMeta, width: number) =>
  Math.min(WIDTH_MAX, Math.max(minWidthOf(column), Math.round(width)))

const validWidth = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= WIDTH_MIN && value <= WIDTH_MAX

/** Значение с сервера (или из кэша) в форму настройки; лишнее и неверное отбрасывается. */
export function normalizePrefs(value: unknown): TablePrefsValue {
  if (typeof value !== 'object' || value === null) return EMPTY_PREFS
  const raw = value as { hidden?: unknown; widths?: unknown }
  const hidden = Array.isArray(raw.hidden)
    ? [...new Set(raw.hidden.filter((k): k is string => typeof k === 'string'))]
    : []
  const widths: Record<string, number> = {}
  if (typeof raw.widths === 'object' && raw.widths !== null)
    for (const [key, width] of Object.entries(raw.widths as Record<string, unknown>))
      if (validWidth(width)) widths[key] = Math.round(width)
  return { hidden, widths }
}

/** Тело PUT в лимитах API: ключи по шаблону, целые ширины 40…2000, ≤ 100 элементов. */
export function toBody(value: TablePrefsValue): TablePrefsValue {
  const hidden = [...new Set(value.hidden)].filter((k) => COLUMN_KEY.test(k)).slice(0, MAX_ITEMS)
  const widths = Object.fromEntries(
    Object.entries(value.widths)
      .filter(([key, width]) => COLUMN_KEY.test(key) && Number.isFinite(width))
      .slice(0, MAX_ITEMS)
      .map(([key, width]) => [key, Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(width)))]),
  )
  return { hidden, widths }
}

export const isEmptyPrefs = (value: TablePrefsValue) =>
  value.hidden.length === 0 && Object.keys(value.widths).length === 0

/**
 * Видимые столбцы в порядке таблицы: скрытые убираются, обязательные и служебные — всегда.
 * `hidden` — ключи, переключённые относительно умолчания (у `defaultHidden` — показанные).
 */
export function visibleColumns<C extends ColumnMeta>(
  columns: readonly C[],
  hidden: readonly string[],
): C[] {
  const required = requiredKeys(columns)
  const toggled = new Set(hidden)
  return columns.filter(
    (c) => !isConfigurable(c) || required.has(c.key) || toggled.has(c.key) === !!c.defaultHidden,
  )
}

/** Значение `hidden`, при котором видны все столбцы: ключи скрытых по умолчанию. */
const allShown = (columns: readonly ColumnMeta[]) =>
  columns.filter((c) => isConfigurable(c) && c.defaultHidden).map((c) => c.key)

/** Состояние настройки столбцов одной таблицы. */
export interface TableColumns<C extends ColumnMeta> {
  id: string
  /** Все столбцы таблицы */
  columns: readonly C[]
  /** Видимые столбцы (стабильный массив при неизменных `columns` и настройке) */
  visible: C[]
  /** Столбцы панели «Столбцы» — с подписью, в порядке таблицы */
  configurable: C[]
  required: Set<string>
  /** Ключи скрытых настраиваемых столбцов */
  hidden: Set<string>
  /** Сохранённые ширины видимых столбцов, px */
  widths: Record<string, number>
  /** Есть сохранённая настройка (иначе «Сбросить» неактивна) */
  customized: boolean
  setVisible: (key: string, visible: boolean) => void
  showAll: () => void
  reset: () => void
  /** Ширина столбца; `null` — по умолчанию */
  setWidth: (key: string, width: number | null) => void
}

/**
 * Настройка столбцов таблицы `id`: значение — из предзагруженного кэша всех таблиц (пока он не
 * пришёл — вид по умолчанию, без ожидания) или локальный черновик (`prefsStore`). Изменения
 * применяются сразу; на сервер — PUT с паузой `SAVE_DELAY_MS`, по очереди; ошибка —
 * уведомление, экран не откатывается. «Сбросить» — DELETE после ушедших запросов.
 */
export function useTableColumns<C extends ColumnMeta>(
  id: string,
  columns: readonly C[],
): TableColumns<C> {
  const key = tablePrefKey(id)
  const client = useQueryClient()
  const store = prefsStore(client)
  const toast = useOptionalToast()
  useEffect(() => {
    store.setNotify(toast?.show ?? null)
  }, [store, toast])
  const list = useQuery(tablePreferencesQuery)
  const stored = list.data?.find((item) => item.key === key)?.value
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(key, listener),
    [store, key],
  )
  const local = useSyncExternalStore(
    subscribe,
    () => store.get(key),
    () => undefined,
  )
  const prefs = useMemo(() => local ?? normalizePrefs(stored), [local, stored])
  const commit = useCallback(
    (change: (current: TablePrefsValue) => TablePrefsValue) => store.commit(key, change),
    [store, key],
  )

  const required = useMemo(() => requiredKeys(columns), [columns])
  const configurable = useMemo(() => columns.filter(isConfigurable), [columns])
  const visible = useMemo(() => visibleColumns(columns, prefs.hidden), [columns, prefs.hidden])
  const hidden = useMemo(() => {
    const visibleKeys = new Set(visible.map((c) => c.key))
    return new Set(configurable.filter((c) => !visibleKeys.has(c.key)).map((c) => c.key))
  }, [configurable, visible])
  const widths = useMemo(() => {
    const result: Record<string, number> = {}
    for (const column of visible)
      if (isConfigurable(column) && prefs.widths[column.key] !== undefined)
        // границы API; minWidth столбца — только при изменении (естественная может быть уже)
        result[column.key] = Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, prefs.widths[column.key]))
    return result
  }, [visible, prefs.widths])

  const setVisible = useCallback(
    (column: string, show: boolean) => {
      if (required.has(column)) return
      const byDefault = !columns.find((c) => c.key === column)?.defaultHidden
      commit((current) => {
        const rest = current.hidden.filter((k) => k !== column)
        return { ...current, hidden: show === byDefault ? rest : [...rest, column] }
      })
    },
    [commit, required, columns],
  )
  const showAll = useCallback(
    () => commit((current) => ({ ...current, hidden: allShown(columns) })),
    [commit, columns],
  )
  const setWidth = useCallback(
    (column: string, width: number | null) =>
      commit((current) => {
        const widths = { ...current.widths }
        if (width === null) delete widths[column]
        else widths[column] = width
        return { ...current, widths }
      }),
    [commit],
  )
  const reset = useCallback(() => store.reset(key), [store, key])

  return {
    id,
    columns,
    visible,
    configurable,
    required,
    hidden,
    widths,
    customized: !isEmptyPrefs(prefs),
    setVisible,
    showAll,
    reset,
    setWidth,
  }
}
