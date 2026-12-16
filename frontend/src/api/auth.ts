import { apiFetch, ApiError } from './client'
import type { ContourCode } from './contour'
import type { components } from './schema'

export type Role = 'admin' | 'calc_user' | 'viewer'

/** Подписи ролей (ADR-22): admin — администратор сервиса, calc_user и viewer — роли в контуре. */
export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Администратор',
  calc_user: 'Пользователь',
  viewer: 'Гость',
}
/** Роль пользователя в контуре (ADR-08): GET /auth/me → contours. */
export interface ContourAccess {
  code: ContourCode
  name: string
  short_name: string
  org_name: string | null
  role: Role
}
/**
 * В схеме role — строка; сервер отдаёт только значения Role. `role` устарело (ADR-08):
 * права считаются по роли в текущем контуре из `contours`.
 */
/* В схеме ContourRoleOut code и role — строки; сервер отдаёт только значения ContourCode и Role. */
export type CurrentUser = Omit<components['schemas']['UserOut'], 'role' | 'contours'> & {
  role: Role
  contours: ContourAccess[]
}
export type LoginPayload = components['schemas']['LoginRequest']
export type PasswordChange = components['schemas']['PasswordChangeIn']

export const ME_QUERY_KEY = ['auth', 'me'] as const

/** Текущий пользователь или `null`, если сессии нет (401). */
export async function fetchMe(): Promise<CurrentUser | null> {
  try {
    return await apiFetch<CurrentUser>('/auth/me')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

export async function login(payload: LoginPayload): Promise<void> {
  await apiFetch<unknown>('/auth/login', { method: 'POST', body: payload })
}

export async function logout(): Promise<void> {
  await apiFetch<void>('/auth/logout', { method: 'POST' })
}

/** Смена своего пароля (ADR-22): 204 и новая cookie — текущая сессия продолжается. */
export async function changePassword(payload: PasswordChange): Promise<void> {
  await apiFetch<void>('/auth/password', { method: 'POST', body: payload })
}
