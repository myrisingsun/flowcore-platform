import {
  ApiError,
  apiFetch,
  contourHeaders,
  API_BASE,
  downloadFile,
  uploadMultipart,
} from './client'
import type { components } from './schema'

export type ProcessDiagram = components['schemas']['ProcessDiagramOut']

const base = (number: string) => `/processes/${encodeURIComponent(number)}/diagram`

/** Сведения о схеме процесса; 404 («Схема не загружена») — это пустое состояние, не ошибка. */
export async function fetchDiagram(number: string): Promise<ProcessDiagram | null> {
  try {
    return await apiFetch<ProcessDiagram>(base(number))
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

async function fetchFileResponse(number: string): Promise<Response> {
  const path = `${base(number)}/file`
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: { Accept: '*/*', ...contourHeaders(path) },
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте подключение.')
  }
  if (!response.ok) {
    let detail = 'Не удалось выполнить запрос. Повторите позже.'
    try {
      const problem = (await response.json()) as { detail?: unknown }
      if (typeof problem.detail === 'string' && problem.detail) detail = problem.detail
    } catch {
      /* тело не JSON */
    }
    throw new ApiError(response.status, detail)
  }
  return response
}

export async function fetchDiagramFile(number: string): Promise<ArrayBuffer> {
  return (await fetchFileResponse(number)).arrayBuffer()
}

export const uploadDiagram = (number: string, file: File, onProgress: (fraction: number) => void) =>
  uploadMultipart<ProcessDiagram>(base(number), file, onProgress)

export const deleteDiagram = (number: string) => apiFetch<void>(base(number), { method: 'DELETE' })

export const downloadDiagram = (number: string, filename: string) =>
  downloadFile(`${base(number)}/file`, filename)

/**
 * Открывает PDF-схему в новой вкладке. Вкладка открывается синхронно по клику (иначе её
 * блокирует браузер), затем в неё подставляется blob-ссылка. Не открылась — скачивание.
 */
export async function openDiagramPdf(number: string, filename: string): Promise<void> {
  const tab = window.open('', '_blank')
  if (!tab) return downloadDiagram(number, filename)
  try {
    const buffer = await fetchDiagramFile(number)
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/pdf' }))
    tab.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (error) {
    tab.close()
    throw error
  }
}
