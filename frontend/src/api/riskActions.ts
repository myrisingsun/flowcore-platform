import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import type { components, paths } from './schema'

type S = components['schemas']

// Мероприятия и контроль исполнения (S20, FR-A-01…11): реестр исполнения, карточка, переходы,
// перенос срока, «Неназначенные», доказательства, задачи, «Мои задачи», уведомления.
export type RiskAction = S['RiskActionOut']
export type RiskActionList = S['RiskActionListOut']
export type RiskActionMetrics = S['RiskActionMetricsOut']
export type RiskActionCard = S['RiskActionCardOut']
export type RiskActionIn = S['RiskActionIn']
export type RiskActionPatch = S['RiskActionPatch']
export type RiskActionStatusIn = S['RiskActionStatusIn']
export type RiskActionStatus = RiskAction['status']
export type RiskActionOrigin = RiskAction['origin']
export type RiskActionEffect = NonNullable<RiskAction['effect']>
export type RiskDueChange = S['RiskDueChangeOut']
export type RiskEvidence = S['RiskEvidenceOut']
export type RiskUnassignedGroup = S['RiskUnassignedGroupOut']
export type RiskActionBulkIn = S['RiskActionBulkIn']
export type RiskActionBulkOut = S['RiskActionBulkOut']
export type RiskActionMergeIn = S['RiskActionMergeIn']
export type RiskTask = S['RiskTaskOut']
export type RiskMyTasks = S['RiskMyTasksOut']
export type RiskMyRisk = S['RiskMyRiskOut']
export type RiskNotificationFeed = S['RiskNotificationFeedOut']
export type RiskNotification = S['RiskNotificationOut']
export type RiskNotificationRun = S['RiskNotificationRunOut']
export type RiskNotificationSettings = S['RiskNotificationSettingsOut']
export type RiskNotificationSettingsIn = S['RiskNotificationSettingsIn']
export type RiskMonthlyDraft = S['RiskMonthlyDraftOut']
export type RiskPlanGap = S['RiskRowOut']['plan_gaps'][number]
export type RiskActionJournalEntry = S['RiskJournalEntryOut']

/** Параметры GET /risk/actions — они же параметры адреса реестра исполнения. */
export type ActionListQuery = NonNullable<
  paths['/api/v1/risk/actions']['get']['parameters']['query']
>
export type ActionListParam = keyof ActionListQuery

export const ACTION_LIST_PARAMS: ActionListParam[] = [
  'q',
  'status',
  'overdue',
  'responsible',
  'has_responsible',
  'subdivision_id',
  'legal_entity_id',
  'zone',
  'origin',
  'risk_code',
  'owner_position_key',
  'frequent_transfers',
  'merged',
  'sort',
  'limit',
  'offset',
]

/**
 * Ключи кэша мероприятий — под ('risk', 'matrix'): правка мероприятия меняет флаг «Нет плана»
 * и вкладку «Мероприятия» карточки риска, поэтому инвалидация RMK.all обновляет всё сразу.
 * Уведомления — отдельно: их правка не затрагивает матрицу.
 */
export const RAK = {
  get all() {
    return scoped('risk', 'matrix', 'actions')
  },
  list: (search: string) => scoped('risk', 'matrix', 'actions', 'list', search),
  card: (code: string) => scoped('risk', 'matrix', 'actions', 'card', code),
  journal: (code: string) => scoped('risk', 'matrix', 'actions', 'journal', code),
  get unassigned() {
    return scoped('risk', 'matrix', 'actions', 'unassigned')
  },
  get myTasks() {
    return scoped('risk', 'matrix', 'actions', 'my-tasks')
  },
  get notifications() {
    return scoped('risk', 'notifications')
  },
  get feed() {
    return scoped('risk', 'notifications', 'feed')
  },
  get settings() {
    return scoped('risk', 'notifications', 'settings')
  },
}

const enc = encodeURIComponent
const A = (code: string) => `/risk/actions/${enc(code)}`

/** Реестр исполнения: search — строка запроса без «?», отфильтрованная по ACTION_LIST_PARAMS. */
export const fetchActions = (search: string) =>
  apiFetch<RiskActionList>(`/risk/actions${search ? `?${search}` : ''}`)

