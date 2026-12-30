import type { Gate, ProcessRoles, ProcessStructure } from '../../api/processModel'
import type { PositionProcess } from '../../api/reference'
import type { ProcessNode } from '../../api/processes'
import { shortFio } from '../processes/model'
import { positionProcessGroups, type OwnerProcesses } from '../structure/positionProcesses'
import type { GateItem, GateState } from './gates'
import { cleanText, ownerOf } from './highlight'

/**
 * Управленческая структура с ролями процессов (спринт 60, ADR-48): дерево «блок → направление →
 * должность», старшая роль узла, раскрытие по уровню. Чистые функции без сетки: те же строки —
 * столбцы матрицы RACI (спринт 61). ФИО и тексты владельцев — только на экране.
 */

// ---------- роли ----------

export type ModelRole = 'owner' | 'executor' | 'participant' | 'informed'

/** Роли по старшинству (ADR-46). */
export const MODEL_ROLES: readonly ModelRole[] = ['owner', 'executor', 'participant', 'informed']

/** Метка на карточке и слово в подписях. */
export const ROLE_WORDS: Record<ModelRole, { mark: string; verb: string }> = {
  owner: { mark: 'В', verb: 'владеет' },
  executor: { mark: 'И', verb: 'исполняет' },
  participant: { mark: 'У', verb: 'участвует' },
  informed: { mark: 'Инф.', verb: 'информируется' },
}

export function seniorRole(roles: Iterable<ModelRole>): ModelRole | null {
  const own = new Set(roles)
  return MODEL_ROLES.find((role) => own.has(role)) ?? null
}

// ---------- дерево ----------

export type StructureLevel = 'block' | 'direction' | 'position'

export const STRUCTURE_LEVELS: ReadonlyArray<{ id: StructureLevel; label: string }> = [
  { id: 'block', label: 'Блок' },
  { id: 'direction', label: 'Направление' },
  { id: 'position', label: 'Должность' },
]

/** Должность (или владелец-текст) с ролями: номер процесса → её роли по старшинству. */
export interface StructurePosition {
  /** null — владелец записан текстом */
  key: string | null
  /** все ключи слитой должности */
  keys: readonly string[]
  name: string
  /** полные ФИО */
  employees: string[]
  vacant: boolean
  /** «блок», «направление»; вне оргструктуры — пусто */
  path: string[]
  /** нет в последней загрузке оргструктуры */
  unmatched: boolean
  roles: Map<string, ModelRole[]>
}

export interface StructureNode {
  /** уникален в дереве: id направления повторяется в разных блоках и бывает пустым */
  id: string
  level: StructureLevel
  name: string
  children: StructureNode[]
  /** есть у узла-должности */
  position: StructurePosition | null
  /** группа «Не сопоставлены с оргструктурой» и её строки */
  unmatched: boolean
}

export const UNMATCHED = 'Не сопоставлены с оргструктурой'

/** Узлы-должности под узлом (и он сам). */
export const positionsOf = (node: StructureNode): StructurePosition[] =>
  node.position ? [node.position] : node.children.flatMap(positionsOf)

/**
 * Дерево оргструктуры с ролями. Роль, владелец которой — любой из ключей слитой должности, — у этой
 * должности. Чего в дереве нет (прежняя должность, владелец-текст), — последней группой.
 */
