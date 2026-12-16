import { apiFetch } from './client'
import { scoped } from './contour'
import type { components } from './schema'
import type { RiskCard, RiskGradeRuleRow } from './riskMatrix'

type S = components['schemas']

// Увязка (S19): должности и назначения, досопоставление, связи риска, справочники, срезы.
export type RiskPositionRef = S['RiskPositionRefOut']
export type RiskRulePosition = S['RiskRulePositionOut']
export type RiskAssignment = S['RiskAssignmentOut']
export type RiskAssignmentIn = S['RiskAssignmentIn']
export type RiskAssignmentPatch = S['RiskAssignmentPatch']
export type RiskLinkingReport = S['RiskLinkingReportOut']
export type RiskUnmatchedGroup = S['RiskUnmatchedGroupOut']
export type RiskUnmatchedEntity = S['RiskUnmatchedEntityOut']
export type RiskProcessGap = S['RiskProcessGapOut']
export type RiskMatchPosition = S['RiskMatchPositionIn']
export type RiskMatchEntity = S['RiskMatchEntityIn']
export type RiskRelinkResult = S['RiskRelinkResultOut']
export type RiskAlias = S['RiskAliasOut']
export type RiskProcessProfile = S['RiskProcessProfileOut']
export type RiskProcessPanel = S['RiskProcessPanelOut']
export type RiskBrief = S['RiskBriefOut']
export type RiskZoneCounts = S['RiskZoneCountsOut']
export type RiskSlices = S['RiskSlicesOut']
export type RiskSliceRole = RiskSlices['role']
export type RiskSliceTree = RiskSlices['tree']
export type RiskSliceTop = S['RiskSliceTopOut']
export type RiskSliceGroup = S['RiskSliceGroupOut']
export type RiskSlicePosition = S['RiskSlicePositionOut']
export type RiskPositionRisk = S['RiskPositionRiskOut']
export type RiskPositionRole = RiskPositionRisk['roles'][number]
export type RiskVnd = S['RiskVndOut']
export type RiskVndIn = S['RiskVndIn']
export type RiskVndPatch = S['RiskVndPatch']
export type RiskVndStatus = RiskVnd['status']
export type RiskLegalEntityFull = S['RiskLegalEntityFullOut']
export type RiskLegalEntityIn = S['RiskLegalEntityIn']
export type RiskLegalEntityPatch = S['RiskLegalEntityPatch']
export type RiskObject = S['RiskObjectOut']
export type RiskObjectIn = S['RiskObjectIn']
export type RiskObjectPatch = S['RiskObjectPatch']
export type RiskFundType = NonNullable<RiskObject['fund_type']>

/**
 * Ключи кэша увязки — под ('risk', 'matrix'): правка риска (RMK.all) обновляет отчёт
 * досопоставления, профили процессов и срезы. Юрлица — RMK.legalEntities (общий с матрицей).
 */
export const RLK = {
  positions: (q: string) => scoped('risk', 'matrix', 'positions', q),
  assignments: (query: string) => scoped('risk', 'matrix', 'assignments', query),
  get report() {
    return scoped('risk', 'matrix', 'linking', 'report')
  },
  get aliases() {
    return scoped('risk', 'matrix', 'linking', 'aliases')
  },
  processes: (withEmpty: boolean) => scoped('risk', 'matrix', 'processes', withEmpty),
  process: (number: string, descendants: boolean) =>
    scoped('risk', 'matrix', 'process', number, descendants),
  positionRisks: (key: string) => scoped('risk', 'matrix', 'position-risks', key),
  slices: (role: RiskSliceRole, tree: RiskSliceTree) =>
    scoped('risk', 'matrix', 'slices', role, tree),
  get vnd() {
    return scoped('risk', 'matrix', 'vnd')
  },
  get objects() {
    return scoped('risk', 'matrix', 'objects')
  },
}

const enc = encodeURIComponent
const query = (entries: Array<[string, string]>) => {
  const text = new URLSearchParams(entries).toString()
  return text ? `?${text}` : ''
}

/** Поиск должностей контура: текст поиска — только в запросе к API, не в адресе страницы. */
export const fetchPositions = (q: string, limit = 20) =>
  apiFetch<RiskPositionRef[]>(
    `/risk/positions${query([...(q ? [['q', q] as [string, string]] : []), ['limit', String(limit)]])}`,
  )

/** Риски должности (владелец, контроль, мероприятие): контур запроса, любая роль, без ФИО. */
export const fetchPositionRisks = (key: string) =>
  apiFetch<RiskPositionRisk[]>(`/risk/positions/${enc(key)}/risks`)

export interface AssignmentFilter {
  position_key?: string
  active?: boolean
  source?: RiskAssignment['source']
}

export const assignmentQuery = (filter: AssignmentFilter) =>
  query([
    ...(filter.position_key ? [['position_key', filter.position_key] as [string, string]] : []),
    ...(filter.active !== undefined ? [['active', String(filter.active)] as [string, string]] : []),
    ...(filter.source ? [['source', filter.source] as [string, string]] : []),
  ])

