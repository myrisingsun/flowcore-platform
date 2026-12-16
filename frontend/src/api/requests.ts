import { ApiError, apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import { errorText } from './reference'
import type { components } from './schema'

type S = components['schemas']

/*
 * Типы запросов и расчёта. Backend спринта 2 ещё не опубликовал OpenAPI, поэтому типы описаны
 * по контракту; после появления схемы заменить на псевдонимы components['schemas'][…].
 */

export interface ParamDef {
  code: string
  name: string
  unit: string
  group: string
}

export interface PhaseDef {
  code: string
  name: string
}

/** Содержимое docs/seed/params.json (GET /params/schema). */
export interface ParamsSchema {
  object_params: ParamDef[]
  phases: PhaseDef[]
  portfolio_params?: Array<{ code: string; name: string; unit: string }>
  validation: string[]
  enums: Record<string, string[]>
}

export interface Milestone {
  name: string
  start: string
  end: string
  phase: string
}

export type ParamValue = number | string

export interface RequestBody {
  request_date: string
  initiator: string
  basis: string
  object_name: string
  object_type: string
  params: Record<string, ParamValue>
  milestones: Record<string, Milestone>
  special_conditions: string
}

export type RequestWarning = S['WarningOut']

export interface RequestOut extends RequestBody {
  id: number
  number: string
  copied_from_id: number | null
  warnings: RequestWarning[]
}

/*
 * Спринт 6: черновик из загруженного DOCX/PDF (POST /requests/parse). Тип из схемы; params и
 * milestones в OpenAPI описаны как произвольные объекты — уточняем их локально.
 */
export interface DraftMilestone {
  name?: string | null
  start?: string | null
  end?: string | null
  phase?: string | null
  date?: string | null
  note?: string | null
}

export type RequestDraft = Omit<S['RequestDraftOut'], 'params' | 'milestones'> & {
  params: Record<string, ParamValue | boolean | null>
  milestones: Record<string, DraftMilestone> | DraftMilestone[] | null
}

/* Спринт 3: реестр, статистика и сравнение — типы берутся из сгенерированной схемы. */
export type RequestListItem = S['RequestListItem']
export type RequestsPageOut = S['RequestPage']
export type RequestsStats = S['RequestStats']

export interface RequestFilters {
  date_from?: string
  date_to?: string
  object?: string
  initiator?: string
  q?: string
}

/** Ссылка на версию в ответе сравнения (номер запроса, версия, объект). */
export type CompareSide = S['CompareVersionRef']
/** Значения одной стороны сравнения по строке группы. */
export type CompareValues = S['CompareSide']
export type CompareDiff = S['CompareDiff']
export type CompareRow = S['CompareRow']
export type CompareOut = S['CompareOut']
export type Presence = CompareRow['presence']

export type Totals = S['TotalsOut']
export type BusinessUnitTotals = S['BusinessUnitTotals']
export type CalcVersion = S['VersionOut']

export type NormStatusCode = 'fixed' | 'input' | 'from_fact' | 'undefined'
export type PositionRow = Omit<S['PositionResultOut'], 'norm_status'> & {
  norm_status: NormStatusCode
}
/** Срезы «подразделение» и «бизнес-юнит»: business_unit (+ subdivision) и итоги. */
export type AggregateRow = S['GroupResultOut']

export type GroupBy = 'position' | 'subdivision' | 'bu'

/** Ключи кэша: первый элемент — текущий контур (см. api/contour.ts). */
export const RQK = {
  get all() {
    return scoped('requests')
  },
  get schema() {
    return scoped('params', 'schema')
  },
  list: (filters: RequestFilters, limit: number, offset: number) =>
    scoped('requests', 'list', filters, limit, offset),
  stats: (year: number) => scoped('requests', 'stats', year),
  compare: (left: number, right: number, groupBy: GroupBy) =>
    scoped('compare', left, right, groupBy),
  one: (id: number) => scoped('requests', 'one', id),
  versions: (id: number) => scoped('requests', 'versions', id),
  version: (id: number) => scoped('versions', 'one', id),
  results: (versionId: number, groupBy: GroupBy) =>
    scoped('versions', 'results', versionId, groupBy),
}

export const fetchParamsSchema = () => apiFetch<ParamsSchema>('/params/schema')

/** Строка запроса реестра: пустые фильтры не передаются. */
export function filtersQuery(filters: RequestFilters): URLSearchParams {
  const query = new URLSearchParams()
  for (const key of ['date_from', 'date_to', 'object', 'initiator', 'q'] as const) {
    const value = filters[key]?.trim()
    if (value) query.set(key, value)
  }
  return query
}

export function fetchRequests(filters: RequestFilters = {}, limit = 50, offset = 0) {
  const query = filtersQuery(filters)
  query.set('limit', String(limit))
  query.set('offset', String(offset))
  return apiFetch<RequestsPageOut>(`/requests?${query}`)
}
export const fetchRequestsStats = (year: number) =>
  apiFetch<RequestsStats>(`/requests/stats?year=${year}`)
export const fetchCompare = (left: number, right: number, groupBy: GroupBy) =>
  apiFetch<CompareOut>(`/compare?left=${left}&right=${right}&group_by=${groupBy}`)

/** Выгрузки .xlsx — fetch + blob, чтобы передать заголовок X-Contour. */
export const downloadVersionXlsx = (versionId: number) =>
  downloadFile(`/versions/${versionId}/export/xlsx`, `version-${versionId}.xlsx`)
export const downloadRequestsXlsx = (filters: RequestFilters) => {
  const query = filtersQuery(filters).toString()
  return downloadFile(`/requests/export/xlsx${query ? `?${query}` : ''}`, 'requests.xlsx')
}
export const downloadCompareXlsx = (left: number, right: number, groupBy: GroupBy) =>
  downloadFile(
    `/compare/export/xlsx?left=${left}&right=${right}&group_by=${groupBy}`,
    'compare.xlsx',
  )
export const fetchRequest = (id: number) => apiFetch<RequestOut>(`/requests/${id}`)
export const createRequest = (body: RequestBody) =>
  apiFetch<RequestOut>('/requests', { method: 'POST', body })
export const updateRequest = (id: number, body: RequestBody) =>
  apiFetch<RequestOut>(`/requests/${id}`, { method: 'PUT', body })
export const parseRequestFile = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<RequestDraft>('/requests/parse', file, onProgress)
export const copyRequest = (id: number) =>
  apiFetch<RequestOut>(`/requests/${id}/copy`, { method: 'POST' })
export const calculateRequest = (id: number) =>
  apiFetch<CalcVersion>(`/requests/${id}/calculate`, { method: 'POST' })
export const fetchVersions = (id: number) => apiFetch<CalcVersion[]>(`/requests/${id}/versions`)
export const fetchVersion = (id: number) => apiFetch<CalcVersion>(`/versions/${id}`)
export const fetchResults = <T extends PositionRow | AggregateRow>(
  versionId: number,
  groupBy: GroupBy,
) => apiFetch<T[]>(`/versions/${versionId}/results?group_by=${groupBy}`)

/** Русский текст ошибки для операций с запросами. */
export function requestErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 403)
    return 'Недостаточно прав: создавать, изменять и рассчитывать запросы могут администратор и пользователь.'
  if (error instanceof ApiError && error.status === 409 && !error.message)
    return 'Нет загруженной оргструктуры: сначала загрузите факт в разделе «Загрузки».'
  return errorText(error)
}