export function buildStructure(
  structure: ProcessStructure,
  processes: readonly ProcessNode[],
  processRoles: readonly ProcessRoles[],
): StructureNode[] {
  const byKey = new Map<string, StructurePosition>()
  const nodes = structure.blocks.map((block): StructureNode => {
    const id = JSON.stringify([block.id])
    return {
      id,
      level: 'block',
      name: block.name,
      position: null,
      unmatched: false,
      children: block.directions.map((direction) => ({
        id: JSON.stringify([block.id, direction.id]),
        level: 'direction',
        name: direction.name,
        position: null,
        unmatched: false,
        children: direction.positions.map((p) => {
          const position: StructurePosition = {
            key: p.key,
            keys: [p.key, ...p.keys],
            name: p.name,
            employees: p.employees.map((e) => e.fio),
            vacant: p.vacant,
            path: [block.name, direction.name],
            unmatched: false,
            roles: new Map(),
          }
          for (const key of position.keys) if (!byKey.has(key)) byKey.set(key, position)
          return {
            id: JSON.stringify([block.id, direction.id, p.key]),
            level: 'position',
            name: p.name,
            position,
            unmatched: false,
            children: [],
          }
        }),
      })),
    }
  })

  const lost: StructurePosition[] = []
  const texts = new Map<string, StructurePosition>()
  const newLost = (keys: readonly string[], name: string): StructurePosition => ({
    key: keys[0] ?? null,
    keys,
    name,
    employees: [],
    vacant: false,
    path: [],
    unmatched: true,
    roles: new Map(),
  })
  /** должность по любому из ключей; нет в дереве — своя строка группы «Не сопоставлены» */
  const find = (keys: readonly string[], name: string): StructurePosition => {
    const known = keys.map((key) => byKey.get(key)).find((p) => p !== undefined)
    const position = known ?? newLost(keys, name)
    if (!known) lost.push(position)
    for (const key of keys) if (!byKey.has(key)) byKey.set(key, position)
    return position
  }
  const add = (position: StructurePosition, number: string, role: ModelRole) => {
    const own = position.roles.get(number) ?? []
    position.roles.set(
      number,
      MODEL_ROLES.filter((r) => r === role || own.includes(r)),
    )
  }
  const rolesOf = new Map(
    processRoles.filter((row) => !row.process_missing).map((row) => [row.process_number, row]),
  )
  for (const process of processes) {
    const owner = ownerOf(process)
    if (owner?.kind === 'position') {
      const meta = process.roles_meta.find((m) => m.role === 'owner')
      const keys = [process.owner_key!, ...(meta?.keys ?? [])]
      const name = meta?.position?.trim() || owner.key.split('|').pop()!.trim()
      add(find(keys, name), process.number, 'owner')
    } else if (owner) {
      const text = texts.get(owner.text) ?? newLost([], cleanText(process.owner))
      texts.set(owner.text, text)
      add(text, process.number, 'owner')
    }
    for (const r of rolesOf.get(process.number)?.roles ?? [])
      add(find([r.position_key, ...r.keys], r.position), process.number, r.role)
  }
  const unmatched = [...lost, ...texts.values()]
  if (unmatched.length > 0)
    nodes.push({
      id: '[]',
      level: 'block',
      name: UNMATCHED,
      position: null,
      unmatched: true,
      children: unmatched.map((position, i) => ({
        id: JSON.stringify([position.key ?? i]),
        level: 'position',
        name: position.name,
        position,
        unmatched: true,
        children: [],
      })),
    })
  return nodes
}

/** Должность оргструктуры по любому ключу; должность вне оргструктуры не выбирается — null. */
export const positionByKey = (
  nodes: readonly StructureNode[],
  key: string,
): StructurePosition | null =>
  nodes
    .filter((n) => !n.unmatched)
    .flatMap(positionsOf)
    .find((p) => p.keys.includes(key)) ?? null

// ---------- роли узла ----------

export interface NodeRole {
  /** старшая среди должностей узла */
  role: ModelRole
  /** в узле есть исполнитель, даже если старшая роль — «владеет» */
  executes: boolean
  /** должности со старшей ролью */
  holders: StructurePosition[]
}

/** Процессы узла со старшей ролью; сначала старшие роли, затем по порядку должностей. */
export function nodeRoles(node: StructureNode): Map<string, NodeRole> {
  const found = new Map<string, NodeRole>()
  for (const position of positionsOf(node))
    for (const [number, roles] of position.roles) {
      const role = seniorRole(roles)!
      const executes = roles.includes('executor')
      const seen = found.get(number)
      if (!seen) {
        found.set(number, { role, executes, holders: [position] })
        continue
      }
      seen.executes ||= executes
      const order = MODEL_ROLES.indexOf(role) - MODEL_ROLES.indexOf(seen.role)
      if (order < 0) Object.assign(seen, { role, holders: [position] })
      else if (order === 0) seen.holders.push(position)
    }
  return new Map(
    [...found].sort((a, b) => MODEL_ROLES.indexOf(a[1].role) - MODEL_ROLES.indexOf(b[1].role)),
  )
}

