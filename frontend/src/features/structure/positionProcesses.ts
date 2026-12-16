import type { PositionProcess } from '../../api/reference'

/**
 * Процессы должности в двух блоках (спринт 37): «Отвечает за результат» и «Участвует» — окно и
 * карточка должности, панель владельца схемы процессной модели. Чистые функции; ФИО здесь нет —
 * только номера, названия и коды процессов и роли.
 */

/** Роль должности в процессе: из карточки процесса (`process_*`) или из функциональной матрицы. */
export type OwnerRole = PositionProcess['roles'][number]

export type OwnerGroupKey = 'result' | 'participant'

/** Блоки панели владельца и окна должности, роли блока — в порядке подписи строки. */
export const OWNER_GROUPS: ReadonlyArray<{
  key: OwnerGroupKey
  title: string
  roles: OwnerRole[]
}> = [
  { key: 'result', title: 'Отвечает за результат', roles: ['process_owner', 'owner'] },
  {
    key: 'participant',
    title: 'Участвует',
    roles: ['process_manager', 'process_methodologist', 'participant'],
  },
]

export const OWNER_ROLE_LABELS: Record<OwnerRole, string> = {
  process_owner: 'владелец',
  owner: 'владеет по матрице',
  process_manager: 'менеджер',
  process_methodologist: 'методолог',
  participant: 'участник по матрице',
}

export interface OwnerProcessItem {
  number: string
  /** null — процесса нет в перечне (роль из функциональной матрицы) */
  name: string | null
  map_code: string | null
  /** роли этого блока, в порядке `OWNER_GROUPS` */
  roles: OwnerRole[]
  /** подпись роли в строке: «Владелец», «Менеджер, методолог» */
  caption: string
}

/** Процессы владельца по блокам; процесс с ролями обоих блоков — в каждом; по номеру. */
export type OwnerProcesses = Record<OwnerGroupKey, OwnerProcessItem[]>

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Процессы должности из карточки должности (`Position.processes`, со слитыми ключами —
 * `mergeProcesses`) в двух блоках, по номеру процесса («2.9» раньше «2.10»).
 */
export function positionProcessGroups(processes: readonly PositionProcess[]): OwnerProcesses {
  const sorted = [...processes].sort((a, b) =>
    a.number.localeCompare(b.number, 'ru', { numeric: true }),
  )
  const group = (roles: readonly OwnerRole[]): OwnerProcessItem[] =>
    sorted.flatMap((p) => {
      const own = roles.filter((role) => p.roles.includes(role))
      if (own.length === 0) return []
      const caption = capitalize(own.map((role) => OWNER_ROLE_LABELS[role]).join(', '))
      return [{ number: p.number, name: p.name, map_code: p.map_code, roles: own, caption }]
    })
  return { result: group(OWNER_GROUPS[0].roles), participant: group(OWNER_GROUPS[1].roles) }
}
