import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { apiFetch, downloadFile, uploadMultipart } from './client'
import { scoped } from './contour'
import { HK } from './home'
import { IK } from './it'
import { MK } from './maturity'
import { PMK } from './processModel'
import { QK } from './reference'
import { RMK } from './riskMatrix'
import type { components } from './schema'

type S = components['schemas']

export type Process = S['ProcessOut']
export type ProcessNode = S['ProcessNode']
/** Единица нормативного срока процесса (спринт 33, ADR-23). */
export type DurationUnit = ProcessNode['duration_unit']
export type ProcessReport = S['ProcessReport']
export type ProcessImport = S['ProcessImportOut']
/** Ответ загрузки перечня: при dry_run — предпросмотр без записи (id = null). */
export type ProcessImportResult = S['ProcessImportResult']
export type ProcessImpact = S['ProcessImpactOut']
/** Следующий номер и подсказка кода по карте (спринт 34, ADR-24). */
export type ProcessNextNumber = S['ProcessNextNumberOut']

export type ProcessPosition = S['ProcessPosition']
/**
 * Правка: только изменённые поля (у единицы срока в схеме есть умолчание — здесь необязательна).
 * `trigger_flow_id` — вход процесса, который его запускает; null — триггер только текстом.
 */
export type ProcessPatch = Partial<S['ProcessPatch']>
/** Новый процесс: только заполненные поля (единица срока — вместе со сроком). */
export type ProcessCreate = Omit<S['ProcessCreate'], 'duration_unit'> &
  Partial<Pick<S['ProcessCreate'], 'duration_unit'>>
export type ProcessEdit = S['ProcessEditOut']
export type OrgPerson = S['OrgPersonOut']
export type ProcessRoleMeta = S['ProcessRoleMeta']
export type ProcessRole = ProcessRoleMeta['role']
/** Роль должности в процессе (спринт 57, ADR-46): «исполняет», «участвует», «информируется». */
export type ProcessRoleRow = S['ProcessRoleOut']
export type PositionsTree = S['OrgPositionsTreeOut']
export type TreePosition = S['OrgTreePosition']
export type ProcessLink = S['ProcessLinkOut']
export type ProcessLinkIn = S['ProcessLinkIn']
/** «Владельцы процессов» (спринт 48): должности и сотрудники с процессами; ФИО — no-store. */
export type ProcessOwners = S['ProcessOwnersOut']
export type ProcessOwnerRow = S['ProcessOwnerRow']
export type ProcessOwnerUnmatched = S['ProcessOwnerUnmatched']

export const PK = {
  get tree() {
    return scoped('processes', 'tree')
  },
  positions: (number: string) => scoped('processes', 'positions', number),
  history: (number: string) => scoped('processes', 'history', number),
  detail: (number: string) => scoped('processes', 'detail', number),
  /** Поиск сотрудников: строка поиска — только в ключе кэша в памяти (не в адресе страницы). */
  people: (q: string) => scoped('orgchart', 'people', q),
  /** Дерево должностей для выбора роли процесса (с ФИО — не хранится в кэше после закрытия). */
  get positionsTree() {
    return scoped('orgchart', 'positions-tree')
  },
  links: (number: string) => scoped('processes', 'links', number),
  /** Предложение номера под родителем ('' — верхний уровень). */
  nextNumber: (parent: string | null) => scoped('processes', 'next-number', parent ?? ''),
  impact: (number: string) => scoped('processes', 'impact', number),
  get owners() {
    return scoped('processes', 'owners')
  },
  get imports() {
    return scoped('imports', 'processes')
  },
}

export const fetchProcessOwners = () => apiFetch<ProcessOwners>('/processes/owners')
export const fetchProcessTree = () => apiFetch<ProcessNode[]>('/processes/tree')
export const fetchProcessPositions = (number: string) =>
  apiFetch<ProcessPosition[]>(`/processes/${encodeURIComponent(number)}/positions`)
/** Карточка процесса: только здесь roles_meta несёт «выбрано через Фамилия И.О.» (ADR-15). */
export const fetchProcess = (number: string) =>
  apiFetch<Process>(`/processes/${encodeURIComponent(number)}`)
export const fetchProcessHistory = (number: string) =>
  apiFetch<ProcessEdit[]>(`/processes/${encodeURIComponent(number)}/history`)
export const patchProcess = (number: string, body: ProcessPatch) =>
  apiFetch<Process>(`/processes/${encodeURIComponent(number)}`, { method: 'PATCH', body })
