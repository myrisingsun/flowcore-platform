import { apiFetch, downloadFile } from './client'
import { scoped } from './contour'

import type { components } from './schema'

type S = components['schemas']

export type DocumentKey = 'order' | 'request' | 'result' | 'budget'

export type DocumentCatalogItem = S['DocumentCatalogItem']
export type OrderPreviewRow = S['OrderPreviewRow']
export type OrderPreview = S['OrderPreviewOut']

export const DQK = {
  catalog: (versionId: number) => scoped('documents', versionId, 'catalog'),
  preview: (versionId: number) => scoped('documents', versionId, 'order-preview'),
}

export const fetchDocumentsCatalog = (versionId: number) =>
  apiFetch<DocumentCatalogItem[]>(`/versions/${versionId}/documents/catalog`)
export const fetchOrderPreview = (versionId: number) =>
  apiFetch<OrderPreview>(`/versions/${versionId}/documents/order/preview`)

/** Скачивание через fetch + blob: ссылка не передаёт заголовок X-Contour. */
export const downloadDocumentsZip = (versionId: number, keys: string[]) =>
  downloadFile(`/versions/${versionId}/documents.zip?docs=${keys.join(',')}`, 'documents.zip')
export const downloadDocument = (versionId: number, key: string, fileName: string) =>
  downloadFile(`/versions/${versionId}/documents/${key}`, fileName)
