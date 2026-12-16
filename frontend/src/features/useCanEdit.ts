import type { Role } from '../api/auth'
import { useMe } from './auth/useAuth'
import { useContour } from './contour/useContour'

/** Роли с правом изменения (ADR-22): администратор и пользователь; гость — только чтение. */
export const canEditRole = (role: Role | undefined): boolean =>
  role === 'admin' || role === 'calc_user'

/** Изменение данных текущего контура: администратор и пользователь (ADR-22). */
export function useCanEdit(): boolean {
  return canEditRole(useContour().role)
}

/** Администратор сервиса (`/auth/me.is_admin`): управление пользователями (ADR-22). */
export function useIsServiceAdmin(): boolean {
  return useMe().data?.is_admin === true
}
