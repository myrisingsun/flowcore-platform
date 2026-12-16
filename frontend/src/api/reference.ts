import { ApiError, apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import type { components } from './schema'

type S = components['schemas']

export type Report = S['OrgReport']
export type OrgImport = S['OrgImportOut']
export type OrgImportListItem = S['OrgImportOut']
export type FmImport = S['FmImportOut']
export type NormStatus = S['PositionItem']['norm_status']
export type CalcType = S['PositionItem']['calc_type']
export type TreeBusinessUnit = S['BusinessUnitNode']
export type TreeSubdivision = S['SubdivisionNode']
export type TreePosition = S['PositionItem']
export type PositionProcess = S['PositionProcess']
/** Контрольная точка должности (ADR-28): ответственная или как владелец процесса. */
export type PositionControlPoint = S['PositionControlPoint']
export type ProcessRole = PositionProcess['roles'][number]
export type FmInfo = S['FmInfo']
export type Position = S['PositionDetail']
export type PositionPatch = S['PositionPatch']
export type Driver = S['DriverOut']
export type Setting = S['SettingOut']
export type AuditItem = S['AuditItem']
export type AuditPage = S['AuditPage']

/** Ключи кэша: первый элемент — текущий контур (см. api/contour.ts). */
export const QK = {
  get tree() {
    return scoped('structure', 'tree')
  },
  position: (key: string) => scoped('positions', 'one', key),
  get positions() {
    return scoped('positions')
  },
  get drivers() {
    return scoped('drivers')
  },
  get settings() {
    return scoped('settings')
  },
  get orgImports() {
    return scoped('imports', 'org')
  },
  get audit() {
    return scoped('audit')
  },
  processDiagram: (number: string) => scoped('processes', 'diagram', number),
}

export const fetchTree = () => apiFetch<TreeBusinessUnit[]>('/structure/tree')
export const fetchPosition = (key: string) =>
  apiFetch<Position>(`/positions/${encodeURIComponent(key)}`)
export const fetchDrivers = () => apiFetch<Driver[]>('/drivers')
export const fetchOrgImports = () => apiFetch<OrgImportListItem[]>('/imports/org')

/** Отчёт сверки по загрузке; допускаем и «голый» отчёт, и объект с полем report. */
export async function fetchOrgReport(id: number): Promise<Report> {
  const data = await apiFetch<Report | { report: Report }>(`/imports/org/${id}/report`)
  return 'report' in data ? data.report : data
}

export const patchPosition = (key: string, body: PositionPatch) =>
  apiFetch<Position>(`/positions/${encodeURIComponent(key)}`, { method: 'PATCH', body })
export const patchPositionsBulk = (keys: string[], fields: PositionPatch) =>
  apiFetch<unknown>('/positions/bulk', { method: 'PATCH', body: { keys, fields } })
export const patchDriver = (code: string, base_value: number) =>
  apiFetch<Driver>(`/drivers/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    body: { base_value },
  })
export const fetchSettings = () => apiFetch<Setting[]>('/settings')
export const patchSetting = (code: string, value: number) =>
  apiFetch<Setting>(`/settings/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    body: { value },
  })

export interface AuditFilters {
  entity: string
  from: string
  to: string
  limit: number
  offset: number
}

export function fetchAudit(filters: AuditFilters) {
  const params = new URLSearchParams()
  if (filters.entity) params.set('entity', filters.entity)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  params.set('limit', String(filters.limit))
  params.set('offset', String(filters.offset))
  return apiFetch<AuditPage>(`/audit?${params.toString()}`)
}

/** Загрузка файла (multipart, поле file) с прогрессом 0..1. */
export const uploadFile = <T>(
  kind: 'org' | 'fm',
  file: File,
  onProgress: (fraction: number) => void,
): Promise<T> => uploadMultipart<T>(`/imports/${kind}`, file, onProgress)

/**
 * Шаблон оргструктуры: файл загрузки с текущими данными и столбцом «Матричное подчинение».
 * Содержит ФИО и контакты сотрудников — admin и пользователь (ADR-20, ADR-22); имя файла приходит
 * от сервера.
 */
export const downloadOrgTemplate = () =>
  downloadFile('/imports/org/template.xlsx', 'Оргструктура.xlsx')

/** Понятный русский текст ошибки для пользователя. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403)
      return 'Недостаточно прав: изменять данные могут администратор и пользователь.'
    if (error.status === 422)
      return error.message === 'Не удалось выполнить запрос. Попробуйте ещё раз.'
        ? 'Сервер не принял значения. Проверьте поля формы.'
        : error.message
    return error.message
  }
  return 'Не удалось выполнить запрос. Попробуйте ещё раз.'
}

export const NORM_STATUS_LABELS: Record<NormStatus, string> = {
  fixed: 'Фикс',
  input: 'Ввод',
  from_fact: 'Из факта (не подтв.)',
  undefined: 'Не определён → принят факт',
}

export const CALC_TYPE_LABELS: Record<CalcType, string> = {
  fixed: 'Фиксированная',
  driver: 'По драйверу',
}
