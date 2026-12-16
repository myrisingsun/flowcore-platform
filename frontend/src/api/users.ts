import { apiFetch } from './client'
import type { components } from './schema'

/**
 * Пользователи сервиса (спринт 32, ADR-22) — только администратору сервиса (`is_admin`).
 * Ответы содержат ФИО (`full_name`): не класть в адрес страницы, localStorage и консоль.
 * Пользователи не принадлежат контуру — ключи кэша без контура.
 */

type S = components['schemas']

export type ServiceUser = S['UserAdminOut']
export type UserCreate = S['UserCreateIn']
export type UserPatch = S['UserPatchIn']
/** Роль в контуре: администратор сервиса — флаг, а не роль. */
export type ContourRole = 'calc_user' | 'viewer'

export const UK = {
  all: ['admin-users'] as const,
  list: (includeInactive: boolean) => ['admin-users', { includeInactive }] as const,
}

export const fetchUsers = (includeInactive: boolean) =>
  apiFetch<ServiceUser[]>(`/admin/users?include_inactive=${includeInactive}`)
/** Занятый логин — 409, короткий пароль — 422. */
export const createUser = (body: UserCreate) =>
  apiFetch<ServiceUser>('/admin/users', { method: 'POST', body })
/** `null` в `roles` снимает доступ к контуру, контуры вне запроса не меняются. */
export const patchUser = (id: string, body: UserPatch) =>
  apiFetch<ServiceUser>(`/admin/users/${id}`, { method: 'PATCH', body })
/** Сброс пароля: снимает блокировку входа, прежние сессии пользователя завершаются. */
export const resetUserPassword = (id: string, password: string) =>
  apiFetch<void>(`/admin/users/${id}/password`, { method: 'POST', body: { password } })
/** Отключение (не удаление): вход и сессии блокируются, включить — PATCH `{is_active: true}`. */
export const deactivateUser = (id: string) =>
  apiFetch<void>(`/admin/users/${id}`, { method: 'DELETE' })
