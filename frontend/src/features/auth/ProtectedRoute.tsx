import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { tablePreferencesQuery } from '../../api/uiPreferences'
import { clearTablePrefs } from '../../components/prefsStore'
import { AUTH_CHANNEL, useMe } from './useAuth'

/** Пока нет сессии — редирект на /login. После входа — предзагрузка настроек столбцов таблиц. */
export function ProtectedRoute() {
  const location = useLocation()
  const client = useQueryClient()
  const { data: user, isPending, isError } = useMe()
  const userKey = user ? ((user as { id?: string }).id ?? user.login) : null
  useQuery({ ...tablePreferencesQuery, enabled: Boolean(user) })

  // Сменился пользователь (вход другим в соседней вкладке) — настройки прежнего не применяются.
  const previous = useRef(userKey)
  useEffect(() => {
    if (previous.current && userKey && previous.current !== userKey) clearTablePrefs(client)
    previous.current = userKey
  }, [client, userKey])

  // Выход в соседней вкладке — настройки сессии сбрасываются и здесь.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(AUTH_CHANNEL)
    channel.onmessage = (event) => {
      if (event.data === 'logout') clearTablePrefs(client)
    }
    return () => channel.close()
  }, [client])

  if (isPending) return <div role="status" aria-label="Загрузка" />
  if (isError || !user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return <Outlet />
}
