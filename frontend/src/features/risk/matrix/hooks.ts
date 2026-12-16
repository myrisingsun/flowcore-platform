import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { fetchTree, QK } from '../../../api/reference'
import { fetchRiskDictionary, RK, type RiskDictionaryKind } from '../../../api/risk'
import { fetchLegalEntities, RMK, type RiskLegalEntity } from '../../../api/riskMatrix'
import { fetchProcessProfiles, RLK } from '../../../api/riskLinking'

/** Значения справочника рисков (S16) для фильтров и форм; кэш общий с методологией. */
export function useDictionary(kind: RiskDictionaryKind) {
  const query = useQuery({
    queryKey: RK.dictionary(kind, false),
    queryFn: () => fetchRiskDictionary(kind, false),
    staleTime: 60_000,
  })
  const options = useMemo(
    () => (query.data ?? []).map((item) => ({ value: String(item.id), label: item.name })),
    [query.data],
  )
  return { ...query, options }
}

/**
 * Юрлица контура (GET /risk/legal-entities) в порядке сервера: действующие и, если переданы,
 * уже отмеченные у риска (даже неактивные — чтобы отметку можно было снять).
 */
export function useLegalEntities(marked: RiskLegalEntity[] = []) {
  const query = useQuery({
    queryKey: RMK.legalEntities,
    queryFn: fetchLegalEntities,
    staleTime: 60_000,
  })
  const options = useMemo(() => {
    const markedIds = new Set(marked.map((entity) => entity.id))
    const list = (query.data ?? []).filter((e) => e.is_active || markedIds.has(e.id))
    for (const entity of marked) if (!list.some((e) => e.id === entity.id)) list.push(entity)
    return list.map((entity) => ({ value: String(entity.id), label: entity.name }))
  }, [query.data, marked])
  return { ...query, options }
}

/** Должности контура (оргструктура) для фильтра «Должность владельца»: ключ → «должность · подразделение». */
export function usePositionOptions() {
  const query = useQuery({ queryKey: QK.tree, queryFn: fetchTree, staleTime: 60_000 })
  const options = useMemo(
    () =>
      (query.data ?? []).flatMap((unit) =>
        unit.subdivisions.flatMap((sub) =>
          sub.positions.map((p) => ({ value: p.key, label: `${p.name} · ${sub.name}` })),
        ),
      ),
    [query.data],
  )
  return { ...query, options }
}

/** Подразделения контура (оргструктура) для фильтра «Подразделение владельца»: id → название. */
export function useSubdivisionOptions() {
  const query = useQuery({ queryKey: QK.tree, queryFn: fetchTree, staleTime: 60_000 })
  const options = useMemo(
    () =>
      (query.data ?? []).flatMap((unit) =>
        unit.subdivisions.map((sub) => ({
          value: String(sub.id),
          label: `${sub.name} · ${unit.business_unit.name}`,
        })),
      ),
    [query.data],
  )
  return { ...query, options }
}

/** Процессы перечня контура для фильтра и привязки: номер → «номер · название». */
export function useProcessOptions() {
  const query = useQuery({
    queryKey: RLK.processes(true),
    queryFn: () => fetchProcessProfiles(true),
    staleTime: 60_000,
  })
  const options = useMemo(
    () =>
      (query.data ?? []).map((p) => ({
        value: p.number,
        label: `${p.number} · ${p.name ?? 'нет в перечне'}`,
      })),
    [query.data],
  )
  return { ...query, options }
}
