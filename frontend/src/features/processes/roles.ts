import type { ProcessRoleRow } from '../../api/processes'

/** Роли процесса (спринт 57, ADR-46) — подписи и чистые функции набора «роль — должность». */

export type RoleCode = ProcessRoleRow['role']

/** По старшинству; «владеет» — отдельное поле «Владелец». */
export const ROLE_CODES: readonly RoleCode[] = ['executor', 'participant', 'informed']

export const ROLE_LABELS: Record<RoleCode, string> = {
  executor: 'Исполняет',
  participant: 'Участвует',
  informed: 'Информируется',
}

/** Строка набора в форме карточки; `text` может содержать ФИО — только на экране. */
export interface RoleRow {
  role: RoleCode
  key: string
  /** все ключи слитой должности: выбор любого из них — та же должность */
  keys: string[]
  /** «Должность — Фамилия И.О.» или «Должность — вакансия» */
  text: string
  position: string
  /** «Блок — Департамент»; одинаковые названия различаются местом */
  place: string
  inOrgchart: boolean
  vacant: boolean
}

export const roleRow = (r: ProcessRoleRow): RoleRow => ({
  role: r.role,
  key: r.position_key,
  keys: r.keys,
  text: r.text,
  position: r.position,
  // подпись должности — «Должность — Блок — Департамент»
  place: r.label.startsWith(`${r.position} — `) ? r.label.slice(r.position.length + 3) : '',
  inOrgchart: r.in_orgchart,
  vacant: r.vacant,
})

/** Должность строки без ФИО: имена кнопок, сообщения. */
export const roleRowName = (row: Pick<RoleRow, 'position' | 'place'>): string =>
  [row.position, row.place].filter(Boolean).join(' — ')

/** Та же должность: совпал любой из ключей. */
const samePosition = (row: RoleRow, keys: readonly string[]) =>
  keys.some((key) => key === row.key || row.keys.includes(key))

/** Отказ до сохранения: должность уже есть в этой роли; null — можно добавить. */
export function repeatedRole(
  rows: readonly RoleRow[],
  role: RoleCode,
  keys: readonly string[],
): string | null {
  return rows.some((row) => row.role === role && samePosition(row, keys))
    ? `Эта должность уже есть в роли «${ROLE_LABELS[role]}» — выберите другую`
    : null
}

const inRows = (rows: readonly RoleRow[], row: RoleRow) =>
  rows.some((r) => r.role === row.role && samePosition(r, [row.key, ...row.keys]))
/** Строки `a`, которых нет в `b`; ключи слитой должности — одна должность. */
const without = (a: readonly RoleRow[], b: readonly RoleRow[]) => a.filter((row) => !inRows(b, row))

/** Тот же набор; порядок строк и другой ключ слитой должности — не изменение. */
export const sameRoles = (a: readonly RoleRow[], b: readonly RoleRow[]): boolean =>
  without(a, b).length === 0 && without(b, a).length === 0

/**
 * Свои добавления и удаления (`draft` относительно снимка `base`) поверх свежего набора `server`:
 * роли, которые за это время добавил или снял кто-то ещё, остаются как на сервере.
 */
export const mergeRoles = (
  base: readonly RoleRow[],
  draft: readonly RoleRow[],
  server: readonly RoleRow[],
): RoleRow[] => [...without(server, without(base, draft)), ...without(without(draft, base), server)]

/** Текст без «— вакансия»: рядом стоит метка «Вакансия». */
export const withoutVacancy = (text: string): string => text.replace(/ — вакансия$/, '')

/** Версия набора в истории правок: коды ролей в начале строк — подписями. */
export const rolesEditText = (value: string | null): string | null =>
  value?.replace(
    /^(executor|participant|informed): /gm,
    (_, code: RoleCode) => `${ROLE_LABELS[code]}: `,
  ) ?? null
