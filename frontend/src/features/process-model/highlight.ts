import type { ProcessNode } from '../../api/processes'
import { segments } from '../processes/model'
import {
  positionProcessGroups,
  type OwnerProcesses,
  type OwnerRole,
} from '../structure/positionProcesses'
import type { ModelGraph, ModelOutputItem } from './graph'
import { traceFrom, type ModelActive, type TraceDepth, type TraceDirection } from './trace'

/**
 * Подсветка схемы процессной модели (спринт 37, ADR-27; схема по связям — спринт 42, ADR-31):
 * активные узлы и стрелки по «Направлению», подразделению, владельцу, контрольной точке,
 * неиспользуемым выходам (спринт 43) или трассировке, строки списка «Не связаны» по владельцу,
 * точке и неиспользуемым выходам, списки значений для выбора и
 * процессы владельца. Чистые функции; раскладку не меняют. Тексты владельцев могут содержать ФИО
 * (ADR-12): в адрес страницы, localStorage и консоль не попадают.
 */

/**
 * Владелец процесса: должность (`owner_key`; ключ — любой из ключей слитой должности) или
 * текст поля «Владелец», когда должность не указана (`text` сравнивается через `textKey`).
 */
export type OwnerRef = { kind: 'position'; key: string } | { kind: 'text'; text: string }
export type TextOwnerRef = Extract<OwnerRef, { kind: 'text' }>

/**
 * Подсветка — одна одновременно. `start` — номер узла схемы (см. `nodeOf`). `owner` — по полю
 * «Владелец» перечня; `processes` — явный набор номеров процессов (процессы владельца из панели
 * владельца: с ролями функциональной матрицы и участием).
 */
export type Highlight =
  | { kind: 'direction'; value: string }
  /** ответственное подразделение или бизнес-подразделение */
  | { kind: 'unit'; value: string }
  | { kind: 'owner'; owner: OwnerRef }
  | { kind: 'processes'; numbers: ReadonlySet<string> }
  /**
   * Контрольная точка (спринт 38, ADR-28): `numbers` — процессы с этой точкой
   * (`pointProcessNumbers`); узел активен, если точка стоит у его процесса
   */
  | { kind: 'point'; id: number; numbers: ReadonlySet<string> }
  /**
   * Неиспользуемые выходы (спринт 43, ADR-33): `numbers` — процессы, у которых есть выход без
   * передач (`unusedNumbers`); в адрес страницы не пишется
   */
  | { kind: 'unused'; numbers: ReadonlySet<string> }
  | { kind: 'trace'; start: string; direction: TraceDirection; depth: TraceDepth }

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * Текст поля без пометок заказчика «[уточнить…]», «[разрыв…]», «[расхождение…]» (как их
 * выделяет `segments` карты), пробелы схлопнуты; поле из одной пометки остаётся как есть.
 */
export function cleanText(text: string | null | undefined): string {
  if (!text) return ''
  const plain = segments(text)
    .filter((s) => !s.flag)
    .map((s) => s.text)
    .join(' ')
  return collapse(plain) || collapse(text)
}

/** Ключ сравнения свободных текстов: `cleanText` без учёта регистра. Пусто — значения нет. */
export const textKey = (text: string | null | undefined): string => cleanText(text).toLowerCase()

const ownerMeta = (p: ProcessNode) => p.roles_meta.find((m) => m.role === 'owner')

/** Все ключи должности владельца (со слитыми), по возрастанию; должность не указана — пусто. */
function ownerKeys(p: ProcessNode): string[] {
  if (!p.owner_key) return []
  return [...new Set([p.owner_key, ...(ownerMeta(p)?.keys ?? [])])].sort()
}

/**
 * Владелец процесса: должность, если указан `owner_key` (ключ — наименьший из ключей слитой
 * должности: у слитых должностей он один), иначе текст поля «Владелец»; поле пусто — null.
 */
export function ownerOf(p: ProcessNode): OwnerRef | null {
  const keys = ownerKeys(p)
  if (keys.length > 0) return { kind: 'position', key: keys[0] }
  const text = textKey(p.owner)
  return text ? { kind: 'text', text } : null
}

/** Процесс принадлежит владельцу: должность — по любому из её слитых ключей, текст — по ключу сравнения. */
export function isOwnedBy(p: ProcessNode, owner: OwnerRef): boolean {
  if (owner.kind === 'position') return ownerKeys(p).includes(owner.key)
  const text = textKey(owner.text)
  return !p.owner_key && text !== '' && textKey(p.owner) === text
}

/**
 * Владельцы двух процессов (спринт 59): `same` — один и тот же (слитые должности — один владелец),
 * `transfer` — разные, `unknown` — у одного из процессов владелец не указан.
 */
