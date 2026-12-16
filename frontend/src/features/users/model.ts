import { ApiError } from '../../api/client'
import { ROLE_LABELS, type ContourAccess } from '../../api/auth'
import type { ContourRole, ServiceUser } from '../../api/users'

/** Логин — латиница, цифры и `._@-`, до 100 символов; уникален без учёта регистра (ADR-22). */
export const LOGIN_PATTERN = /^[A-Za-z0-9._@-]+$/
export const LOGIN_MAX = 100
export const LOGIN_HINT = 'Латинские буквы, цифры, точка, дефис, подчёркивание, @'

/** Пароль — не короче 8 символов (как на сервере, ADR-22). */
export const MIN_PASSWORD = 8
export const PASSWORD_HINT = `Не короче ${MIN_PASSWORD} символов`

/** Роль в контуре в форме пользователя: '' — нет доступа. */
export type RoleChoice = ContourRole | ''

export const ROLE_OPTIONS: Array<{ value: RoleChoice; label: string }> = [
  { value: '', label: 'Нет доступа' },
  { value: 'calc_user', label: ROLE_LABELS.calc_user },
  { value: 'viewer', label: ROLE_LABELS.viewer },
]

/** «Администратор» или «Застройщик: Пользователь · УК: Гость»; без ролей — «Нет доступа». */
export function rolesText(user: ServiceUser, contours: ContourAccess[]): string {
  if (user.is_admin) return ROLE_LABELS.admin
  const parts = contours
    .filter((contour) => user.roles[contour.code])
    .map((contour) => `${contour.short_name}: ${ROLE_LABELS[user.roles[contour.code]!]}`)
  return parts.length > 0 ? parts.join(' · ') : 'Нет доступа'
}

export type UserStatus = 'active' | 'inactive' | 'locked'

export const STATUS_LABELS: Record<UserStatus, string> = {
  active: 'Активен',
  inactive: 'Отключён',
  locked: 'Заблокирован',
}

export const statusOf = (user: ServiceUser): UserStatus =>
  !user.is_active ? 'inactive' : user.locked ? 'locked' : 'active'

/** Текст ошибки сервера (`detail` — по-русски); 422 без текста — подсказка о полях. */
export function serverError(error: unknown): string {
  if (error instanceof ApiError) {
    if (
      error.status === 422 &&
      error.message === 'Не удалось выполнить запрос. Попробуйте ещё раз.'
    )
      return `Сервер не принял значения: проверьте поля формы (пароль — ${PASSWORD_HINT.toLowerCase()}).`
    if (error.status === 403)
      return 'Недостаточно прав: управлять пользователями может только администратор сервиса.'
    return error.message
  }
  return 'Не удалось выполнить запрос. Попробуйте ещё раз.'
}
