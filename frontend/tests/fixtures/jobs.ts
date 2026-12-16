import type { Job, UserNotification, UserNotificationFeed } from '../../src/api/jobs'

/**
 * Очередь заданий и уведомления о них (спринт 29): подписи областей — синтетические юрлица и
 * подразделения, без ФИО.
 */

export const JOB_QUEUED = '00000000-0000-4000-8000-000000000001'
export const JOB_RUNNING = '00000000-0000-4000-8000-000000000002'
export const JOB_DONE = '00000000-0000-4000-8000-000000000003'
export const JOB_FAILED = '00000000-0000-4000-8000-000000000004'
export const JOB_CANCELED = '00000000-0000-4000-8000-000000000005'

export function jobFixture(patch: Partial<Job> = {}): Job {
  return {
    id: JOB_QUEUED,
    kind: 'jd',
    status: 'queued',
    total: 3,
    done: 0,
    queue_position: 1,
    scope_label: 'ООО «Синт-1» · Синт-отдел проектирования',
    format: 'docx',
    summary: {},
    error: null,
    result_name: null,
    created_at: '2026-11-02T09:00:00Z',
    started_at: null,
    finished_at: null,
    expires_at: null,
    created_by_login: 'admin',
    ...patch,
  }
}

export const runningJob = (patch: Partial<Job> = {}) =>
  jobFixture({
    id: JOB_RUNNING,
    status: 'running',
    done: 1,
    total: 3,
    queue_position: null,
    scope_label: 'ООО «Синт-1» · Синт-отдел снабжения',
    format: 'pdf',
    started_at: '2026-11-02T09:01:00Z',
    ...patch,
  })

export const doneJob = (patch: Partial<Job> = {}) =>
  jobFixture({
    id: JOB_DONE,
    status: 'done',
    done: 3,
    total: 3,
    queue_position: null,
    scope_label: 'ООО «Синт-2»',
    summary: { without_link: 1 },
    result_name: 'ДИ_пакет_2026-11-02.zip',
    started_at: '2026-11-02T08:01:00Z',
    finished_at: '2026-11-02T08:05:00Z',
    // срок хранения — далеко впереди: «Скачать» не пропадает с ходом календаря
    expires_at: '2099-11-09T08:05:00Z',
    ...patch,
  })

export const failedJob = (patch: Partial<Job> = {}) =>
  jobFixture({
    id: JOB_FAILED,
    status: 'failed',
    done: 0,
    total: 2,
    queue_position: null,
    scope_label: 'Все юридические должности',
    format: 'pdf',
    error: 'Не удалось сформировать PDF',
    started_at: '2026-11-02T07:01:00Z',
    finished_at: '2026-11-02T07:03:00Z',
    ...patch,
  })

export const canceledJob = (patch: Partial<Job> = {}) =>
  jobFixture({
    id: JOB_CANCELED,
    status: 'canceled',
    queue_position: null,
    scope_label: 'ООО «Синт-2» · Без подразделения',
    finished_at: '2026-11-02T06:30:00Z',
    ...patch,
  })

export function jobNotificationFixture(patch: Partial<UserNotification> = {}): UserNotification {
  return {
    id: 1,
    kind: 'job_done',
    title: 'ДИ сформированы: 3',
    body: 'ООО «Синт-2», DOCX; без связи: 1',
    job_id: JOB_DONE,
    read: false,
    read_at: null,
    created_at: '2026-11-02T08:05:00Z',
    expires_at: '2099-11-09T08:05:00Z',
    ...patch,
  }
}

export function jobFeedFixture(items: UserNotification[] = []): UserNotificationFeed {
  return { unread: items.filter((item) => !item.read).length, items }
}