export function ownerRelation(a: ProcessNode, b: ProcessNode): 'same' | 'transfer' | 'unknown' {
  const owner = ownerOf(a)
  if (!owner || !ownerOf(b)) return 'unknown'
  return isOwnedBy(b, owner) ? 'same' : 'transfer'
}

/** Процесс сам отвечает условию подсветки. */
export function matches(p: ProcessNode, highlight: Exclude<Highlight, { kind: 'trace' }>): boolean {
  switch (highlight.kind) {
    case 'direction': {
      const value = textKey(highlight.value)
      return value !== '' && textKey(p.direction) === value
    }
    case 'unit': {
      const value = textKey(highlight.value)
      return (
        value !== '' &&
        (textKey(p.responsible_unit) === value || textKey(p.business_unit) === value)
      )
    }
    case 'owner':
      return isOwnedBy(p, highlight.owner)
    case 'processes':
    case 'point':
    case 'unused':
      return highlight.numbers.has(p.number)
  }
}

/**
 * Активные узлы и стрелки схемы. Узел активен, если условию отвечает его процесс (подпроцессы —
 * свои узлы или строки списка «Не связаны», к предку не поднимаются); стрелка — если активны оба
 * её конца; при трассировке — узлы и стрелки цепочки (`traceFrom`). Без подсветки — null: ничего
 * не приглушается.
 */
export function highlightOf(
  graph: Pick<ModelGraph, 'nodes' | 'edges'>,
  highlight: Highlight | null,
): ModelActive | null {
  if (!highlight) return null
  if (highlight.kind === 'trace') return traceFrom(graph, highlight.start, highlight)
  const nodes = new Set(
    graph.nodes.filter((n) => matches(n.process, highlight)).map((n) => n.number),
  )
  const edges = new Set(
    graph.edges.filter((e) => nodes.has(e.source) && nodes.has(e.target)).map((e) => e.id),
  )
  return { nodes, edges }
}

/**
 * Строки списка «Не связаны», отмеченные подсветкой: по владельцу (поле перечня или процессы из
 * карточки должности), контрольной точке и неиспользуемым выходам — процессы списка, которые ей
 * отвечают; остальные строки приглушаются. «Направление», подразделение и трассировка строки не
 * отмечают — null.
 */
export function unlinkedHighlight(
  unlinked: readonly ProcessNode[],
  highlight: Highlight | null,
): Set<string> | null {
  if (
    !highlight ||
    (highlight.kind !== 'owner' &&
      highlight.kind !== 'processes' &&
      highlight.kind !== 'point' &&
      highlight.kind !== 'unused')
  )
    return null
  return new Set(unlinked.filter((p) => matches(p, highlight)).map((p) => p.number))
}

/**
 * Процессы с неиспользуемыми выходами (спринт 43) — для подсветки «Неиспользуемые выходы»: по
 * выходам процессов (`outputItems`), узлы схемы и строки списка «Не связаны».
 */
export function unusedNumbers(items: ReadonlyMap<string, readonly ModelOutputItem[]>): Set<string> {
  const out = new Set<string>()
  for (const [number, list] of items) if (list.some((o) => !o.used)) out.add(number)
  return out
}

// ---------- списки выбора ----------

/** Значение списка «Направление» или «Подразделение». */
export interface ValueOption {
  /** ключ сравнения (`textKey`) — значение для `Highlight` */
  value: string
  label: string
  /** процессов с этим значением */
  count: number
}

export interface OwnerOption {
  owner: OwnerRef
  /** название должности или текст поля «Владелец» без пометок */
  label: string
  /** процессов, где он владелец */
  count: number
  /** все ключи слитой должности; у владельца-текста — пусто */
  keys: string[]
}

export interface HighlightOptions {
  directions: ValueOption[]
  /** ответственные и бизнес-подразделения одним списком; процесс считается один раз */
  units: ValueOption[]
  /** должности и тексты: у должности и текста подписи могут совпадать — различать по `owner.kind` */
  owners: OwnerOption[]
}

const collator = new Intl.Collator('ru')

/** Процессы перечня без типов (уровень 2 и глубже) — узлы схемы и строки списка «Не связаны». */
function processesOf(tree: readonly ProcessNode[]): ProcessNode[] {
  const walk = (nodes: readonly ProcessNode[]): ProcessNode[] =>
    nodes.flatMap((p) => [p, ...walk(p.children)])
  return tree.flatMap((type) => walk(type.children))
}

interface Tally {
  count: number
  /** варианты написания → число процессов */
  labels: Map<string, number>
}

const newTally = (): Tally => ({ count: 0, labels: new Map() })

function tally(group: Tally, label: string): void {
  group.count += 1
  group.labels.set(label, (group.labels.get(label) ?? 0) + 1)
}

/** Подпись группы: самое частое написание; при равенстве — первое по порядку символов. */
const labelOf = (group: Tally): string =>
  [...group.labels].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0]

