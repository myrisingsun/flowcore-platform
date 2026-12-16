/**
 * Текущий контур (ADR-08): «Застройщик» или «Управляющая компания».
 *
 * Источник истины — первый сегмент URL (`/developer/...`, `/mc/...`). `ContourRoute` при рендере
 * записывает контур сюда, а отсюда его читают единая точка запросов (`api/client.ts`, заголовок
 * `X-Contour`) и фабрики ключей TanStack Query (первый элемент ключа — контур), поэтому кэш
 * разных контуров не смешивается.
 */

export const CONTOUR_CODES = ['developer', 'mc'] as const
export type ContourCode = (typeof CONTOUR_CODES)[number]

/** Полное название — в шапке, короткое — на переключателе. */
export const CONTOUR_LABELS: Record<ContourCode, { name: string; short: string }> = {
  developer: { name: 'Застройщик', short: 'Застройщик' },
  mc: { name: 'Управляющая компания', short: 'УК' },
}

/** Расчёт, драйверы и документы есть только там, где загружена методика; для УК её пока нет. */
export const CALC_ENABLED: Record<ContourCode, boolean> = { developer: true, mc: false }

/** Модуль рисков (ADR-09, ADR-39) — в обоих контурах; данные и методика — по контуру. */
export const RISK_ENABLED: Record<ContourCode, boolean> = { developer: true, mc: true }

export const MC_CALC_STUB = 'Методика расчёта УК будет подключена после загрузки модели.'

export const isContourCode = (value: string | undefined): value is ContourCode =>
  (CONTOUR_CODES as readonly string[]).includes(value ?? '')

let current: ContourCode | null = null

export const getContour = (): ContourCode | null => current
export const setContour = (code: ContourCode | null): void => {
  current = code
}

/** Ключ кэша текущего контура: `[контур, ...части]`. */
export const scoped = <const T extends readonly unknown[]>(...parts: T) =>
  [current ?? 'none', ...parts] as const
