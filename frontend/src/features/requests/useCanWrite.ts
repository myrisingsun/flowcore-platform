import { useCanEdit } from '../useCanEdit'

/**
 * Создавать, изменять и рассчитывать запросы могут администратор и пользователь текущего
 * контура; гость — только чтение (ADR-22).
 */
export function useCanWrite(): boolean {
  return useCanEdit()
}
