import { apiFetch } from './client'
import { scoped } from './contour'
import type { components } from './schema'

type S = components['schemas']

export type OrgChart = S['OrgChartOut']
export type OrgChartRoot = S['OrgChartRoot']
export type OrgChartDepartment = S['OrgChartDepartment']
export type OrgChartBlock = S['OrgChartBlock']
export type OrgChartPosition = S['OrgChartPosition']
/**
 * Сотрудник на должности: `employees` приходит только при `with_names=true` (ADR-07),
 * `email` / `phone` — только вместе с ним при `with_contacts=true` (ADR-16).
 */
export type OrgChartEmployee = S['OrgChartEmployee']
/** Матричная связь «должность → матричный руководитель» по слитым ключам (ADR-19), без ФИО. */
export type OrgMatrixLink = S['OrgMatrixLink']
export type OrgPositionRef = S['OrgPositionRef']
/** Подчинение должности (ADR-19): административное, матричное и матрично подчинённые, без ФИО. */
export type OrgSubordination = S['OrgSubordinationOut']

/**
 * Ключ кэша (контур — первым элементом). Ответы с ФИО лежат под отдельным префиксом
 * [контур, 'orgchart', 'names'], с контактами — под [контур, 'orgchart', 'names', 'contacts'],
 * чтобы их можно было удалить из кэша при выключении переключателя.
 */
export const OK = {
  get names() {
    return scoped('orgchart', 'names')
  },
  get contacts() {
    return scoped('orgchart', 'names', 'contacts')
  },
  /** Подчинение не содержит ПДн (только должности) — отдельный префикс, не под `names`. */
  subordination: (keys: string[]) => scoped('orgchart', 'subordination', ...keys),
  one: (withNames: boolean, overlayVersionId: number | null, withContacts = false) =>
    withNames
      ? scoped('orgchart', 'names', withContacts ? 'contacts' : 'fio', overlayVersionId)
      : scoped('orgchart', 'plain', overlayVersionId),
}

/** Контакты запрашиваются только вместе с ФИО: без `with_names` API их игнорирует. */
export function fetchOrgchart(
  overlayVersionId: number | null,
  withNames: boolean,
  withContacts = false,
) {
  const query = new URLSearchParams()
  if (overlayVersionId !== null) query.set('overlay_version_id', String(overlayVersionId))
  if (withNames) query.set('with_names', 'true')
  if (withNames && withContacts) query.set('with_contacts', 'true')
  const suffix = query.toString()
  return apiFetch<OrgChart>(`/orgchart${suffix ? `?${suffix}` : ''}`)
}

/** Подчинение должности по всем ключам слитой должности — одним запросом; нет должности — 404. */
export const fetchSubordination = (keys: string[]) =>
  apiFetch<OrgSubordination>(
    `/orgchart/subordination?${new URLSearchParams(keys.map((key) => ['key', key]))}`,
  )