/**
 * Новый процесс (admin и пользователь, ADR-23): 409 — номер или код по схеме заняты (ADR-24),
 * 422 — родитель или номер. Без ключа `map_code` код подставляет сервер.
 */
export const createProcess = (body: ProcessCreate) =>
  apiFetch<Process>('/processes', { method: 'POST', body })
/** Следующий свободный номер и подсказка кода под родителем (null — верхний уровень). */
export const fetchNextNumber = (parent: string | null) =>
  apiFetch<ProcessNextNumber>(
    `/processes/next-number${parent ? `?parent=${encodeURIComponent(parent)}` : ''}`,
  )
/** Что затронет удаление ветки; `fingerprint` — отпечаток состава ветки для `expected`. */
export const fetchProcessImpact = (number: string) =>
  apiFetch<ProcessImpact>(`/processes/${encodeURIComponent(number)}/impact`)
/** Удаление ветки целиком (N и все «N.…»): состав ветки изменился (≠ expected) — 409. */
export const deleteProcess = (number: string, expected: string) =>
  apiFetch<void>(
    `/processes/${encodeURIComponent(number)}?expected=${encodeURIComponent(expected)}`,
    { method: 'DELETE' },
  )
/** Карта в формате загрузки (все роли, как PDF карты); имя файла приходит от сервера. */
export const downloadProcessesXlsx = () =>
  downloadFile('/processes/export/xlsx', 'Карта_процессов.xlsx')
/** Сотрудники текущей оргструктуры контура по ФИО или должности (admin и пользователь, ADR-22; no-store). */
export const searchPeople = (q: string) =>
  apiFetch<OrgPerson[]>(`/orgchart/people?q=${encodeURIComponent(q)}&limit=20`)
/** Департамент → блок → должность с сотрудниками последней загрузки оргструктуры (admin и пользователь, ADR-22). */
export const fetchPositionsTree = () => apiFetch<PositionsTree>('/orgchart/positions-tree')
export const fetchProcessLinks = (number: string) =>
  apiFetch<ProcessLink[]>(`/processes/${encodeURIComponent(number)}/links`)
export const addProcessLink = (number: string, body: ProcessLinkIn) =>
  apiFetch<ProcessLink>(`/processes/${encodeURIComponent(number)}/links`, { method: 'POST', body })
export const deleteProcessLink = (number: string, id: number) =>
  apiFetch<void>(`/processes/${encodeURIComponent(number)}/links/${id}`, { method: 'DELETE' })
export const fetchProcessImports = () => apiFetch<ProcessImport[]>('/imports/processes')

/**
 * Загрузка перечня: dryRun — предпросмотр (200, без записи), иначе файл заменяет карту (ADR-23).
 * Применение с удалениями передаёт отпечаток удаляемых номеров из предпросмотра
 * (`confirmRemoved`): состав изменился — 409.
 */
export const uploadProcesses = (
  file: File,
  onProgress: (fraction: number) => void,
  dryRun: boolean,
  confirmRemoved: string | null = null,
) =>
  uploadMultipart<ProcessImportResult>(
    `/imports/processes?dry_run=${dryRun}${
      confirmRemoved ? `&confirm_removed=${encodeURIComponent(confirmRemoved)}` : ''
    }`,
    file,
    onProgress,
  )

/**
 * После создания, правки, удаления и загрузки перечня, а также правки связей (у процесса
 * меняется `trigger_input`) и контрольных точек: процессы (дерево, карточки, история, загрузки),
 * процессная модель, зрелость, ИТ, главная, риски по процессам и карточки должностей (процессы
 * и контрольные точки должности). Ожидает перезапроса активных запросов — после него новый
 * процесс уже есть в дереве.
 */
export async function invalidateProcessData(
  queryClient: QueryClient,
  /** запрос удалённой записи: её на сервере нет, окно ещё открыто — не перечитывать */
  gone?: QueryKey,
): Promise<void> {
  const skip = gone && hashKey(gone)
  await Promise.all(
    [
      scoped('processes'),
      PK.imports,
      PMK.model,
      MK.all,
      IK.all,
      HK.summary,
      RMK.all,
      QK.positions,
    ].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey, predicate: (query) => query.queryHash !== skip }),
    ),
  )
}

/** Текущий уровень зрелости процесса (0–5) или null — не оценено. */
export const maturityOf = (p: Process | ProcessNode): number | null => p.maturity_level ?? null
