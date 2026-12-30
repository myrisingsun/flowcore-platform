import { getContour } from './contour'

export const API_BASE = '/api/v1'

/** Тело application/problem+json (RFC 7807); в OpenAPI не описано. */
interface Problem {
  title?: string
  detail?: unknown
  status?: number
  /** Справочники рисков: коды записей, использующих значение (409) */
  used_by?: unknown
  /** Массовые операции над рисками: ошибки по кодам записей (422) */
  errors?: unknown
  /** Контрольная точка: число привязок к процессам (409 при удалении без подтверждения) */
  uses?: unknown
  /** Условие и значение условия: где используются (409 при удалении) */
  processes?: unknown
  flows?: unknown
  scenarios?: unknown
  gate_artifacts?: unknown
}

/** Где используется условие или значение: процессов, связей, сценариев, артефактов гейтов (409). */
export interface ApiUseCounts {
  processes: number
  flows: number
  scenarios: number
  gate_artifacts: number
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value)

/** Ошибка по одной записи массовой операции: код (R-NN) и текст. */
export interface ApiItemError {
  code: string
  message: string
}

/** Ошибка строки файла: номер строки и код, без значений ячеек. */
export interface ApiRowError {
  row: number
  code: string
  /** лист — у книги из нескольких листов («Этапы и гейты») */
  sheet?: string | null
}

const isRowError = (value: unknown): value is ApiRowError =>
  typeof value === 'object' &&
  value !== null &&
  Number.isInteger((value as ApiRowError).row) &&
  typeof (value as ApiRowError).code === 'string'

const isItemError = (value: unknown): value is ApiItemError =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ApiItemError).code === 'string' &&
  typeof (value as ApiItemError).message === 'string'

const FALLBACK_ERROR = 'Не удалось выполнить запрос. Попробуйте ещё раз.'

/** Ошибка API: application/problem+json, `detail` — русский текст от сервера. */
export class ApiError extends Error {
  readonly status: number
  /** Коды записей, использующих значение справочника (409 при удалении), иначе пусто. */
  readonly usedBy: string[]
  /** Ошибки по записям массовой операции (422 с errors[{code, message}]), иначе пусто. */
  readonly itemErrors: ApiItemError[]
  /** Число привязок контрольной точки (409 при удалении без подтверждения), иначе null. */
  readonly uses: number | null
  /** Где используется условие или значение (409 при удалении), иначе null. */
  readonly counts: ApiUseCounts | null
  /** Ошибки строк загруженного файла (422 при загрузке справочника: номер строки и код), иначе пусто. */
  readonly rowErrors: ApiRowError[]

  constructor(
    status: number,
    detail: string,
    usedBy: string[] = [],
    itemErrors: ApiItemError[] = [],
    uses: number | null = null,
    counts: ApiUseCounts | null = null,
    rowErrors: ApiRowError[] = [],
  ) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.usedBy = usedBy
    this.itemErrors = itemErrors
    this.uses = uses
    this.counts = counts
    this.rowErrors = rowErrors
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  let detail = FALLBACK_ERROR
  let usedBy: string[] = []
  let itemErrors: ApiItemError[] = []
  let uses: number | null = null
  let counts: ApiUseCounts | null = null
  try {
    const problem = (await response.json()) as Problem
    // У ошибок валидации (422) detail — список полей, показываем общий текст.
    if (typeof problem.detail === 'string' && problem.detail) detail = problem.detail
    if (Array.isArray(problem.used_by)) usedBy = problem.used_by.map(String)
    if (Array.isArray(problem.errors)) itemErrors = problem.errors.filter(isItemError)
    if (typeof problem.uses === 'number' && Number.isInteger(problem.uses)) uses = problem.uses
    const { processes, flows, scenarios, gate_artifacts } = problem
    if (isCount(processes) && isCount(flows) && isCount(scenarios))
      counts = {
        processes,
        flows,
        scenarios,
        gate_artifacts: isCount(gate_artifacts) ? gate_artifacts : 0,
      }
  } catch {
    /* тело не JSON — остаётся общий текст */
  }
  return new ApiError(response.status, detail, usedBy, itemErrors, uses, counts)
}

/**
 * Заголовки запроса: контур (ADR-08) — во всех запросах, кроме `/auth/*` (вход, выход и профиль
 * не зависят от контура; `/auth/me` отдаёт роли по всем контурам) и `/me/*` (свои настройки
 * интерфейса — не доменные данные контура).
 */
export function contourHeaders(path: string): Record<string, string> {
  const contour = getContour()
  return contour && !path.startsWith('/auth/') && !path.startsWith('/me/')
    ? { 'X-Contour': contour }
    : {}
}

export async function apiFetch<T>(
  path: string,
  init: { method?: string; body?: unknown; keepalive?: boolean } = {},
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      // keepalive — запрос переживает закрытие и перезагрузку вкладки (pagehide)
      ...(init.keepalive ? { keepalive: true } : {}),
      method: init.method ?? 'GET',
      credentials: 'include',
      headers: {
        Accept: 'application/json, application/problem+json',
        ...contourHeaders(path),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте подключение.')
  }
  if (!response.ok) throw await toApiError(response)
  if (response.status === 204) return undefined as T
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
}

/** POST multipart (поле file) через XHR, чтобы показывать прогресс отправки 0..1. */
export function uploadMultipart<T>(
  path: string,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API_BASE}${path}`)
    xhr.withCredentials = true
    xhr.setRequestHeader('Accept', 'application/json, application/problem+json')
    for (const [name, value] of Object.entries(contourHeaders(path)))
      xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onerror = () => reject(new ApiError(0, 'Нет связи с сервером. Проверьте подключение.'))
    xhr.onload = () => {
      let body: unknown
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        body = undefined
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as T)
        return
      }
      const { detail, errors } = (body ?? {}) as { detail?: unknown; errors?: unknown }
      reject(
        new ApiError(
          xhr.status,
          typeof detail === 'string' && detail
            ? detail
            : 'Не удалось загрузить файл. Проверьте формат и попробуйте ещё раз.',
          [],
          [],
          null,
          null,
          Array.isArray(errors) ? errors.filter(isRowError) : [],
        ),
      )
    }
    const form = new FormData()
    form.append('file', file)
    xhr.send(form)
  })
}

/** Имя файла из Content-Disposition (RFC 6266: сначала filename*, затем filename). */
function fileNameFrom(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition)
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim())
    } catch {
      /* битая кодировка — пробуем filename */
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(disposition)
  return plain ? plain[1].trim() : fallback
}

/**
 * Скачивание файла (xlsx, zip, docx) через fetch + blob: обычная ссылка не может передать
 * заголовок X-Contour, а так контур и сессия идут тем же путём, что и в остальных запросах,
 * и ошибка сервера (403/409) показывается текстом, а не открывается JSON-страницей.
 */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers: { Accept: '*/*', ...contourHeaders(path) },
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте подключение.')
  }
  if (!response.ok) throw await toApiError(response)
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileNameFrom(response.headers.get('Content-Disposition'), fallbackName)
  document.body.append(link)
  link.click()
  link.remove()
  // Отзыв ссылки откладываем: часть браузеров начинает сохранение после обработчика click.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
