import { useQueryClient } from '@tanstack/react-query'
import { RAK, type RiskActionCard } from '../../../api/riskActions'
import { RMK } from '../../../api/riskMatrix'

/**
 * После изменения меры: карточка — из ответа сервера, остальное под ключом матрицы (реестр
 * исполнения, карточки рисков с флагом «Нет плана», «Мои задачи») — заново.
 */
export function useCardUpdate(code: string) {
  const queryClient = useQueryClient()
  const cardKey = RAK.card(code).join('/')
  return async (card: RiskActionCard) => {
    queryClient.setQueryData(RAK.card(code), card)
    await queryClient.invalidateQueries({
      queryKey: RMK.all,
      predicate: (query) => query.queryKey.join('/') !== cardKey,
    })
  }
}
