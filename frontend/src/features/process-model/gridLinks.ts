import type { Flow } from '../../api/processModel'
import { FS, textWidth } from '../orgchart/text'
import { conditionGroups, groupText, type ConditionLookup } from './conditions'
import type { ModelEdge } from './graph'
import type { PlacedRow, StageCard } from './gridLayout'
import type { RouteCard, RouteLink } from './gridRoutes'
import { ownerRelation } from './highlight'

/**
 * Связи вида «Этапы и гейты» (спринт 59, ADR-47): стрелки графа, оба конца которых стоят в сетке.
 * Цвет — по владельцам источника и приёмника, у условной — метка. Тексты условий — только на экране.
 */

export interface GridLink extends RouteLink {
  /** id стрелки графа: по нему — сценарий и подсветка. В разрезе «По структуре» линий у неё несколько */
  edge: string
  /** номера процессов */
  from: string
  to: string
  /** передача другому владельцу — тёмная; один владелец или владелец не указан — серая */
  transfer: boolean
  /** короткая метка условия и полный текст для подсказки */
  condition: { short: string; full: string } | null
}

/** Карточки раскладки со сквозным номером линии — вход прокладки. */
export function routeCards(rows: readonly PlacedRow<StageCard>[]): RouteCard[] {
  let base = 0
  return rows.flatMap((row) => {
    const own = row.cards.map((c) => ({
      id: c.item.id,
      from: c.from,
      to: c.to,
      line: base + c.line,
    }))
    base += row.lines
    return own
  })
}

/**
 * Карточки источника и приёмника, ближайшие по ходу проекта: идут одновременно, затем — приёмник
 * после источника, чем раньше, тем ближе; назад — только если иначе нельзя. Равные — первые.
 */
export function nearestPair<T extends { from: number; to: number }>(
  sources: readonly T[],
  targets: readonly T[],
): [T, T] | null {
  let best: [T, T] | null = null
  let least = Infinity
  for (const s of sources)
    for (const t of targets) {
      const far = t.from > s.to ? t.from - s.to : t.to < s.from ? 1000 + s.from - t.to : 0
      if (far < least) {
        least = far
        best = [s, t]
      }
    }
  return best
}

const TAG_MAX = 16
const TAG_PAD = 5
export const TAG_HEIGHT = 14

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Условия связей стрелки: «если Проектное» и полный текст; без условий — null. */
export function linkCondition(
  flows: readonly Pick<Flow, 'condition_value_ids'>[],
  lookup: ConditionLookup,
  max = TAG_MAX,
): GridLink['condition'] {
  const own = flows
    .map((f) => conditionGroups(f.condition_value_ids ?? [], lookup))
    .filter((groups) => groups.length > 0)
  if (own.length === 0) return null
  const texts = [...new Set(own.map((groups) => groups.map(groupText).join('; ')))]
  const first = own[0][0].values.map((v) => v.name).join(', ')
  const more = texts.length > 1 || own[0].length > 1
  return {
    short: `если ${cut(first, max)}${more ? ' и др.' : ''}`,
    full: [
      `Связь действует при условии — ${texts.join('; или ')}`,
      own.length < flows.length ? `С условием — ${own.length} из ${flows.length} связей` : null,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

type Edge = Pick<ModelEdge, 'id' | 'source' | 'target' | 'flowIds'>

/** Карточки процессов: номер → карточки в порядке строк. */
function byProcess(cards: readonly StageCard[]): Map<string, StageCard[]> {
  const out = new Map<string, StageCard[]>()
  for (const card of cards) {
    const own = out.get(card.process.number)
    if (own) own.push(card)
    else out.set(card.process.number, [card])
  }
  return out
}

function linkOf(
  id: string,
  edge: Edge,
  [source, target]: readonly [StageCard, StageCard],
  condition: GridLink['condition'],
): GridLink {
  const transfer = ownerRelation(source.process, target.process) === 'transfer'
  return {
    id,
    edge: edge.id,
    from: edge.source,
    to: edge.target,
    source: source.id,
    target: target.id,
    net: `${source.id}|${transfer}`,
    transfer,
    condition,
    ...(condition
      ? {
          tag: {
            w: Math.ceil(textWidth(condition.short, FS.label)) + 2 * TAG_PAD,
            h: TAG_HEIGHT,
          },
        }
      : {}),
  }
}

const conditionOf = (
  edge: Edge,
  flows: ReadonlyMap<number, Flow>,
  lookup: ConditionLookup,
  max?: number,
): GridLink['condition'] =>
  linkCondition(
    edge.flowIds.flatMap((id) => flows.get(id) ?? []),
    lookup,
    max,
  )

/** Линии сетки: одна на пару процессов, как стрелка графа; конца нет в сетке — линии нет. */
export function gridLinks(
  rows: readonly PlacedRow<StageCard>[],
  edges: readonly Edge[],
  flows: readonly Flow[],
  lookup: ConditionLookup,
  /** знаков в метке условия: в PDF — все */
  tagMax?: number,
): GridLink[] {
  const cards = byProcess(rows.flatMap((r) => r.cards.map((c) => c.item)))
  const byId = new Map(flows.map((f) => [f.id, f]))
  return edges.flatMap((edge) => {
    const pair = nearestPair(cards.get(edge.source) ?? [], cards.get(edge.target) ?? [])
    return pair ? [linkOf(edge.id, edge, pair, conditionOf(edge, byId, lookup, tagMax))] : []
  })
}

/**
 * Линии разреза «По структуре» (спринт 60, ADR-48): только у выбранного процесса — от каждой строки с
 * исполнителем источника к каждой строке с исполнителем приёмника; исполнителя нет — от строки «Без
 * исполнителя». Строка — один конец, сколько бы исполнителей в ней ни было; из повторов — ближайшие.
 */
export function structureLinks(
  rows: readonly PlacedRow<StageCard>[],
  edges: readonly Edge[],
  flows: readonly Flow[],
  lookup: ConditionLookup,
  selected: string | null,
): GridLink[] {
  const own = edges.filter((e) => e.source === selected || e.target === selected)
  if (own.length === 0) return []
  const byRow = rows.map((r) =>
    byProcess(r.cards.flatMap((c) => (c.item.executes ? [c.item] : []))),
  )
  const byId = new Map(flows.map((f) => [f.id, f]))
  return own.flatMap((edge) => {
    const condition = conditionOf(edge, byId, lookup)
    const ends = (number: string) =>
      byRow.flatMap((row) => (row.has(number) ? [row.get(number)!] : []))
    return ends(edge.source).flatMap((sources) =>
      ends(edge.target).map((targets) => {
        const pair = nearestPair(sources, targets)!
        return linkOf(`${pair[0].id}>${pair[1].id}`, edge, pair, condition)
      }),
    )
  })
}
