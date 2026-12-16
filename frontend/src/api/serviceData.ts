import { apiFetch } from './client'
import type { components } from './schema'

/**
 * Данные сервиса (спринт 49): счётчики по контурам и полная очистка с демо-набором.
 * Только администратор сервиса; очистка включается флагом сервера (`allowed`).
 */

type S = components['schemas']

export type DataState = S['DataStateOut']
export type DataContour = S['DataContourOut']
export type DataResetIn = S['DataResetIn']

export const DK = {
  state: ['admin', 'data'] as const,
}

export const fetchDataState = () => apiFetch<DataState>('/admin/data')

export const resetData = (body: DataResetIn) =>
  apiFetch<DataState>('/admin/data/reset', { method: 'POST', body })
