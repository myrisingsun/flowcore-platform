import { Chip } from '../../components'
import { useItLevels, zoneOf } from './levels'

/** Чип оценки автоматизации «3 · Средний» в цвете зоны или «не оценено». */
export function ItChip({ level, name }: { level: number | null; name?: string }) {
  const { levels } = useItLevels()
  if (level === null) return <Chip>не оценено</Chip>
  const item = levels.find((l) => l.level === level)
  const label = name ?? item?.name
  const zone = item?.zone ?? zoneOf(level)
  return <Chip tone={`zone_${zone}`}>{label ? `${level} · ${label}` : String(level)}</Chip>
}
