import { apiFetch, ApiError } from './client'
import type { components } from './schema'

/**
 * Настройки интерфейса текущего пользователя (спринт 25): столбцы таблиц — скрытые и ширины.
 * Не зависят от контура (без X-Contour), ответы — no-store. Ключ — `table:<id таблицы>`.
 */

type S = components['schemas']

/** Значение настройки таблицы: ключи скрытых столбцов и ширины в px (целые 40…2000). */
export type TablePrefsValue = S['TablePreferenceOut']
export type TablePrefsBody = S['TablePreferenceIn']
export type UiPreference = S['UiPreferenceOut']

/** Кэш всех настроек таблиц: один ключ на сессию, без контура (см. useLogout — сброс). */
export const UI_PREFS_KEY = ['me', 'ui-preferences', 'table'] as const

export const tablePrefKey = (id: string) => `table:${id}`

export const fetchTablePreferences = () =>
  apiFetch<UiPreference[]>('/me/ui-preferences?prefix=table:')

export const saveUiPreference = (
  key: string,
  value: TablePrefsBody,
  options: { keepalive?: boolean } = {},
) => apiFetch<UiPreference>(`/me/ui-preferences/${key}`, { method: 'PUT', body: value, ...options })

export const deleteUiPreference = (key: string) =>
  apiFetch<void>(`/me/ui-preferences/${key}`, { method: 'DELETE' })

/** Настройка одной таблицы; `null` — не сохранялась (404). */
export async function fetchUiPreference(key: string): Promise<UiPreference | null> {
  try {
    return await apiFetch<UiPreference>(`/me/ui-preferences/${key}`)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** Повтор предзагрузки: сеть и 5xx — до 2 раз; 4xx (нет сессии) — без повтора. */
const retryPrefs = (count: number, error: unknown) =>
  count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500)

/**
 * Предзагрузка после входа — один запрос на все таблицы. Пока она не удалась, таблицы
 * показываются по умолчанию; изменение настройки ждёт её (или загружает свою настройку).
 */
export const tablePreferencesQuery = {
  queryKey: UI_PREFS_KEY,
  queryFn: fetchTablePreferences,
  staleTime: Infinity,
  gcTime: Infinity,
  retry: retryPrefs,
  retryDelay: (attempt: number) => 300 * 2 ** attempt,
} as const