export const createAction = (body: RiskActionIn) =>
  apiFetch<RiskActionCard>('/risk/actions', { method: 'POST', body })

export const fetchAction = (code: string) => apiFetch<RiskActionCard>(A(code))

/** Только изменённые поля; смена назначенного срока — 422 (перенос — rescheduleAction). */
export const patchAction = (code: string, body: RiskActionPatch) =>
  apiFetch<RiskActionCard>(A(code), { method: 'PATCH', body })

/** Удаляются только меры ручного ввода; из книги — 409 (отмена с причиной). */
export const deleteAction = (code: string) => apiFetch<void>(A(code), { method: 'DELETE' })

export const changeActionStatus = (code: string, body: RiskActionStatusIn) =>
  apiFetch<RiskActionCard>(`${A(code)}/status`, { method: 'POST', body })

export const rescheduleAction = (code: string, duePlan: string, reason: string) =>
  apiFetch<RiskActionCard>(`${A(code)}/reschedule`, {
    method: 'POST',
    body: { due_plan: duePlan, reason } satisfies S['RiskRescheduleIn'],
  })

export const fetchActionJournal = (code: string) =>
  apiFetch<RiskActionJournalEntry[]>(`${A(code)}/journal`)

export const fetchUnassigned = () => apiFetch<RiskUnassignedGroup[]>('/risk/actions/unassigned')

/** Массовое назначение (≤ 200) одной транзакцией: 422 — ApiError.itemErrors по кодам мер. */
export const bulkAssignActions = (body: RiskActionBulkIn) =>
  apiFetch<RiskActionBulkOut>('/risk/actions/bulk-assign', { method: 'POST', body })

export const mergeActions = (body: RiskActionMergeIn) =>
  apiFetch<RiskActionCard>('/risk/actions/merge', { method: 'POST', body })

/** Файл-доказательство ≤ 20 МБ (413 — больше), прогресс отправки 0..1. */
export const uploadEvidence = (code: string, file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<RiskEvidence>(`${A(code)}/evidence`, file, onProgress)

export const addEvidenceLink = (code: string, url: string, title: string | null) =>
  apiFetch<RiskEvidence>(`${A(code)}/evidence/link`, {
    method: 'POST',
    body: { url, title } satisfies S['RiskEvidenceLinkIn'],
  })

export const downloadEvidence = (code: string, evidence: RiskEvidence) =>
  downloadFile(`${A(code)}/evidence/${evidence.id}`, evidence.file_name ?? 'доказательство')

export const deleteEvidence = (code: string, id: number) =>
  apiFetch<void>(`${A(code)}/evidence/${id}`, { method: 'DELETE' })

export const patchTask = (id: number, status: 'done' | 'cancelled') =>
  apiFetch<RiskTask>(`/risk/tasks/${id}`, {
    method: 'PATCH',
    body: { status } satisfies S['RiskTaskPatch'],
  })

export const fetchMyTasks = () => apiFetch<RiskMyTasks>('/risk/my-tasks')

const N = '/risk/notifications'

export const fetchNotifications = () => apiFetch<RiskNotificationFeed>(`${N}?limit=50`)

export const readNotification = (id: number) =>
  apiFetch<RiskNotification>(`${N}/${id}/read`, { method: 'POST' })

export const readAllNotifications = () => apiFetch<unknown>(`${N}/read-all`, { method: 'POST' })

export const runNotifications = (digest: boolean) =>
  apiFetch<RiskNotificationRun>(`${N}/run`, {
    method: 'POST',
    body: { digest } satisfies S['RiskNotificationRunIn'],
  })

export const fetchNotificationSettings = () => apiFetch<RiskNotificationSettings>(`${N}/settings`)

export const putNotificationSettings = (body: RiskNotificationSettingsIn) =>
  apiFetch<RiskNotificationSettings>(`${N}/settings`, { method: 'PUT', body })

/** Черновик «Результата за месяц» записи K-NNN: не сохраняется (сохраняет PATCH записи). */
export const fetchMonthlyDraft = (code: string) =>
  apiFetch<RiskMonthlyDraft>(`/risk/committee/records/${enc(code)}/monthly-result-draft`)
