import type { ProcessRoles } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { withoutExecutor } from './checks'
import {
  cardId,
  stageCards,
  type GridRowInput,
  type StageCard,
  type StageGridInput,
  type StageGridModel,
} from './gridLayout'
import {
  MODEL_ROLES,
  nodeRoles,
  personText,
  positionsOf,
  ROLE_WORDS,
  rolesText,
  visibleNodes,
  type NodeRole,
  type StructureLevel,
  type StructureNode,
  type StructurePosition,
} from './structure'

/** Строки сетки «Этапы и гейты» по управленческой структуре (спринт 60, ADR-48). Чистые функции. */

export interface StructureRow extends GridRowInput<StageCard> {
  title: string
  depth: number
  /** должность, если строка — должность или владелец-текст */
  position: StructurePosition | null
  /** «Фамилия И.О.», «Вакансия», «Нет в оргструктуре»; у узла — null */
  person: string | null
  /** у узла — раскрыт ли; у должности и «Без исполнителя» раскрывать нечего — null */
  open: boolean | null
  /** «владеет 5 · исполняет 2»; у раскрытого узла — пусто: карточки у подчинённых */
  caption: string
  /** подпись без сценария: по ней отводится место, чтобы сценарий не менял высоту строки */
  base: string
  /** узлы над строкой сверху вниз: одноимённые направления и должности различает только путь */
  path: string[]
  /** ключи должностей свёрнутого узла: по ним отмечается узел выбранной должности */
  holds: ReadonlySet<string>
  /** процессов в строке — в том числе без этапа */
  count: number
}

export const NO_EXECUTOR = 'Без исполнителя'
export const NO_EXECUTOR_KEY = 'no-executor'

export interface StructureGridInput extends Omit<StageGridInput, 'owners'> {
  /** `buildStructure` по всему перечню; `processes` здесь — уже без скрытых сценарием */
  nodes: readonly StructureNode[]
  processRoles: readonly ProcessRoles[]
  level: StructureLevel
  toggled: ReadonlyMap<string, boolean>
  /** показать строки без ролей */
  empty: boolean
  /** не действуют в выбранном сценарии */
  inactive: ReadonlySet<string>
  /** скрыты «Скрыть неактивные»: карточек у них нет, но «Без исполнителя» их считает */
  concealed?: readonly ProcessNode[]
}

export interface StructureGridModel extends StageGridModel<StructureRow> {
  /** строк без ролей на этом уровне: столько добавит флажок «Показывать строки без ролей» */
  hidden: Record<StructureLevel, number>
}

const NO_KEYS: ReadonlySet<string> = new Set()
const BELOW = 'вместе с подчинёнными'

function roleFact(node: StructureNode, number: string, { role, holders }: NodeRole): string {
  if (node.position)
    return `Роль: ${node.position.roles
      .get(number)!
      .map((r) => ROLE_WORDS[r].verb)
      .join(', ')}`
  const [first, ...rest] = holders
  return `Роль: ${ROLE_WORDS[role].verb} — ${
    rest.length > 0
      ? `подчинённые: ${first.name} и ещё ${rest.length}`
      : `подчинённая должность: ${first.name}`
  }`
}