function valueOptions(
  processes: readonly ProcessNode[],
  pick: (p: ProcessNode) => Array<string | null>,
): ValueOption[] {
  const groups = new Map<string, Tally>()
  for (const p of processes) {
    const seen = new Set<string>()
    for (const raw of pick(p)) {
      const key = textKey(raw)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const group = groups.get(key) ?? newTally()
      groups.set(key, group)
      tally(group, cleanText(raw))
    }
  }
  return [...groups]
    .map(([value, group]) => ({ value, label: labelOf(group), count: group.count }))
    .sort((a, b) => collator.compare(a.label, b.label) || (a.value < b.value ? -1 : 1))
}

/**
 * Списки «Направление», «Подразделение» и «Владелец» по всему перечню (без типов): разные
 * значения с числом процессов, по алфавиту. Значения сравниваются без регистра, лишних пробелов
 * и пометок заказчика.
 */
export function highlightOptions(tree: readonly ProcessNode[]): HighlightOptions {
  const processes = processesOf(tree)
  const owners = new Map<string, Tally & { owner: OwnerRef; keys: Set<string> }>()
  for (const p of processes) {
    const owner = ownerOf(p)
    if (!owner) continue
    const position = owner.kind === 'position'
    const id = position ? `position:${owner.key}` : `text:${owner.text}`
    const group = owners.get(id) ?? { ...newTally(), owner, keys: new Set<string>() }
    owners.set(id, group)
    for (const key of ownerKeys(p)) group.keys.add(key)
    tally(group, position ? ownerMeta(p)?.position?.trim() || owner.key : cleanText(p.owner))
  }
  return {
    directions: valueOptions(processes, (p) => [p.direction]),
    units: valueOptions(processes, (p) => [p.responsible_unit, p.business_unit]),
    owners: [...owners]
      .map(([id, group]) => ({ id, group, label: labelOf(group) }))
      .sort((a, b) => collator.compare(a.label, b.label) || (a.id < b.id ? -1 : 1))
      .map(({ group, label }) => ({
        owner: group.owner,
        label,
        count: group.count,
        keys: [...group.keys].sort(),
      })),
  }
}

/** Строка списка для владельца: должность — по любому из слитых ключей, текст — по ключу сравнения. */
export function ownerOptionOf(
  options: readonly OwnerOption[],
  owner: OwnerRef,
): OwnerOption | undefined {
  return options.find((o) =>
    owner.kind === 'position'
      ? o.keys.includes(owner.key)
      : o.owner.kind === 'text' && o.owner.text === textKey(owner.text),
  )
}

// ---------- процессы владельца ----------

/** Что подсвечивать у владельца: только «Отвечает за результат» или все его процессы. */
export type OwnerScope = 'result' | 'all'

/** Номера процессов владельца для подсветки (`Highlight` вида `processes`). */
export function ownerScopeNumbers(groups: OwnerProcesses, scope: OwnerScope): Set<string> {
  const items = scope === 'all' ? Object.values(groups).flat() : groups.result
  return new Set(items.map((item) => item.number))
}

/**
 * Выбор «Отвечает за результат» не действует: таких процессов у владельца нет, а другие роли есть —
 * подсвечиваются все его процессы.
 */
export const ownerScopeForced = (groups: OwnerProcesses): boolean =>
  groups.result.length === 0 && Object.values(groups).some((items) => items.length > 0)

/** Что подсвечивается на деле: выбор пользователя, кроме случая `ownerScopeForced`. */
export const effectiveOwnerScope = (groups: OwnerProcesses, scope: OwnerScope): OwnerScope =>
  ownerScopeForced(groups) ? 'all' : scope

/**
 * Процессы владельца, записанного текстом, по перечню (без типов): «отвечает за результат» —
 * поле «Владелец», «менеджер и методолог» — поля «Менеджер» и «Методолог». Поле сравнивается как текст,
 * только когда его должность не указана (`*_key`). Для владельца-должности список — из карточки
 * должности (`positionProcessGroups`): в нём есть и роли функциональной матрицы.
 */
export function ownerProcesses(tree: readonly ProcessNode[], owner: TextOwnerRef): OwnerProcesses {
  const text = textKey(owner.text)
  const same = (value: string | null, key: string | null | undefined) =>
    !key && text !== '' && textKey(value) === text
  return positionProcessGroups(
    processesOf(tree).flatMap((p) => {
      const roles: OwnerRole[] = []
      if (same(p.owner, p.owner_key)) roles.push('process_owner')
      if (same(p.manager, p.manager_key)) roles.push('process_manager')
      if (same(p.methodologist, p.methodologist_key)) roles.push('process_methodologist')
      return roles.length > 0
        ? [{ number: p.number, name: p.name, map_code: p.map_code, role: roles[0], roles }]
        : []
    }),
  )
}
