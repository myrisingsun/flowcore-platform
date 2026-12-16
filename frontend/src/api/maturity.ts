import { apiFetch, downloadFile } from './client'
import { scoped } from './contour'

import type { components } from './schema'

type S = components['schemas']

export type MaturityLevel = S['MaturityLevelOut']
export type Assessment = S['MaturityOut']
export type AssessmentIn = S['MaturityIn']
export type MaturityAxis = S['MaturityAxis']
export type MaturityOverview = S['MaturityProcessesOut']

/** Ключи кэша зрелости: первый элемент — контур; `MK.all` накрывает все запросы раздела. */
export const MK = {
  get all() {
    return scoped('maturity')
  },
  get levels() {
    return scoped('maturity', 'levels')
  },
  processes: (parent: string | null) => scoped('maturity', 'processes', parent ?? ''),
  history: (number: string) => scoped('maturity', 'history', number),
}

const parentQuery = (parent: string | null) =>
  parent ? `?parent=${encodeURIComponent(parent)}` : ''

export const fetchMaturityLevels = () => apiFetch<MaturityLevel[]>('/maturity/levels')
export const fetchMaturityProcesses = (parent: string | null) =>
  apiFetch<MaturityOverview>(`/maturity/processes${parentQuery(parent)}`)
export const fetchMaturityHistory = (number: string) =>
  apiFetch<Assessment[]>(`/processes/${encodeURIComponent(number)}/maturity/history`)
export const saveMaturity = (number: string, body: AssessmentIn) =>
  apiFetch<Assessment>(`/processes/${encodeURIComponent(number)}/maturity`, {
    method: 'PUT',
    body,
  })
export const downloadMaturityXlsx = (parent: string | null) =>
  downloadFile(
    `/maturity/processes/export/xlsx${parentQuery(parent)}`,
    parent ? `Зрелость_процессов_${parent}.xlsx` : 'Зрелость_процессов.xlsx',
  )
