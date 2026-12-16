import { useQuery } from '@tanstack/react-query'
import { fetchItMethodology, IK, type ItZoneCode } from '../../api/it'
import type { RadarZone } from '../../components'

/** Шкала автоматизации по методологии заказчика: 1–5. */
export const IT_MIN = 1
export const IT_MAX = 5

/** Зона → токены дизайн-кода (только индикация зон зрелости). */
export const ZONE_TOKENS: Record<ItZoneCode, { main: string; light: string }> = {
  low: { main: 'zone-low', light: 'zone-low-100' },
  ok: { main: 'zone-ok', light: 'zone-ok-100' },
  high: { main: 'zone-high', light: 'zone-high-100' },
}

/** Зона уровня 1–5: 1–2 — «Недостаточно», 3–4 — «Эффективно», 5 — «Избыточно». */
export const zoneOf = (level: number): ItZoneCode =>
  level <= 2 ? 'low' : level <= 4 ? 'ok' : 'high'

/**
 * Концентрические зоны паутинки ИТ: границы посередине между уровнями, чтобы каждый
 * целый уровень лежал внутри своей зоны (2 — в «Недостаточно», 3 и 4 — в «Эффективно»).
 */
export const IT_RADAR_ZONES: readonly RadarZone[] = [
  {
    to: 2.5,
    fill: ZONE_TOKENS.low.light,
    stroke: ZONE_TOKENS.low.main,
    label: 'Недостаточно (1–2)',
  },
  { to: 4.5, fill: ZONE_TOKENS.ok.light, stroke: ZONE_TOKENS.ok.main, label: 'Эффективно (3–4)' },
  { to: 5, fill: ZONE_TOKENS.high.light, stroke: ZONE_TOKENS.high.main, label: 'Избыточно (5)' },
]

/** Методология (уровни 1–5 с критериями, зоны); `names` — уровень → название. */
export function useItLevels() {
  const query = useQuery({ queryKey: IK.levels, queryFn: fetchItMethodology, staleTime: Infinity })
  const levels = query.data?.levels ?? []
  const names = new Map(levels.map((item) => [item.level, item.name]))
  return {
    methodology: query.data ?? null,
    levels,
    zones: query.data?.zones ?? [],
    names,
    isLoading: query.isLoading,
    error: query.error,
  }
}
