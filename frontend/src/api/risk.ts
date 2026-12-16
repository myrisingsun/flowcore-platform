import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import type { components, paths } from './schema'

type S = components['schemas']

export type RiskZone = 'green' | 'yellow' | 'orange' | 'red'
export type RiskSheetReport = S['RiskSheetReport']
export type RiskUnmatchedItem = S['RiskUnmatchedItem']
export type RiskGroupSummary = S['RiskGroupSummary']
export type RiskImportReport = S['RiskImportReport']
export type RiskImport = S['RiskImportOut']

// Методология (FR-M-01…12)
export type RiskVersionBrief = S['RiskMethodologyVersionBrief']
export type RiskVersionStatus = RiskVersionBrief['status']
export type RiskVersion = S['RiskMethodologyVersionOut']
export type RiskMapWarning = S['RiskMapWarningOut']
export type RiskZoneMapCell = S['RiskZoneMapCellOut']
export type RiskImpact = S['RiskMethodologyImpactOut']
export type RiskImpactRow = S['RiskImpactRowOut']
export type RiskPublish = S['RiskPublishIn']
export type RiskDiff = S['RiskMethodologyDiffOut']
export type RiskDiffItem = S['RiskDiffItemOut']
// Разделы версии: Out — в ответе, In — тела PUT черновика (с лимитами длины и диапазонов).
export type RiskConsequenceType = S['RiskConsequenceTypeOut']
export type RiskConsequenceTypeIn = S['RiskConsequenceTypeIn']
export type RiskConsequenceLevel = S['RiskConsequenceLevelOut']
export type RiskConsequenceLevelIn = S['RiskConsequenceLevelIn']
export type RiskCriterion = S['RiskCriterionOut']
export type RiskCriterionIn = S['RiskCriterionIn']
export type RiskFinThreshold = S['RiskFinThresholdOut']
export type RiskFinThresholdIn = S['RiskFinThresholdIn']
export type RiskProbability = S['RiskProbabilityOut']
export type RiskProbabilityIn = S['RiskProbabilityIn']
export type RiskZoneItem = S['RiskZoneOut']
export type RiskZoneIn = S['RiskZoneIn']
export type RiskGrade = S['RiskGradeOut']
export type RiskGradeIn = S['RiskGradeIn']
export type RiskGradeRule = S['RiskGradeRuleOut']
export type RiskGradeRuleIn = S['RiskGradeRuleIn']
export type RiskRatingIn = S['RiskRatingIn']
export type RiskDictionaryKind =
  paths['/api/v1/risk/dictionaries/{kind}']['get']['parameters']['path']['kind']
export type RiskDictionaryItem = S['RiskDictionaryItemOut']
export type RiskDictionaryItemIn = S['RiskDictionaryItemIn']
export type RiskDictionaryItemPatch = S['RiskDictionaryItemPatch']

export const RK = {
  get imports() {
    return scoped('risk', 'imports')
  },
  /** Всё по методологии: версии, детали, анализ влияния, дифф. */
  get methodology() {
    return scoped('risk', 'methodology')
  },
  get versions() {
    return scoped('risk', 'methodology', 'versions')
  },
  version: (id: number) => scoped('risk', 'methodology', 'version', id),
  impact: (id: number) => scoped('risk', 'methodology', 'impact', id),
  diff: (a: number, b: number) => scoped('risk', 'methodology', 'diff', a, b),
  dictionary: (kind: RiskDictionaryKind, archived: boolean) =>
    scoped('risk', 'dictionaries', kind, archived),
  get dictionaries() {
    return scoped('risk', 'dictionaries')
  },
}

export const fetchRiskImports = () => apiFetch<RiskImport[]>('/risk/imports')

export const uploadRiskMatrix = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<RiskImport>('/risk/imports/v3', file, onProgress)

const M = '/risk/methodology'

export const fetchRiskVersions = () => apiFetch<RiskVersionBrief[]>(`${M}/versions`)

export const fetchRiskVersion = (id: number) => apiFetch<RiskVersion>(`${M}/versions/${id}`)

export const downloadRiskVersion = (version: RiskVersionBrief) =>
  downloadFile(`${M}/versions/${version.id}/export.xlsx`, `методология_${version.number}.xlsx`)

export const createRiskDraft = () => apiFetch<RiskVersion>(`${M}/drafts`, { method: 'POST' })

export const deleteRiskDraft = (id: number) =>
  apiFetch<void>(`${M}/drafts/${id}`, { method: 'DELETE' })

/** Разделы черновика, которые сохраняются целиком (PUT списком или объектом). */
export interface RiskDraftSections {
  'consequence-types': RiskConsequenceTypeIn[]
  'consequence-levels': RiskConsequenceLevelIn[]
  criteria: RiskCriterionIn[]
  'fin-thresholds': RiskFinThresholdIn[]
  probability: RiskProbabilityIn[]
  zones: RiskZoneIn[]
  grades: RiskGradeIn[]
  rules: RiskGradeRuleIn[]
  rating: RiskRatingIn
}

export const putRiskDraftSection = <K extends keyof RiskDraftSections>(
  id: number,
  section: K,
  body: RiskDraftSections[K],
) => apiFetch<RiskVersion>(`${M}/drafts/${id}/${section}`, { method: 'PUT', body })

export const putRiskZoneCell = (id: number, code: string, zoneCode: string) =>
  apiFetch<RiskVersion>(`${M}/drafts/${id}/zone-map/${encodeURIComponent(code)}`, {
    method: 'PUT',
    body: { zone_code: zoneCode } satisfies S['RiskZoneMapCellIn'],
  })

export const fetchRiskImpact = (id: number) => apiFetch<RiskImpact>(`${M}/drafts/${id}/impact`)

export const publishRiskDraft = (id: number, body: RiskPublish) =>
  apiFetch<RiskVersion>(`${M}/drafts/${id}/publish`, { method: 'POST', body })

export const fetchRiskDiff = (a: number, b: number) => apiFetch<RiskDiff>(`${M}/diff?a=${a}&b=${b}`)

const D = '/risk/dictionaries'

export const fetchRiskDictionary = (kind: RiskDictionaryKind, includeArchived: boolean) =>
  apiFetch<RiskDictionaryItem[]>(`${D}/${kind}${includeArchived ? '?include_archived=true' : ''}`)

export const createRiskDictionaryItem = (kind: RiskDictionaryKind, body: RiskDictionaryItemIn) =>
  apiFetch<RiskDictionaryItem>(`${D}/${kind}`, { method: 'POST', body })

export const updateRiskDictionaryItem = (
  kind: RiskDictionaryKind,
  id: number,
  body: RiskDictionaryItemPatch,
) => apiFetch<RiskDictionaryItem>(`${D}/${kind}/${id}`, { method: 'PUT', body })

/** Удаление = архивирование; используемое значение — 409 с ApiError.usedBy. */
export const archiveRiskDictionaryItem = (kind: RiskDictionaryKind, id: number) =>
  apiFetch<RiskDictionaryItem>(`${D}/${kind}/${id}`, { method: 'DELETE' })
