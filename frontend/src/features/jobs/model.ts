import type { ChipProps } from '../../components/Chip'
import type { Job, JobFormat, JobScope, JobStatus } from '../../api/jobs'

/** Очередь заданий (спринт 29): подписи статусов, формат, области формирования ДИ. */

/** Опрос очереди: пока есть задание в очереди или в работе — часто, иначе раз в минуту. */
export const ACTIVE_POLL_MS = 3_000
export const IDLE_POLL_MS = 60_000

export const STATUS_LABELS: Record<JobStatus, string> = {
  queued: 'В очереди',
  running: 'Формируется',
  done: 'Готово',
  failed: 'Ошибка',
  canceled: 'Отменено',
}

export const STATUS_TONES: Record<JobStatus, ChipProps['tone']> = {
  queued: 'neutral',
  running: 'input',
  done: 'from_fact',
  failed: 'undefined',
  canceled: 'fixed',
}

export const FORMAT_LABELS: Record<JobFormat, string> = { docx: 'DOCX', pdf: 'PDF' }

export const isActive = (job: Pick<Job, 'status'>) =>
  job.status === 'queued' || job.status === 'running'

/** «В очереди: 2-е» (место — порядковое среднего рода), «Формируется», «Готово». */
export function statusText(job: Pick<Job, 'status' | 'queue_position'>): string {
  if (job.status === 'queued' && job.queue_position !== null)
    return `${STATUS_LABELS.queued}: ${job.queue_position}-е`
  return STATUS_LABELS[job.status]
}

/**
 * Срок хранения результата истёк (expires_at не позже текущего момента): файл считается
 * удалённым и без запроса к серверу, даже если очистка ещё не прошла.
 */
export const isExpired = (expiresAt: string | null | undefined, now = Date.now()) =>
  !!expiresAt && new Date(expiresAt).getTime() <= now

/** «N из M»: сформировано ДИ из числа должностей задания. */
export const progressText = (job: Pick<Job, 'done' | 'total'>) => `${job.done} из ${job.total}`

/** Дата в часовом поясе пользователя: «09.11.2026». */
export const fmtDay = (iso: string) =>
  new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })

/** ДИ без связи с управленческой должностью в готовом задании (summary.without_link). */
export function withoutLink(job: Pick<Job, 'summary'>): number {
  const value = job.summary.without_link
  return typeof value === 'number' ? value : 0
}

/** Область формирования ДИ и её подпись — как у сервера (services/jobs.scope_label). */
export interface GenerateTarget {
  scope: JobScope
  label: string
  /** Активных должностей в области (по загруженному списку) */
  count: number
}

export const ALL_LABEL = 'Все юридические должности'
export const NO_SUBDIVISION = 'Без подразделения'

export const singleLabel = (p: { legal_entity: string; subdivision: string; name: string }) =>
  [p.legal_entity, p.subdivision, p.name].filter(Boolean).join(' · ')

export const subdivisionLabel = (legalEntity: string, subdivision: string) =>
  `${legalEntity} · ${subdivision || NO_SUBDIVISION}`
