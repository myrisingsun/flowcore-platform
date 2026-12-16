import { API_BASE, apiFetch, uploadMultipart } from './client'
import type { ContourCode } from './contour'
import type { components } from './schema'

/**
 * Настройки сервиса (спринт 47): название, подпись, изображения страницы входа, названия и
 * логотипы организаций. Чтение для входа — анонимно (`/public`), правка — администратор сервиса.
 */

type S = components['schemas']

export type PublicSettings = S['PublicSettingsOut']
export type AdminSettings = S['AdminSettingsOut']
export type ServiceTextsBody = S['ServiceTextsIn']
export type ContourSettingsBody = S['ContourSettingsIn']
export type LogoModeBody = S['LogoModeIn']

export const IMAGE_SLOTS = [
  'login_logo',
  'login_photo_1',
  'login_photo_2',
  'login_photo_3',
] as const
export type ImageSlot = (typeof IMAGE_SLOTS)[number]

export const SK = {
  public: ['public', 'settings'] as const,
  admin: ['admin', 'settings'] as const,
}

export const fetchPublicSettings = () => apiFetch<PublicSettings>('/public/settings')

export const fetchAdminSettings = () => apiFetch<AdminSettings>('/admin/settings')

export const saveServiceTexts = (body: ServiceTextsBody) =>
  apiFetch<AdminSettings>('/admin/settings', { method: 'PUT', body })

export const saveContourSettings = (code: ContourCode, body: ContourSettingsBody) =>
  apiFetch<AdminSettings>(`/admin/settings/contours/${code}`, { method: 'PUT', body })

export const uploadServiceImage = (
  slot: ImageSlot,
  file: File,
  onProgress: (fraction: number) => void,
) => uploadMultipart<AdminSettings>(`/admin/settings/images/${slot}`, file, onProgress)

export const deleteServiceImage = (slot: ImageSlot) =>
  apiFetch<AdminSettings>(`/admin/settings/images/${slot}`, { method: 'DELETE' })

export const uploadContourLogo = (
  code: ContourCode,
  file: File,
  onProgress: (fraction: number) => void,
) => uploadMultipart<AdminSettings>(`/admin/settings/contours/${code}/logo`, file, onProgress)

export const saveContourLogoMode = (code: ContourCode, mode: LogoModeBody['mode']) =>
  apiFetch<AdminSettings>(`/admin/settings/contours/${code}/logo-mode`, {
    method: 'PUT',
    body: { mode },
  })

/** Изображение страницы входа: версия в адресе сбрасывает кэш после замены. */
export const publicImageUrl = (slot: ImageSlot, version: number) =>
  `${API_BASE}/public/images/${slot}?v=${version}`
