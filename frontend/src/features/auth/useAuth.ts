import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchMe, login, logout, ME_QUERY_KEY, type LoginPayload } from '../../api/auth'
import { clearTablePrefs } from '../../components/prefsStore'

/** Канал между вкладками: выход в одной вкладке сбрасывает настройки интерфейса в остальных. */
export const AUTH_CHANNEL = 'headcount-auth'

function broadcastLogout() {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(AUTH_CHANNEL)
  channel.postMessage('logout')
  channel.close()
}

export function useMe() {
  return useQuery({ queryKey: ME_QUERY_KEY, queryFn: fetchMe, staleTime: 60_000, retry: false })
}

export function useLogin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (payload: LoginPayload) => {
      await login(payload)
      return queryClient.fetchQuery({ queryKey: ME_QUERY_KEY, queryFn: fetchMe, staleTime: 0 })
    },
    onSuccess: (user) => {
      clearTablePrefs(queryClient)
      queryClient.setQueryData(ME_QUERY_KEY, user)
    },
  })
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    // Отложенные PUT настроек не отправляются после выхода (иначе 401 и уведомление на входе).
    onMutate: () => clearTablePrefs(queryClient),
    mutationFn: logout,
    onSettled: () => {
      // Данные прежней сессии (в том числе ФИО) не остаются в памяти вкладки.
      queryClient.clear()
      queryClient.setQueryData(ME_QUERY_KEY, null)
      // Настройки интерфейса — свои у каждого пользователя: следующий вход загрузит заново.
      clearTablePrefs(queryClient)
      broadcastLogout()
    },
  })
}
