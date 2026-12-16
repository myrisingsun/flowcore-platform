import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RK, type RiskVersion } from '../../../api/risk'
import { useToast } from '../../../components'

/**
 * Сохранение раздела черновика: ответ — полная версия, она кладётся в кэш версии;
 * анализ влияния и список версий (дата изменения) перечитываются.
 */
export function useDraftSave<T>(
  version: RiskVersion,
  save: (id: number, body: T) => Promise<RiskVersion>,
  done = 'Раздел сохранён',
) {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (body: T) => save(version.id, body),
    onSuccess: async (updated) => {
      queryClient.setQueryData(RK.version(updated.id), updated)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: RK.impact(updated.id) }),
        queryClient.invalidateQueries({ queryKey: RK.versions }),
      ])
      if (done) toast.show(done)
    },
  })
}

/** Текст поля в режиме чтения: пустое — «—». */
export const show = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? '—' : String(value)

/** Ошибки строк поля-массива формы (RHF кладёт их в массив с пропусками). */
export function rowsOf<T>(
  errors: { [index: number]: T | undefined } | undefined,
): Array<T | undefined> {
  return Array.isArray(errors) ? (errors as Array<T | undefined>) : []
}
