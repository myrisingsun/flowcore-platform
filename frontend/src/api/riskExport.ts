import { apiFetch, downloadFile, uploadMultipart } from './client'
import type { components, paths } from './schema'

type S = components['schemas']

// Выгрузки модуля рисков (FR-E-01…06, 08): книга «v3+», обратная загрузка, плоские выгрузки, паспорт.
export type RiskReimport = S['RiskReimportOut']
export type RiskReimportItem = S['RiskReimportItemOut']
export type RiskReimportKind = RiskReimportItem['kind']
export type RiskReimportApply = S['RiskReimportApplyOut']

export type V3ExportQuery = NonNullable<
  paths['/api/v1/risk/exports/v3.xlsx']['get']['parameters']['query']
>
type ActionsExportQuery = NonNullable<
  paths['/api/v1/risk/exports/actions.xlsx']['get']['parameters']['query']
>
export type ActionStatus = NonNullable<ActionsExportQuery['status']>[number]
export type ActionOrigin = NonNullable<ActionsExportQuery['origin']>[number]

const E = '/risk/exports'

type QueryValue = string | number | null | undefined | Array<string | number>

/** Строка запроса: массив — повторяющийся параметр, пустые значения не передаются. */
function queryOf(params: Record<string, QueryValue>): string {
  const out = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      const text = item === null || item === undefined ? '' : String(item).trim()
      if (text) out.append(key, text)
    }
  }
  const text = out.toString()
  return text ? `?${text}` : ''
}

/** Книга «v3+»: текущее состояние или снимок, версия методологии, фильтр. */
export const downloadV3Book = (query: V3ExportQuery) =>
  downloadFile(`${E}/v3.xlsx${queryOf(query)}`, 'матрица_рисков_v3+.xlsx')

/** Обратная загрузка выгрузки «v3+»: дифф без применения. */
export const uploadReimport = (file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<RiskReimport>(`${E}/reimport`, file, onProgress)

export const applyReimport = (id: number, items: number[]) =>
  apiFetch<RiskReimportApply>(`${E}/reimport/${id}/apply`, {
    method: 'POST',
    body: { items } satisfies S['RiskReimportApplyIn'],
  })

/** Срез реестра: search — та же строка запроса, что у GET /risk/risks (без «?»). */
export const downloadRegistryXlsx = (search: string) =>
  downloadFile(`${E}/registry.xlsx${search ? `?${search}` : ''}`, 'реестр_рисков.xlsx')

export const downloadActionsXlsx = (query: ActionsExportQuery) =>
  downloadFile(`${E}/actions.xlsx${queryOf(query)}`, 'мероприятия.xlsx')

export const downloadSnapshotsCompare = (a: number, b: number) =>
  downloadFile(`${E}/snapshots-compare.xlsx${queryOf({ a, b })}`, 'сравнение_снимков.xlsx')

export const downloadPassport = (code: string) =>
  downloadFile(`/risk/risks/${encodeURIComponent(code)}/passport.docx`, `паспорт_${code}.docx`)
