import { useMemo } from 'react'
import { SLICE_FILTER_PARAMS } from '../../../api/riskAnalytics'
import {
  useDictionary,
  useLegalEntities,
  usePositionOptions,
  useSubdivisionOptions,
} from '../matrix/hooks'
import { FLAG_LABELS, STATUS_KIND_LABELS, zoneLabel, type TextFilters } from '../matrix/model'
import type { RiskFlagKind, RiskStatusKind } from '../../../api/riskMatrix'

/** Русские названия фильтров среза (подпись выгрузок карты, FR-S-07). */
export const FILTER_LABELS: Record<string, string> = {
  q: 'поиск',
  owner: 'владелец',
  source_id: 'источник',
  category_id: 'категория',
  status_id: 'статус',
  origin_id: 'происхождение',
  legal_entity_id: 'юрлицо',
  status_kind: 'смысл статуса',
  zone: 'зона',
  priority: 'приоритет',
  level: 'уровень',
  probability: 'вероятность',
  consequence: 'тип последствий',
  owner_position_key: 'должность владельца',
  owner_vacant: 'владелец не назначен',
  owner_subdivision_id: 'подразделение владельца',
  process: 'процесс',
  flag: 'флаги',
  has_flags: 'есть флаги',
  no_plan: 'нет плана',
  target_priority: 'целевой приоритет',
  target_zone: 'целевая зона',
}

export type FilterLookup = (key: string, value: string) => string

const yesNo = (value: string) => (value === 'true' ? 'да' : value === 'false' ? 'нет' : value)

/** Значение фильтра без справочников: зоны, смысл статуса, флаги, да/нет; иначе — как есть. */
export const plainLookup: FilterLookup = (key, value) => {
  if (key === 'zone' || key === 'target_zone') return zoneLabel(value)
  if (key === 'status_kind') return STATUS_KIND_LABELS[value as RiskStatusKind] ?? value
  if (key === 'flag') return FLAG_LABELS[value as RiskFlagKind] ?? value
  if (key === 'has_flags' || key === 'no_plan' || key === 'owner_vacant') return yesNo(value)
  return value
}

/**
 * Фильтры среза текстом: «категория: Операционный; зона: Оранжевая». Свободный текст
 * не выводится — только «задан» (152-ФЗ).
 */
export function sliceFilterText(
  params: URLSearchParams,
  text: TextFilters,
  lookup: FilterLookup = plainLookup,
): string {
  const parts: string[] = []
  for (const key of SLICE_FILTER_PARAMS) {
    const label = FILTER_LABELS[key] ?? key
    if (key === 'q' || key === 'owner') {
      if (text[key].trim()) parts.push(`${label}: задан`)
      continue
    }
    const values = params.getAll(key).filter(Boolean)
    if (values.length) parts.push(`${label}: ${values.map((v) => lookup(key, v)).join(', ')}`)
  }
  return parts.length ? `Фильтры: ${parts.join('; ')}` : 'Фильтры: нет'
}

/** Значения фильтров из справочников контура (кэш общий с фильтрами среза). */
export function useFilterLookup(): FilterLookup {
  const sources = useDictionary('sources')
  const categories = useDictionary('categories')
  const statuses = useDictionary('risk_statuses')
  const origins = useDictionary('origins')
  const entities = useLegalEntities()
  const subdivisions = useSubdivisionOptions()
  const positions = usePositionOptions()
  return useMemo(() => {
    const maps: Record<string, Array<{ value: string; label: string }>> = {
      source_id: sources.options,
      category_id: categories.options,
      status_id: statuses.options,
      origin_id: origins.options,
      legal_entity_id: (entities.data ?? []).map((e) => ({ value: String(e.id), label: e.name })),
      owner_subdivision_id: subdivisions.options,
      owner_position_key: positions.options,
    }
    return (key, value) =>
      maps[key]?.find((option) => option.value === value)?.label ?? plainLookup(key, value)
  }, [
    sources.options,
    categories.options,
    statuses.options,
    origins.options,
    entities.data,
    subdivisions.options,
    positions.options,
  ])
}
