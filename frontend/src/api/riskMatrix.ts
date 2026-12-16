import { apiFetch } from './client'
import { scoped } from './contour'
import type { components, paths } from './schema'

type S = components['schemas']

// Матрица рисков (FR-R-01…13): реестр, карточка, оценки, снимки, комитет, реестры.
export type RiskRow = S['RiskRowOut']
export type RiskList = S['RiskListOut']
export type RiskCard = S['RiskCardOut']
export type RiskCreate = S['RiskCreateIn']
export type RiskPatch = S['RiskPatchIn']
export type RiskBulk = S['RiskBulkIn']
export type RiskBulkResult = S['RiskBulkOut']
export type RiskAssessmentIn = S['RiskAssessmentIn']
export type RiskAssessment = S['RiskAssessmentOut']
export type RiskCurrent = S['RiskCurrentOut']
export type RiskHints = S['RiskAssessmentHintsOut']
export type RiskJournalEntry = S['RiskJournalEntryOut']
export type RiskFlag = S['RiskFlagOut']
export type RiskFlagKind = RiskFlag['kind']
export type RiskStatusKind = NonNullable<RiskRow['status_kind']>
export type RiskSnapshotBrief = S['RiskSnapshotBriefOut']
export type RiskSnapshot = S['RiskSnapshotOut']
export type RiskMeeting = S['RiskMeetingOut']
export type RiskMeetingDetail = S['RiskMeetingDetailOut']
export type RiskMeetingIn = S['RiskMeetingIn']
export type RiskMeetingPatch = S['RiskMeetingPatch']
export type RiskRecord = S['RiskRecordOut']
export type RiskRecordIn = S['RiskRecordIn']
export type RiskRecordPatch = S['RiskRecordPatch']
export type RiskQuestion = S['RiskQuestionOut']
export type RiskQuestionStatus = RiskQuestion['status']
export type RiskQuestionPatch = S['RiskQuestionPatch']
export type RiskChecklistItem = S['RiskChecklistItemOut']
export type RiskChecklistItemPatch = S['RiskChecklistItemPatch']
export type RiskGradeRuleRow = S['RiskGradeRuleRowOut']
export type RiskLegalEntity = S['RiskLegalEntityOut']

/** Параметры GET /risk/risks — они же параметры адреса реестра (представление в URL). */
export type RiskListQuery = NonNullable<paths['/api/v1/risk/risks']['get']['parameters']['query']>
export type RiskListParam = keyof RiskListQuery

export const RISK_LIST_PARAMS: RiskListParam[] = [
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
  'deleted',
  'sort',
  'limit',
  'offset',
]

export type ChecklistQuery = NonNullable<
  paths['/api/v1/risk/checklist']['get']['parameters']['query']
>
export type GradeRulesQuery = NonNullable<
  paths['/api/v1/risk/grade-rules']['get']['parameters']['query']
>

/** Ключи кэша матрицы: всё под ('risk', 'matrix'), чтобы правка риска обновляла связанные экраны. */
export const RMK = {
  get all() {
    return scoped('risk', 'matrix')
  },
  list: (query: string) => scoped('risk', 'matrix', 'list', query),
  card: (code: string) => scoped('risk', 'matrix', 'card', code),
  journal: (code: string) => scoped('risk', 'matrix', 'journal', code),
  hints: (level: number | null, probability: string | null) =>
    scoped('risk', 'hints', level, probability),
  flags: (kind: string) => scoped('risk', 'matrix', 'flags', kind),
  get snapshots() {
    return scoped('risk', 'matrix', 'snapshots')
  },
  snapshot: (id: number) => scoped('risk', 'matrix', 'snapshot', id),
  get meetings() {
    return scoped('risk', 'matrix', 'meetings')
  },
  meeting: (id: number) => scoped('risk', 'matrix', 'meeting', id),
  get records() {
    return scoped('risk', 'matrix', 'records')
  },
  get legalEntities() {
    return scoped('risk', 'legal-entities')
  },
  questions: (status: string) => scoped('risk', 'matrix', 'questions', status),
  checklist: (query: string) => scoped('risk', 'matrix', 'checklist', query),
  rules: (query: string) => scoped('risk', 'matrix', 'rules', query),
}

const enc = encodeURIComponent

/** Строка запроса из пар «ключ → значения» (повторяющийся параметр = «или»). */
function toQuery(entries: Array<[string, string]>): string {
  const params = new URLSearchParams(entries)
  const text = params.toString()
  return text ? `?${text}` : ''
}

/** Реестр: search — строка запроса без «?», уже отфильтрованная по RISK_LIST_PARAMS. */
export const fetchRisks = (search: string) =>
  apiFetch<RiskList>(`/risk/risks${search ? `?${search}` : ''}`)

export const createRisk = (body: RiskCreate) =>
  apiFetch<RiskCard>('/risk/risks', { method: 'POST', body })

/** Массовая операция: 422 — ApiError.itemErrors с кодами рисков, ничего не меняется. */
export const bulkRisks = (body: RiskBulk) =>
  apiFetch<RiskBulkResult>('/risk/risks/bulk', { method: 'POST', body })

