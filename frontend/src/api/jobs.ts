import { apiFetch, downloadFile } from './client'
import { scoped } from './contour'
import type { components } from './schema'

/**
 * Очередь заданий (спринт 29, ADR-18): пакеты должностных инструкций и уведомления о них.
 * Просмотр и отметка «прочитано» — все роли; постановка заданий — admin и пользователь (ADR-22).
 * Задания и уведомления — текущего контура (ADR-08), уведомления — свои.
 * Подписи областей и тексты уведомлений — юрлица, подразделения и должности, без ФИО.
 */

type S = components['schemas']

export type Job = S['JobOut']
export type JobIn = S['JobIn']
export type JobScope = S['JobScope']
export type JobStatus = Job['status']
export type JobFormat = Job['format']
export type UserNotification = S['UserNotificationOut']
export type UserNotificationFeed = S['UserNotificationFeedOut']

/** Ключи кэша — с контуром первым элементом (`scoped`): смена контура не показывает чужие задания. */
export const JK = {
  /** Все списки заданий: активные (колокольчик) и страница «Задания». */
  get all() {
    return scoped('jobs')
  },
  get active() {
    return scoped('jobs', 'active')
  },
  get list() {
    return scoped('jobs', 'list')
  },
  get notifications() {
    return scoped('notifications')
  },
}

/** В очереди и в работе, новые сверху. */
export const fetchActiveJobs = () => apiFetch<Job[]>('/jobs?active=true')
/** Задания контура, новые сверху (до 50). */
export const fetchJobs = () => apiFetch<Job[]>('/jobs')
/** Пустая выборка — 422; у пользователя уже 3 активных задания в контуре — 409. */
export const createJob = (body: JobIn) => apiFetch<Job>('/jobs', { method: 'POST', body })
/** Только задание в очереди; взятое в работу или завершённое — 409. */
export const cancelJob = (id: string) => apiFetch<Job>(`/jobs/${id}/cancel`, { method: 'POST' })
/** Файл результата (.docx / .pdf одной ДИ, .zip пакета). Не выполнено — 409, удалён — 410. */
export const downloadJobResult = (id: string, name: string | null) =>
  downloadFile(`/jobs/${id}/result`, name ?? 'ДИ.zip')

export const fetchJobNotifications = () => apiFetch<UserNotificationFeed>('/notifications')
export const readJobNotification = (id: number) =>
  apiFetch<UserNotification>(`/notifications/${id}/read`, { method: 'POST' })
export const readAllJobNotifications = () =>
  apiFetch<S['UserNotificationsMarkedOut']>('/notifications/read-all', { method: 'POST' })
