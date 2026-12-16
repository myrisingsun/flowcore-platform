/** Зона зрелости процессов (CMMI 0–5): 0–1 «Низкая», 2–3 «Развивающаяся», 4–5 «Высокая». */
export type MaturityZone = 'low' | 'mid' | 'high'

export const MATURITY_ZONE_ORDER: readonly MaturityZone[] = ['low', 'mid', 'high']

export const MATURITY_ZONE_LABELS: Record<MaturityZone, string> = {
  low: 'Низкая',
  mid: 'Развивающаяся',
  high: 'Высокая',
}

/** Уровни зоны — для легенд и подсказок. */
export const MATURITY_ZONE_RANGES: Record<MaturityZone, string> = {
  low: '0–1',
  mid: '2–3',
  high: '4–5',
}

/** Зона → токены дизайн-кода (`--maturity-*`, только индикация зрелости процессов). */
export const MATURITY_ZONE_TOKENS: Record<MaturityZone, { main: string; light: string }> = {
  low: { main: 'maturity-low', light: 'maturity-low-100' },
  mid: { main: 'maturity-mid', light: 'maturity-mid-100' },
  high: { main: 'maturity-high', light: 'maturity-high-100' },
}

/**
 * Зона уровня или среднего. Границы — посередине между уровнями (1,5 и 3,5): целые уровни
 * 0–1 → «Низкая», 2–3 → «Развивающаяся», 4–5 → «Высокая»; среднее 2,7 → «Развивающаяся».
 */
export const maturityZoneOf = (value: number): MaturityZone =>
  value < 1.5 ? 'low' : value < 3.5 ? 'mid' : 'high'
