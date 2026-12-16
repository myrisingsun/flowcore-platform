import { useCanEdit } from '../../useCanEdit'

/** Карточка риска только для чтения: риск удалён или роль — гость (ADR-22). */
export function useRiskReadOnly(card: { deleted: boolean }): boolean {
  const canEdit = useCanEdit()
  return card.deleted || !canEdit
}