// ---------- раскрытие ----------

export interface VisibleNode {
  node: StructureNode
  depth: number
  /** подчинённые показаны; у должности — false */
  open: boolean
}

const RANK: Record<StructureLevel, number> = { block: 0, direction: 1, position: 2 }

/** Узел раскрыт: сам или по уровню; группа «Не сопоставлены» — на уровне «Должность». */
const isOpen = (
  node: StructureNode,
  level: StructureLevel,
  toggled: ReadonlyMap<string, boolean>,
): boolean =>
  node.children.length > 0 &&
  (toggled.get(node.id) ?? (node.unmatched ? level === 'position' : RANK[node.level] < RANK[level]))

/** Узлы сверху вниз; `toggled` — раскрытые и свёрнутые нажатием. */
export function visibleNodes(
  nodes: readonly StructureNode[],
  level: StructureLevel,
  toggled: ReadonlyMap<string, boolean>,
  depth = 0,
): VisibleNode[] {
  return nodes.flatMap((node) => {
    const open = isOpen(node, level, toggled)
    return [
      { node, depth, open },
      ...(open ? visibleNodes(node.children, level, toggled, depth + 1) : []),
    ]
  })
}

// ---------- подписи ----------

/** Кто на должности: «Фамилия И.О.», «Фамилия И.О. и ещё 2», «Вакансия». */
export function personText(position: StructurePosition): string {
  if (position.unmatched) return position.key === null ? 'Указан текстом' : 'Нет в оргструктуре'
  const [first, ...rest] = position.employees
  if (!first) return 'Вакансия'
  return rest.length > 0 ? `${shortFio(first)} и ещё ${rest.length}` : shortFio(first)
}

/** «владеет 5 · исполняет 2»: процесс — один раз, под старшей ролью; нулей нет. */
export function rolesText(roles: Iterable<ModelRole>, separator = ' · '): string {
  const count = new Map<ModelRole, number>()
  for (const role of roles) count.set(role, (count.get(role) ?? 0) + 1)
  return MODEL_ROLES.filter((role) => count.has(role))
    .map((role) => `${ROLE_WORDS[role].verb} ${count.get(role)}`)
    .join(separator)
}

// ---------- паспорт должности ----------

const WINDOW_ROLE: Record<ModelRole, PositionProcess['role']> = {
  owner: 'process_owner',
  executor: 'process_executor',
  participant: 'process_participant',
  informed: 'process_informed',
}

/**
 * Процессы должности по ролям из карточки процесса — той же функцией, что в окне должности. Окно
 * добавляет роли функциональной матрицы, поэтому процессов в нём бывает больше.
 */
export const positionGroups = (
  position: Pick<StructurePosition, 'roles'>,
  index: ReadonlyMap<string, ProcessNode>,
): OwnerProcesses =>
  positionProcessGroups(
    [...position.roles].map(([number, own]) => {
      const roles = own.map((role) => WINDOW_ROLE[role])
      const process = index.get(number)
      return {
        number,
        name: process?.name ?? null,
        map_code: process?.map_code ?? null,
        role: roles[0],
        roles,
      }
    }),
  )

export interface PositionGate {
  gate: Gate
  items: GateItem[]
}

/**
 * Гейты, на которые должность влияет: обязательные в сценарии документы готовят процессы, которыми она
 * владеет или которые исполняет. «Участвует» и «информируется» — не влияние (ADR-48).
 */
export function positionGates(
  position: Pick<StructurePosition, 'roles'>,
  gates: readonly Gate[],
  states: ReadonlyMap<number, GateState>,
): PositionGate[] {
  const acts = (number: string) =>
    position.roles.get(number)?.some((role) => role === 'owner' || role === 'executor')
  return gates.flatMap((gate) => {
    const items = (states.get(gate.id)?.required ?? []).filter(
      (item) => item.source !== null && acts(item.source.number),
    )
    return items.length > 0 ? [{ gate, items }] : []
  })
}
