import { API_BASE, apiFetch } from './client'
import type { ContourCode } from './contour'
import type { components } from './schema'

/**
 * Логотип контура (спринт 31, ADR-21): стандартный, скрыт или своё изображение (PNG, сервер
 * перекодирует). Чтение — здесь, правка — в «Настройках сервиса» (`api/settings.ts`, спринт 47).
 */

type S = components['schemas']

export type Branding = S['BrandingOut']
export type BrandingMode = Branding['mode']

export const BK = {
  /** Настройка контура; первый элемент — контур, как у остальных ключей (ADR-08). */
  contour: (contour: ContourCode) => [contour, 'branding'] as const,
}

export const fetchBranding = () => apiFetch<Branding>('/branding')

/** Своё изображение контура: `<img>` не передаёт X-Contour, поэтому контур — в пути. */
export const brandingLogoUrl = (contour: ContourCode, version: number) =>
  `${API_BASE}/branding/${contour}/logo.png?v=${version}`