export function buildStructureGrid(input: StructureGridInput): StructureGridModel {
  const { columns, cardsOf } = stageCards(input)
  const cards = new Map(input.processes.map((p) => [p.number, cardsOf(p)]))
  const shown = visibleNodes(input.nodes, input.level, input.toggled)
  const order = new Map(input.processes.map((p, i) => [p.number, i]))
  const rows: StructureRow[] = []
  const hidden = { block: 0, direction: 0, position: 0 }
  const path: string[] = []
  for (const { node, depth, open } of shown) {
    path.length = depth
    path.push(node.name)
    const all = [...nodeRoles(node)]
    if (all.length === 0) hidden[node.level]++
    // процессы, скрытые «Скрыть неактивные», строку не держат — как строку владельца
    // порядок — старшая роль, затем перечень
    const own = all
      .filter(([number]) => cards.has(number))
      .sort(
        ([a, x], [b, y]) =>
          MODEL_ROLES.indexOf(x.role) - MODEL_ROLES.indexOf(y.role) ||
          order.get(a)! - order.get(b)!,
      )
    if (own.length === 0 && !(input.empty && all.length === 0)) continue
    const active = own.filter(([number]) => !input.inactive.has(number))
    const text = (list: typeof all) => rolesText(list.map(([, r]) => r.role))
    const suffix = node.position ? '' : ` · ${BELOW}`
    rows.push({
      key: node.id,
      title: node.name,
      depth,
      position: node.position,
      person: node.position ? personText(node.position) : null,
      open: node.position ? null : open,
      caption:
        open || all.length === 0
          ? ''
          : active.length > 0
            ? `${text(active)}${suffix}`
            : 'не действует',
      base: open || all.length === 0 ? '' : `${text(all)}${suffix}`,
      path: path.slice(0, -1),
      holds:
        open || node.position
          ? NO_KEYS
          : new Set(positionsOf(node).flatMap((p) => (p.unmatched ? [] : (p.key ?? [])))),
      count: own.length,
      items: open
        ? []
        : own.flatMap(([number, found]) =>
            cards.get(number)!.map((card) => ({
              ...card,
              id: cardId(node.id, card),
              role: found.role,
              below: node.position === null,
              roleFact: roleFact(node, number, found),
              executes: found.executes,
            })),
          ),
    })
  }
  const orphans = withoutExecutor(input.processes, input.processRoles)
  const concealed = withoutExecutor(input.concealed ?? [], input.processRoles)
  const total = orphans.length + concealed.length
  if (total > 0) {
    const unstaged = (list: readonly ProcessNode[]) =>
      list.filter((p) => cardsOf(p).length === 0).length
    // владелец исполнителем не считается, недействующие в сценарии — в числе, как в «Проверке модели»
    const off = orphans.filter((p) => input.inactive.has(p.number)).length
    const caption = (stopped: string | null, empty: number) =>
      [stopped, empty > 0 ? `без этапа ${empty}` : null].filter(Boolean).join(' · ')
    rows.push({
      key: NO_EXECUTOR_KEY,
      title: NO_EXECUTOR,
      depth: 0,
      position: null,
      person: null,
      open: null,
      caption: caption(
        concealed.length > 0
          ? `из них скрыто сценарием ${concealed.length}`
          : off > 0
            ? `из них не действуют ${off}`
            : null,
        unstaged(orphans),
      ),
      // самая длинная подпись: ни сценарий, ни «Скрыть неактивные» высоту строки не меняют
      base: caption(`из них скрыто сценарием ${total}`, unstaged(orphans) + unstaged(concealed)),
      path: [],
      holds: NO_KEYS,
      count: total,
      items: orphans.flatMap((p) =>
        cards.get(p.number)!.map((card) => ({
          ...card,
          id: cardId(NO_EXECUTOR_KEY, card),
          role: null,
          roleFact: 'Исполнитель не указан',
          executes: true,
        })),
      ),
    })
  }
  return {
    columns,
    rows,
    unstaged: input.processes.filter(
      (p: ProcessNode) => p.number.includes('.') && cards.get(p.number)!.length === 0,
    ),
    hidden,
  }
}

/**
 * Подпись строки по карточкам одного этапа (список телефона): недействующие не считаются; у «Без
 * исполнителя» они — в числе, как на сетке.
 */
export function stageCaption(
  row: StructureRow,
  cards: readonly StageCard[],
  inactive: ReadonlySet<string>,
): string {
  const active = cards.filter((c) => !inactive.has(c.process.number))
  if (row.key === NO_EXECUTOR_KEY) {
    const off = cards.length - active.length
    return off > 0 ? `из них не действуют ${off}` : ''
  }
  if (cards.length === 0) return ''
  if (active.length === 0) return 'не действует'
  const text = rolesText(active.flatMap((c) => c.role ?? []))
  return row.position ? text : `${text} · ${BELOW}`
}

/** Строка словами: «Должность — Фамилия И.О.». */
export const structureRowText = (row: Pick<StructureRow, 'title' | 'person'>): string =>
  [row.title, row.person].filter(Boolean).join(' — ')
