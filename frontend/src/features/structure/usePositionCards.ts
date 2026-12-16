import { useQueries, type UseQueryResult } from '@tanstack/react-query'
import { useMemo } from 'react'
import { ApiError } from '../../api/client'
import {
  fetchPosition,
  QK,
  type Position,
  type PositionControlPoint,
  type PositionProcess,
} from '../../api/reference'
import { mergeControlPoints, mergeProcesses } from './positionModel'

export interface PositionCards {
  /** карточки загруженных ключей, в порядке ключей */
  positions: Position[]
  /**
   * Процессы всех загруженных ключей: одна строка на процесс, роли без повторов. null — идёт
   * загрузка или не загрузился ни один ключ.
   */
  processes: PositionProcess[] | null
  /**
   * Контрольные точки всех загруженных ключей (спринт 38): одна строка на привязку. null — как у
   * `processes`.
   */
  controlPoints: PositionControlPoint[] | null
  loading: boolean
  /** ошибка — только если не загрузился ни один ключ (остальные объединяются) */
  error: unknown
  /** ключи, которых нет в оргструктуре (ответ 404) */
  missing: string[]
}

const combine = (results: UseQueryResult<Position>[]) => ({
  positions: results.flatMap((r) => (r.data ? [r.data] : [])),
  loading: results.some((r) => r.isLoading),
  failure: results.find((r) => r.error)?.error ?? null,
  /** номера ключей с ответом 404 */
  missingAt: results.flatMap((r, i) =>
    r.error instanceof ApiError && r.error.status === 404 ? [i] : [],
  ),
})

/**
 * Карточки должности по всем её ключам (строка органиграммы может объединять несколько строк
 * оргструктуры) и их процессы одним списком — окно должности и подсветка владельца на схеме
 * процессной модели. Ключ уходит в путь запроса закодированным (`fetchPosition`).
 */
export function usePositionCards(keys: readonly string[]): PositionCards {
  const { positions, loading, failure, missingAt } = useQueries({
    queries: keys.map((key) => ({
      queryKey: QK.position(key),
      queryFn: () => fetchPosition(key),
    })),
    combine,
  })
  return useMemo(
    () => ({
      positions,
      processes:
        loading || positions.length === 0
          ? null
          : mergeProcesses(positions.map((p) => p.processes)),
      controlPoints:
        loading || positions.length === 0
          ? null
          : mergeControlPoints(positions.map((p) => p.control_points ?? [])),
      loading,
      error: positions.length === 0 ? failure : null,
      missing: missingAt.map((i) => keys[i]),
    }),
    [positions, loading, failure, missingAt, keys],
  )
}
