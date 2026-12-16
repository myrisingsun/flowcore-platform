import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'

import type { components } from './schema'

type S = components['schemas']

export type ItSystemRef = S['ItSystemRef']
export type ItSystemFunction = S['ItSystemFunctionOut']
export type ItSystem = S['ItSystemOut']
export type ItSystemProcess = S['ItSystemProcessOut']
export type ItSystemIn = S['ItSystemIn']
export type ItSystemPatch = S['ItSystemPatch']
export type ItFunctionIn = S['ItSystemFunctionIn']
export type ItImportResult = S['ItSystemImportOut']
export type ItLevel = S['ItLevelOut']
export type ItZone = S['ItZoneOut']
export type ItZoneCode = ItLevel['zone']
export type ItMethodology = S['ItMethodologyOut']
export type ItAssessment = S['ProcessItOut']
/** Запись истории: набор систем хранится только текущий, в истории его нет. */
export type ItHistoryItem = S['ProcessItHistoryOut']
export type ItAssessmentIn = S['ProcessItIn']
export type ItAxis = S['ItMaturityAxis']
export type ItOverview = S['ItMaturityOut']

/** ИТ-поля процесса (дерево и карточка). */
export type ProcessIt = Partial<Pick<S['ProcessNode'], 'it_automation' | 'it_comment' | 'it_systems'>>

/** Ключи кэша: первый элемент — контур; `IK.all` накрывает справочник и оценки. */
export const IK = {
  get all() {
    return scoped('it')
  },
  get systems() {
    return scoped('it', 'systems')
  },
  system: (id: number) => scoped('it', 'systems', id),
  get levels() {
    return scoped('it', 'levels')
  },
  overview: (parent: string | null) => scoped('it', 'overview', parent ?? ''),
  history: (number: string) => scoped('it', 'history', number),
}

const parentQuery = (parent: string | null) =>
  parent ? `?parent=${encodeURIComponent(parent)}` : ''
const processPath = (number: string) => `/processes/${encodeURIComponent(number)}/it`

export const fetchItSystems = () => apiFetch<ItSystem[]>('/it-systems')
export const fetchItSystem = (id: number) => apiFetch<ItSystem>(`/it-systems/${id}`)
export const createItSystem = (body: ItSystemIn) =>
  apiFetch<ItSystem>('/it-systems', { method: 'POST', body })
export const patchItSystem = (id: number, body: ItSystemPatch) =>
  apiFetch<ItSystem>(`/it-systems/${id}`, { method: 'PATCH', body })
export const putItFunctions = (id: number, body: ItFunctionIn[]) =>
  apiFetch<ItSystem>(`/it-systems/${id}/functions`, { method: 'PUT', body })

export const uploadItSystems = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<ItImportResult>('/imports/it-systems', file, onProgress)
export const downloadItTemplate = () =>
  downloadFile('/imports/it-systems/template', 'Шаблон_ИТ-системы.xlsx')

/** Методология ИТ-зрелости: вводная, уровни 1–5 с критериями и зоны. */
export const fetchItMethodology = () => apiFetch<ItMethodology>('/maturity/it/levels')
export const fetchItOverview = (parent: string | null) =>
  apiFetch<ItOverview>(`/maturity/it${parentQuery(parent)}`)
export const fetchItHistory = (number: string) =>
  apiFetch<ItHistoryItem[]>(`${processPath(number)}/history`)
export const saveIt = (number: string, body: ItAssessmentIn) =>
  apiFetch<ItAssessment>(processPath(number), { method: 'PUT', body })
export const downloadItXlsx = (parent: string | null) =>
  downloadFile(
    `/maturity/it/export/xlsx${parentQuery(parent)}`,
    parent ? `ИТ-зрелость_${parent}.xlsx` : 'ИТ-зрелость.xlsx',
  )

/** Оценка автоматизации процесса 1–5 или null — не оценено. */
export const itLevelOf = (p: ProcessIt): number | null => p.it_automation ?? null
export const itSystemsOf = (p: ProcessIt): ItSystemRef[] => p.it_systems ?? []