export const fetchRisk = (code: string) => apiFetch<RiskCard>(`/risk/risks/${enc(code)}`)

export const patchRisk = (code: string, body: RiskPatch) =>
  apiFetch<RiskCard>(`/risk/risks/${enc(code)}`, { method: 'PATCH', body })

export const deleteRisk = (code: string, reason: string) =>
  apiFetch<void>(`/risk/risks/${enc(code)}`, {
    method: 'DELETE',
    body: { reason } satisfies S['RiskDeleteIn'],
  })

export const addAssessment = (code: string, body: RiskAssessmentIn) =>
  apiFetch<RiskAssessment>(`/risk/risks/${enc(code)}/assessments`, { method: 'POST', body })

export const fetchRiskJournal = (code: string) =>
  apiFetch<RiskJournalEntry[]>(`/risk/risks/${enc(code)}/journal`)

/** Подсказки оценки; preview (код, балл, зона) — при заданных уровне и вероятности. */
export const fetchHints = (level: number | null, probability: string | null) =>
  apiFetch<RiskHints>(
    `/risk/assessment-hints${toQuery([
      ...(level !== null ? [['level', String(level)] as [string, string]] : []),
      ...(probability ? [['probability', probability] as [string, string]] : []),
    ])}`,
  )

export const fetchFlags = (kind: RiskFlagKind | '') =>
  apiFetch<RiskFlag[]>(`/risk/flags${kind ? toQuery([['kind', kind]]) : ''}`)

export const fetchLegalEntities = () => apiFetch<RiskLegalEntity[]>('/risk/legal-entities')

export const fetchSnapshots = () => apiFetch<RiskSnapshotBrief[]>('/risk/snapshots')

/** Ручной снимок: только вид manual; снимок вида committee создаётся вместе с заседанием. */
export const createSnapshot = (snapshotDate: string) =>
  apiFetch<RiskSnapshot>('/risk/snapshots', {
    method: 'POST',
    body: { kind: 'manual', snapshot_date: snapshotDate } satisfies S['RiskSnapshotIn'],
  })

export const fetchSnapshot = (id: number) => apiFetch<RiskSnapshot>(`/risk/snapshots/${id}`)

const C = '/risk/committee'

export const fetchMeetings = () => apiFetch<RiskMeeting[]>(`${C}/meetings`)

export const createMeeting = (body: RiskMeetingIn) =>
  apiFetch<RiskMeetingDetail>(`${C}/meetings`, { method: 'POST', body })

export const fetchMeeting = (id: number) => apiFetch<RiskMeetingDetail>(`${C}/meetings/${id}`)

export const patchMeeting = (id: number, body: RiskMeetingPatch) =>
  apiFetch<RiskMeetingDetail>(`${C}/meetings/${id}`, { method: 'PATCH', body })

export const deleteMeeting = (id: number) =>
  apiFetch<void>(`${C}/meetings/${id}`, { method: 'DELETE' })

export const fetchRecords = () => apiFetch<RiskRecord[]>(`${C}/records`)

export const createRecord = (body: RiskRecordIn) =>
  apiFetch<RiskRecord>(`${C}/records`, { method: 'POST', body })

export const patchRecord = (code: string, body: RiskRecordPatch) =>
  apiFetch<RiskRecord>(`${C}/records/${enc(code)}`, { method: 'PATCH', body })

export const deleteRecord = (code: string) =>
  apiFetch<void>(`${C}/records/${enc(code)}`, { method: 'DELETE' })

export const fetchQuestions = (status: RiskQuestionStatus | '') =>
  apiFetch<RiskQuestion[]>(`/risk/questions${status ? toQuery([['status', status]]) : ''}`)

export const patchQuestion = (number: number, body: RiskQuestionPatch) =>
  apiFetch<RiskQuestion>(`/risk/questions/${number}`, { method: 'PATCH', body })

export const fetchChecklist = (search: string) =>
  apiFetch<RiskChecklistItem[]>(`/risk/checklist${search ? `?${search}` : ''}`)

export const patchChecklistItem = (number: number, body: RiskChecklistItemPatch) =>
  apiFetch<RiskChecklistItem>(`/risk/checklist/${number}`, { method: 'PATCH', body })

export const putChecklistRisks = (number: number, riskCodes: string[]) =>
  apiFetch<RiskChecklistItem>(`/risk/checklist/${number}/risks`, {
    method: 'PUT',
    body: { risk_codes: riskCodes } satisfies S['RiskLinksIn'],
  })

export const fetchGradeRules = (search: string) =>
  apiFetch<RiskGradeRuleRow[]>(`/risk/grade-rules${search ? `?${search}` : ''}`)

export const putGradeRuleRisks = (ruleNo: number, riskCodes: string[]) =>
  apiFetch<RiskGradeRuleRow>(`/risk/grade-rules/${ruleNo}/risks`, {
    method: 'PUT',
    body: { risk_codes: riskCodes } satisfies S['RiskLinksIn'],
  })
