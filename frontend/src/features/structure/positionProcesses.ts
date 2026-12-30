import type { PositionProcess } from '../../api/reference'

/**
 * Процессы должности по ролям (спринты 37, 57): «Отвечает за результат», «Исполняет», «Участвует»,
 * «Информируется» и «Менеджер и методолог» — окно и карточка должности, панель владельца схемы
 * процессной модели. Чистые функции; ФИО здесь нет —
 * только номера, названия и коды процессов и роли.
 */

/** Роль должности в процессе: из карточки процесса (`process_*`) или из функциональной матрицы. */
export type OwnerRole = PositionProcess['roles'][number]

export type OwnerGroupKey = 'result' | 'executor' | 'participant' | 'informed' | 'manager'

/**
 * Блоки панели владельца и окна должности по старшинству ролей (ADR-46), роли — в порядке подписи
 * строки. Менеджер и методолог в RACI не входят — отдельным блоком, последним.
 */
export const OWNER_GROUPS: ReadonlyArray<{
  key: OwnerGroupKey
  title: string
  roles: OwnerRole[]
}> = [
  { key: 'result', title: 'Отвечает за результат', roles: ['process_owner', 'owner'] },
  { key: 'executor', title: 'Исполняет', roles: ['process_executor'] },
  { key: 'participant', title: 'Участвует', roles: ['process_participant', 'participant'] },
  { key: 'informed', title: 'Информируется', roles: ['process_informed'] },
  {
    key: 'manager',
    title: 'Менеджер и методолог',
    roles: ['process_manager', 'process_methodologist'],
  },
]

export const OWNER_ROLE_LABELS: Record<OwnerRole, string> = {
  process_owner: 'владелец',
  owner: 'владеет по матрице',
  process_executor: 'исполнитель',
  process_participant: 'участник',
  process_informed: 'получает информацию',
  process_manager: 'менеджер',
  process_methodologist: 'методолог',
  participant: 'участник по матрице',
}

export interface OwnerProcessItem {
  number: string
  /** null — процесса нет в перечне (роль из функциональной матрицы) */
  name: string | null
  map_code: string | null
  /** все роли должности в процессе, в порядке `OWNER_GROUPS`: первая — роль блока */
  roles: OwnerRole[]
  /** подпись ролей в строке: «Владелец», «Исполнитель, участник, методолог» */
  caption: string
}

/** Процессы владельца по блокам, по номеру; процесс — один раз, под старшей ролью. */
export type OwnerProcesses = Record<OwnerGroupKey, OwnerProcessItem[]>

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Процессы должности из карточки должности (`Position.processes`, со слитыми ключами —
 * `mergeProcesses`) по блокам, по номеру процесса («2.9» раньше «2.10»).
 */
export function positionProcessGroups(processes: readonly PositionProcess[]): OwnerProcesses {
  const sorted = [...processes].sort((a, b) =>
    a.number.localeCompare(b.number, 'ru', { numeric: true }),
  )
  const groups: OwnerProcesses = {
    result: [],
    executor: [],
    participant: [],
    informed: [],
    manager: [],
  }
  for (const p of sorted) {
    const roles = OWNER_GROUPS.flatMap((g) => g.roles).filter((role) => p.roles.includes(role))
    const senior = OWNER_GROUPS.find((g) => g.roles.includes(roles[0]))
    if (!senior) continue
    const caption = capitalize(roles.map((role) => OWNER_ROLE_LABELS[role]).join(', '))
    groups[senior.key].push({
      number: p.number,
      name: p.name,
      map_code: p.map_code,
      roles,
      caption,
    })
  }
  return groups
}
