import { useQuery } from '@tanstack/react-query'
import { fetchNotifications, RAK } from '../../../api/riskActions'

/** Обновление ленты — раз в минуту, пока открыта вкладка. */
const POLL_MS = 60_000

/**
 * Лента уведомлений модуля рисков (FR-A-09): счётчик непрочитанных и последние уведомления.
 * Колокольчик в шапке (`HeaderBell`) объединяет её с заданиями очереди; лента есть только у
 * admin в контуре с модулем рисков (`enabled`), иначе запросов нет.
 */
export function useRiskFeed(enabled = true) {
  return useQuery({
    queryKey: RAK.feed,
    queryFn: fetchNotifications,
    refetchInterval: POLL_MS,
    staleTime: 30_000,
    enabled,
  })
}
