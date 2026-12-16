import { Chip } from '../../components'
import { useMaturityLevels } from './levels'
import { MATURITY_ZONE_LABELS, maturityZoneOf } from './zones'

/** Чип уровня зрелости в цвете зоны: «3 · Определённый» или «не оценено». */
export function MaturityChip({ level, name }: { level: number | null; name?: string }) {
  const { names } = useMaturityLevels()
  if (level === null) return <Chip>не оценено</Chip>
  const label = name ?? names.get(level)
  return <ZoneChip value={level}>{label ? `${level} · ${label}` : String(level)}</ZoneChip>
}

/** Чип зоны зрелости по уровню или среднему: «Развивающаяся». */
export function MaturityZoneChip({ value }: { value: number }) {
  return <ZoneChip value={value}>{MATURITY_ZONE_LABELS[maturityZoneOf(value)]}</ZoneChip>
}

/** Цвет зоны — тон общего чипа `maturity_*` (токены `--maturity-*`). */
function ZoneChip({ value, children }: { value: number; children: string }) {
  const zone = maturityZoneOf(value)
  return (
    <Chip tone={`maturity_${zone}`} data-maturity-zone={zone}>
      {children}
    </Chip>
  )
}