export const fetchAssignments = (search: string) =>
  apiFetch<RiskAssignment[]>(`/risk/assignments${search}`)

export const createAssignment = (body: RiskAssignmentIn) =>
  apiFetch<RiskAssignment>('/risk/assignments', { method: 'POST', body })

/** Назначение из оргструктуры — только закрыть датой; удаление такого — 409. */
export const patchAssignment = (id: number, body: RiskAssignmentPatch) =>
  apiFetch<RiskAssignment>(`/risk/assignments/${id}`, { method: 'PATCH', body })

export const deleteAssignment = (id: number) =>
  apiFetch<void>(`/risk/assignments/${id}`, { method: 'DELETE' })

const L = '/risk/linking'

export const fetchLinkingReport = () => apiFetch<RiskLinkingReport>(`${L}/report`)

export const matchPosition = (body: RiskMatchPosition) =>
  apiFetch<RiskRelinkResult>(`${L}/match`, { method: 'POST', body })

export const matchLegalEntity = (body: RiskMatchEntity) =>
  apiFetch<RiskRelinkResult>(`${L}/match-legal-entity`, { method: 'POST', body })

export const relinkAll = () => apiFetch<RiskRelinkResult>(`${L}/relink`, { method: 'POST' })

export const fetchAliases = () => apiFetch<RiskAlias[]>(`${L}/aliases`)

export const deleteAlias = (id: number) =>
  apiFetch<void>(`${L}/aliases/${id}`, { method: 'DELETE' })

const R = (code: string) => `/risk/risks/${enc(code)}`

export const putRiskProcesses = (code: string, numbers: string[]) =>
  apiFetch<RiskCard>(`${R(code)}/processes`, {
    method: 'PUT',
    body: { numbers } satisfies S['RiskProcessesIn'],
  })

export const putRiskVnd = (code: string, vndIds: number[]) =>
  apiFetch<RiskCard>(`${R(code)}/vnd`, {
    method: 'PUT',
    body: { vnd_ids: vndIds } satisfies S['RiskVndLinksIn'],
  })

/** Применимость к юрлицам: пустой список — риск применим ко всем. */
export const putRiskLegalEntities = (code: string, ids: number[]) =>
  apiFetch<RiskCard>(`${R(code)}/legal-entities`, {
    method: 'PUT',
    body: { legal_entity_ids: ids } satisfies S['RiskLegalEntityLinksIn'],
  })

export const putRulePositions = (ruleNo: number, keys: string[]) =>
  apiFetch<RiskGradeRuleRow>(`/risk/grade-rules/${ruleNo}/positions`, {
    method: 'PUT',
    body: { position_keys: keys } satisfies S['RiskRulePositionsIn'],
  })

export const fetchProcessProfiles = (withEmpty: boolean) =>
  apiFetch<RiskProcessProfile[]>(`/risk/processes${withEmpty ? '?with_empty=true' : ''}`)

export const fetchProcessPanel = (number: string, descendants: boolean) =>
  apiFetch<RiskProcessPanel>(
    `/risk/processes/${enc(number)}/risks${descendants ? '?descendants=true' : ''}`,
  )

export const fetchSlices = (role: RiskSliceRole, tree: RiskSliceTree) =>
  apiFetch<RiskSlices>(
    `/risk/slices/subdivisions${query([
      ['role', role],
      ['tree', tree],
    ])}`,
  )

export const fetchVnd = () => apiFetch<RiskVnd[]>('/risk/vnd')

export const createVnd = (body: RiskVndIn) =>
  apiFetch<RiskVnd>('/risk/vnd', { method: 'POST', body })

export const patchVnd = (id: number, body: RiskVndPatch) =>
  apiFetch<RiskVnd>(`/risk/vnd/${id}`, { method: 'PATCH', body })

/** Используемый ВНД не удаляется — 409. */
export const deleteVnd = (id: number) => apiFetch<void>(`/risk/vnd/${id}`, { method: 'DELETE' })

export const createLegalEntity = (body: RiskLegalEntityIn) =>
  apiFetch<RiskLegalEntityFull>('/risk/legal-entities', { method: 'POST', body })

export const patchLegalEntity = (id: number, body: RiskLegalEntityPatch) =>
  apiFetch<RiskLegalEntityFull>(`/risk/legal-entities/${id}`, { method: 'PATCH', body })

export const deleteLegalEntity = (id: number) =>
  apiFetch<void>(`/risk/legal-entities/${id}`, { method: 'DELETE' })

export const fetchObjects = () => apiFetch<RiskObject[]>('/risk/objects')

export const createObject = (body: RiskObjectIn) =>
  apiFetch<RiskObject>('/risk/objects', { method: 'POST', body })

export const patchObject = (id: number, body: RiskObjectPatch) =>
  apiFetch<RiskObject>(`/risk/objects/${id}`, { method: 'PATCH', body })

export const deleteObject = (id: number) =>
  apiFetch<void>(`/risk/objects/${id}`, { method: 'DELETE' })
