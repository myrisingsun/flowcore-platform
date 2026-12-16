import { apiFetch, downloadFile } from './client'
import { scoped } from './contour'
import type { components, paths } from './schema'

type S = components['schemas']

// Срезы и аналитика модуля рисков (S21, FR-S-01…07, FR-E-07, FR-E-09).
export type RiskHeatmap = S['RiskHeatmapOut']
export type RiskHeatCell = S['RiskHeatCellOut']
export type RiskPivot = S['RiskPivotOut']
export type RiskPivotCell = S['RiskPivotCellOut']
export type RiskPivotTotal = S['RiskPivotTotalOut']
export type RiskPivotGrand = S['RiskPivotGrandOut']
export type RiskDashboard = S['RiskDashboardOut']
export type RiskOwnerShare = S['RiskOwnerShareOut']
export type RiskExecutionMonth = S['RiskExecutionMonthOut']
export type RiskSliceItem = S['RiskSliceItemOut']
export type RiskSliceList = S['RiskSliceListOut']
export type RiskSnapshotCompare = S['RiskSnapshotCompareOut']
export type RiskCompareRow = S['RiskCompareRowOut']
export type RiskEntityProfile = S['RiskLegalEntityProfileOut']
export type RiskObjectProfile = S['RiskObjectProfileOut']
export type RiskProfileActions = S['RiskProfileActionsOut']

type PivotQuery = paths['/api/v1/risk/analytics/pivot']['get']['parameters']['query']
export type SliceDim = PivotQuery['rows']
export type SliceMode = NonNullable<
  NonNullable<paths['/api/v1/risk/analytics/heatmap']['get']['parameters']['query']>['mode']
>
export type SliceQuery = NonNullable<
  paths['/api/v1/risk/analytics/heatmap']['get']['parameters']['query']
>
export type SliceFilterParam = Exclude<keyof SliceQuery, 'mode' | 'snapshot_id'>

/** Переход из ячейки: cell — для списка среза, registry — параметры реестра (или null). */
export interface Drill {
  cell: string[]
  registry: Record<string, string[]> | null
}

/** Фильтры среза — фильтры реестра GET /risk/risks без сортировки, страницы и удалённых. */
export const SLICE_FILTER_PARAMS: SliceFilterParam[] = [
  'q',
  'source_id',
  'category_id',
  'status_id',
  'origin_id',
  'legal_entity_id',
  'status_kind',
  'zone',
  'priority',
  'level',
  'probability',
  'consequence',
  'owner',
  'owner_position_key',
  'owner_vacant',
  'owner_subdivision_id',
  'process',
  'flag',
  'has_flags',
  'no_plan',
  'target_priority',
  'target_zone',
]

/** Не больше стольких снимков в срезе (сервер — SNAPSHOTS_MAX). */
export const SNAPSHOTS_MAX = 12

/** Ключи кэша аналитики — под ('risk', 'matrix'): правка риска обновляет срезы. */
export const RAK = {
  heatmap: (search: string) => scoped('risk', 'matrix', 'analytics', 'heatmap', search),
  pivot: (search: string) => scoped('risk', 'matrix', 'analytics', 'pivot', search),
  dashboard: (search: string) => scoped('risk', 'matrix', 'analytics', 'dashboard', search),
  list: (search: string) => scoped('risk', 'matrix', 'analytics', 'list', search),
  compare: (a: number, b: number) => scoped('risk', 'matrix', 'analytics', 'compare', a, b),
  entity: (id: number) => scoped('risk', 'matrix', 'analytics', 'entity', id),
  object: (id: number) => scoped('risk', 'matrix', 'analytics', 'object', id),
}

const A = '/risk/analytics'
const q = (search: string) => (search ? `?${search}` : '')

/** search — строка запроса среза без «?» (режим, снимки, фильтры; см. sliceSearch). */
export const fetchHeatmap = (search: string) => apiFetch<RiskHeatmap>(`${A}/heatmap${q(search)}`)

export const fetchPivot = (search: string) => apiFetch<RiskPivot>(`${A}/pivot${q(search)}`)

export const fetchDashboard = (search: string) =>
  apiFetch<RiskDashboard>(`${A}/dashboard${q(search)}`)

/** Список рисков ячейки: search — параметры среза, cell и limit/offset. */
export const fetchSliceRisks = (search: string) => apiFetch<RiskSliceList>(`${A}/risks${q(search)}`)

export const fetchSnapshotCompare = (a: number, b: number) =>
  apiFetch<RiskSnapshotCompare>(`${A}/snapshots/compare?a=${a}&b=${b}`)

export const fetchEntityProfile = (id: number) =>
  apiFetch<RiskEntityProfile>(`${A}/legal-entities/${id}`)

export const fetchObjectProfile = (id: number) => apiFetch<RiskObjectProfile>(`${A}/objects/${id}`)

export const downloadHeatmapXlsx = (search: string) =>
  downloadFile(`${A}/heatmap.xlsx${q(search)}`, 'тепловая_карта.xlsx')

export const downloadPivotXlsx = (search: string) =>
  downloadFile(`${A}/pivot.xlsx${q(search)}`, 'сводная.xlsx')

export const downloadDashboardXlsx = (search: string) =>
  downloadFile(`${A}/dashboard.xlsx${q(search)}`, 'дашборд.xlsx')

export const downloadSliceRisksXlsx = (search: string) =>
  downloadFile(`${A}/risks.xlsx${q(search)}`, 'риски_среза.xlsx')

/** «Риски по процессам» для витрины бизнес-архитектуры (FR-E-09). */
export const downloadProcessesJson = () =>
  downloadFile(`${A}/processes.json`, 'риски_по_процессам.json')

/** Пакет к комитету (FR-E-07) по заседанию или по снимку. */
export const downloadMeetingPackage = (meetingId: number) =>
  downloadFile(`/risk/committee/meetings/${meetingId}/package.zip`, 'пакет_к_комитету.zip')

export const downloadSnapshotPackage = (snapshotId: number) =>
  downloadFile(`/risk/snapshots/${snapshotId}/package.zip`, 'пакет_к_комитету.zip')
