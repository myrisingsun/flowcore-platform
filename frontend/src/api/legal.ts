import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import type { components } from './schema'

/**
 * Юридические должности и форма должностной инструкции (спринт 29). Чтение — любая роль,
 * правка — admin и пользователь (ADR-22), в текущем контуре (ADR-08). ФИО в ответах нет: файл связки и ДИ — документы на должность.
 */

type S = components['schemas']

export type LegalPosition = S['LegalPositionOut']
export type LegalPositionDetail = S['LegalPositionDetail']
export type LegalPositionIn = S['LegalPositionIn']
export type LegalPositionPatch = S['LegalPositionPatch']
export type LegalManagement = S['LegalManagementOut']
export type LegalUnlinked = S['LegalUnlinkedOut']
export type LegalLinkReport = S['LegalLinkReport']
export type LegalImport = S['LegalImportOut']
export type JdTemplate = S['JdTemplateOut']
export type JdSections = S['JdSections']
export type JdVersion = S['JdVersionOut']

export const LK = {
  /** Всё, что меняет загрузка файла связки и правка связи: списки, карточки, пробелы. */
  get all() {
    return scoped('legal')
  },
  get positions() {
    return scoped('legal', 'positions')
  },
  position: (id: number) => scoped('legal', 'positions', id),
  /** Юридические должности, связанные с управленческими ключами слитой должности. */
  byManagement: (keys: string[]) => scoped('legal', 'positions', 'management', ...keys),
  get unlinked() {
    return scoped('legal', 'unlinked')
  },
  get template() {
    return scoped('legal-template', 'current')
  },
  get versions() {
    return scoped('legal-template', 'versions')
  },
}

export const fetchLegalPositions = () => apiFetch<LegalPosition[]>('/legal/positions')
/** Связанные с этими управленческими должностями (все ключи слитой должности), активные и нет. */
export const fetchLegalByManagement = (keys: string[]) =>
  apiFetch<LegalPosition[]>(
    `/legal/positions?${new URLSearchParams(keys.map((key) => ['management_key', key]))}`,
  )
export const fetchLegalPosition = (id: number) =>
  apiFetch<LegalPositionDetail>(`/legal/positions/${id}`)
export const createLegalPosition = (body: LegalPositionIn) =>
  apiFetch<LegalPositionDetail>('/legal/positions', { method: 'POST', body })
/** null снимает связь, ставки или правку содержания; название — только у ручных (иначе 409). */
export const patchLegalPosition = (id: number, body: LegalPositionPatch) =>
  apiFetch<LegalPositionDetail>(`/legal/positions/${id}`, { method: 'PATCH', body })
/** Удаляются только ручные должности; из файла связки — 409. */
export const deleteLegalPosition = (id: number) =>
  apiFetch<void>(`/legal/positions/${id}`, { method: 'DELETE' })
/** Управленческие должности текущей оргструктуры без активных юридических. */
export const fetchUnlinked = () => apiFetch<LegalUnlinked[]>('/legal/unlinked')

/** Шаблон файла связки, заполненный из текущей оргструктуры и юридических должностей. */
export const downloadLinksTemplate = () =>
  downloadFile('/legal/imports/template.xlsx', 'Шаблон_связки_должностей.xlsx')
export const uploadLinks = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<LegalImport>('/legal/imports', file, onProgress)

export const fetchJdTemplate = () => apiFetch<JdTemplate>('/legal/jd-template')
export const fetchJdVersions = () => apiFetch<JdVersion[]>('/legal/jd-template/versions')
export const downloadJdTemplate = () =>
  downloadFile('/legal/jd-template.docx', 'Типовая форма ДИ.docx')
/** Новая версия формы из .docx (до 5 МБ; неизвестные метки, макросы — 422 с причиной). */
export const uploadJdTemplate = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<JdTemplate>('/legal/jd-template', file, onProgress)
/** Тексты разделов — новая версия формы с прежним DOCX. */
export const putJdSections = (body: JdSections) =>
  apiFetch<JdTemplate>('/legal/jd-template/sections', { method: 'PUT', body })
