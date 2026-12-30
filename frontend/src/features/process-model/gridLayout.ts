import type { Gate, ProcessStages, Stage } from '../../api/processModel'
import type { ProcessNode, ProcessOwners } from '../../api/processes'
import { conditionGroups, groupText, type ConditionLookup } from './conditions'
import { cleanText, ownerOf } from './highlight'
import { spansOf, stageLookup, type Span } from './stages'
import type { ModelRole } from './structure'
import type { StructureRow } from './structureGrid'

/**
 * Вид «Этапы и гейты» процессной модели (спринт 58, ADR-47): раскладка карточек по строкам и
 * линиям и сборка строк-владельцев. Чистые функции, координаты — в столбцах и линиях: размеры в
 * пикселях задаёт CSS.
 */

// ---------- раскладка ----------

/** Интервал в столбцах сетки: с `from` по `to` включительно, от 0. */
export interface GridSpan {
  from: number
  to: number
}

/** Строка на входе раскладки: чем бы она ни была (владелец, должность). */
export interface GridRowInput<T extends GridSpan> {
  key: string
  items: readonly T[]
}

/** Место карточки: строка сетки, линия внутри строки, столбцы. */
export interface PlacedCard<T extends GridSpan> extends GridSpan {
  item: T
  row: number
  line: number
}

export interface PlacedRow<T extends GridSpan> {
  key: string
  /** линий в строке; у пустой строки — 0 */
  lines: number
  /** по началу интервала, при равном начале — в порядке входа */
  cards: PlacedCard<T>[]
}

/**
 * Раскладка: порядок строк — как на входе; карточка встаёт на первую линию строки, свободную с её
 * первого столбца. Карточки одной линии не пересекаются, линий — наименьшее возможное число.
 */
export function layoutGrid<T extends GridSpan>(rows: readonly GridRowInput<T>[]): PlacedRow<T>[] {
  return rows.map(({ key, items }, row) => {
    /** последний занятый столбец каждой линии */
    const ends: number[] = []
    const cards = [...items]
      .sort((a, b) => a.from - b.from)
      .map((item) => {
        const free = ends.findIndex((end) => end < item.from)
        const line = free >= 0 ? free : ends.length
        ends[line] = item.to
        return { item, row, line, from: item.from, to: item.to }
      })
    return { key, lines: ends.length, cards }
  })
}

// ---------- содержимое сетки ----------

/** Карточка: один интервал процесса. */
export interface StageCard extends GridSpan {
  /** ключ карточки: строка, номер процесса и номер повтора */
  id: string
  process: ProcessNode
  span: Span
  /** гейты, которым процесс даёт артефакты, — у ближайшего к гейту повтора */
  gates: Gate[]
  /** условия процесса словами; нет — действует всегда */
  conditions: string | null
  /** старшая роль строки в процессе — только «По структуре» (спринт 60); null — «Без исполнителя» */
  role?: ModelRole | null
  /** роль принадлежит подчинённой должности: строка свёрнута */
  below?: boolean
  /** роль словами — в подсказке и доступном имени */
  roleFact?: string
  /** от карточки и к ней идут линии: в строке есть исполнитель или исполнителя нет ни у кого */
  executes?: boolean
}

export interface StageColumn {
  stage: Stage
  /** гейт на правой границе этапа: у этапа он один или его нет */
  gate: Gate | null
}

export interface OwnerRow extends GridRowInput<StageCard> {
  /** должность или текст поля «Владелец»; null — «Без владельца» */
  title: string | null
  /** «Департамент · Блок» — когда такое же название должности есть у другой строки */
  unit: string | null
  /** «Фамилия И.О.» или «вакансия»; у владельца-текста — нет */
  person: string | null
  /** должности нет в последней загрузке оргструктуры */
  missing: boolean
  /** процессов в строке (карточек может быть больше: повторы) */
  processes: number
}

export interface StageGridModel<Row = OwnerRow | StructureRow> {
  columns: StageColumn[]
  rows: Row[]
  /** процессы без этапа, в порядке перечня */
  unstaged: ProcessNode[]
}

export interface StageGridInput {
  /** перечень в порядке отображения; типы процессов (номер без точки) пропускаются */
  processes: readonly ProcessNode[]
  stages: readonly Stage[]
  gates: readonly Gate[]
  processStages: readonly ProcessStages[]
  /** условия процессов: номер → id значений */
  conditions: ReadonlyMap<string, readonly number[]>
  lookup: ConditionLookup
  /** строки `GET /processes/owners` — порядок оргструктуры */
  owners: ProcessOwners['rows']
}

/** Место строки: должности оргструктуры, должности вне её, владельцы-тексты, «Без владельца». */
const GROUP = { position: 0, missing: 1, text: 2, none: 3 } as const

/** «Должность — Фамилия И.О.» → «Фамилия И.О.»; человека в тексте нет — null. */
const personOf = (text: string, position: string): string | null =>
  text.startsWith(`${position} — `) ? text.slice(position.length + 3) : null

/**
 * Гейты процесса у его повторов: гейт относится к последнему повтору, начавшемуся не позже этапа
 * гейта; все повторы позже — к первому. Так отметка не теряется и не повторяется.
 */
