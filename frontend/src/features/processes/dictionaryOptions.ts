import { useQuery } from '@tanstack/react-query'
import { fetchProcessModel, PMK, type ArtifactKind } from '../../api/processModel'
import type { PickerOption } from './DictionaryPicker'

/** Подписи видов записи «Документы и информация»; вид не указан — подписи нет. */
export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  document: 'Документ',
  information: 'Информация',
  decision: 'Решение',
  material: 'Материальный ресурс',
  other: 'Другое',
}

const EMPTY: readonly PickerOption[] = []

/**
 * Записи справочников для полей карточки процесса: из ответа процессной модели (кэш страницы),
 * пока модель не загружена — пустые списки.
 */
export function useDictionaryOptions(): {
  artifacts: readonly PickerOption[]
  parties: readonly PickerOption[]
} {
  const { data } = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  return {
    artifacts:
      data?.artifacts?.map((a) => ({
        id: a.id,
        name: a.name,
        hint: a.kind ? ARTIFACT_KIND_LABELS[a.kind] : undefined,
      })) ?? EMPTY,
    parties: data?.parties?.map((p) => ({ id: p.id, name: p.name })) ?? EMPTY,
  }
}