function gatesOfSpan(
  spans: readonly Span[],
  at: number,
  gates: readonly Gate[],
  byId: ReadonlyMap<number, number>,
) {
  return gates.filter((gate) => {
    const stage = byId.get(gate.stage_id) ?? 0
    const last = spans.filter((s) => s.from.number <= stage).length - 1
    return Math.max(0, last) === at
  })
}

/** Столбцы сетки и карточки процессов без строки: общие для обоих разрезов. */
export function stageCards(input: Omit<StageGridInput, 'processes' | 'owners'>): {
  columns: StageColumn[]
  /** карточки процесса по повторам; без этапа — пусто */
  cardsOf: (process: ProcessNode) => Omit<StageCard, 'id'>[]
} {
  const stages = [...input.stages].sort((a, b) => a.number - b.number)
  const lookup = stageLookup(stages)
  const columnOf = new Map(stages.map((s, i) => [s.id, i]))
  const numbers = new Map(stages.map((s) => [s.id, s.number]))
  // гейт исчезнувшего этапа ставить некуда
  const gates = input.gates
    .filter((g) => numbers.has(g.stage_id))
    .sort((a, b) => numbers.get(a.stage_id)! - numbers.get(b.stage_id)!)
  const intervals = new Map(
    input.processStages.filter((p) => !p.process_missing).map((p) => [p.process_number, p]),
  )
  return {
    columns: stages.map((stage) => ({
      stage,
      gate: gates.find((g) => g.stage_id === stage.id) ?? null,
    })),
    cardsOf: (process) => {
      const spans = spansOf(intervals.get(process.number)?.intervals ?? [], lookup)
      if (spans.length === 0) return []
      const own = gates.filter((g) =>
        g.artifacts.some((a) => a.source_number === process.number && !a.source_missing),
      )
      const conditions = conditionGroups(input.conditions.get(process.number) ?? [], input.lookup)
      return spans.map((span, i) => ({
        process,
        span,
        from: columnOf.get(span.from.id)!,
        to: columnOf.get(span.to.id)!,
        gates: gatesOfSpan(spans, i, own, numbers),
        conditions: conditions.length > 0 ? conditions.map(groupText).join('; ') : null,
      }))
    },
  }
}

/** id карточки: у процесса в разных строках — разные. */
export const cardId = (row: string, card: Pick<StageCard, 'process' | 'span'>) =>
  `${row}/${card.process.number}:${card.span.index}`

export function buildStageGrid(input: StageGridInput): StageGridModel<OwnerRow> {
  const { columns, cardsOf } = stageCards(input)
  const rank = new Map<string, number>()
  input.owners.forEach((row, i) => {
    for (const key of [row.owner_key, ...row.keys]) if (!rank.has(key)) rank.set(key, i)
  })

  const rows = new Map<string, OwnerRow & { items: StageCard[]; group: number; rank: number }>()
  const unstaged: ProcessNode[] = []
  for (const process of input.processes) {
    if (!process.number.includes('.')) continue
    const cards = cardsOf(process)
    if (cards.length === 0) {
      unstaged.push(process)
      continue
    }
    const owner = ownerOf(process)
    const key = !owner
      ? 'none'
      : owner.kind === 'position'
        ? `position:${owner.key}`
        : `text:${owner.text}`
    let row = rows.get(key)
    if (!row) {
      const meta = process.roles_meta.find((m) => m.role === 'owner')
      const text = cleanText(process.owner)
      const position =
        owner?.kind === 'position'
          ? meta?.position?.trim() || owner.key.split('|').pop()!.trim()
          : null
      const missing = owner?.kind === 'position' && meta?.in_orgchart === false
      const ranks = owner?.kind === 'position' ? [owner.key, ...(meta?.keys ?? [])] : []
      row = {
        key,
        items: [],
        title: position ?? (owner ? text : null),
        unit: null,
        person: position ? personOf(text, position) : null,
        missing,
        processes: 0,
        group: !owner
          ? GROUP.none
          : position === null
            ? GROUP.text
            : missing
              ? GROUP.missing
              : GROUP.position,
        rank: Math.min(...ranks.map((k) => rank.get(k) ?? Infinity)),
      }
      rows.set(key, row)
    }
    row.processes += 1
    row.items.push(...cards.map((card) => ({ ...card, id: cardId(key, card) })))
  }
  // одноимённые должности разных подразделений: чем строки различаются
  const positions = [...rows.values()].filter((r) => r.group < GROUP.text)
  for (const row of positions) {
    if (!positions.some((r) => r !== row && r.title === row.title)) continue
    const at = input.owners[row.rank]
    const parts = at ? [at.department, at.block] : row.key.replace(/^position:/, '').split('|', 2)
    row.unit = parts.filter((p) => p?.trim()).join(' · ') || null
  }
  return {
    columns,
    // при равном месте остаётся порядок перечня (`Infinity - Infinity` — не число)
    rows: [...rows.values()].sort(
      (a, b) => a.group - b.group || (a.rank === b.rank ? 0 : a.rank - b.rank),
    ),
    unstaged,
  }
}

export const NO_OWNER = 'Без владельца'

/** Владелец строки словами: «Должность — Фамилия И.О.»; у одноимённых — «Должность (Департамент)». */
export const ownerRowText = (row: Pick<OwnerRow, 'title' | 'unit' | 'person'>): string =>
  row.title === null
    ? NO_OWNER
    : [row.unit ? `${row.title} (${row.unit})` : row.title, row.person].filter(Boolean).join(' — ')
