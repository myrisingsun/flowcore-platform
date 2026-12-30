import type { Gate, ProcessStages, Stage } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { displayCode } from '../processes/model'
import type { GateItem, GateState } from './gates'
import { compareNumbers } from './rank'
import { spansOf, stageLookup, type Span } from './stages'
import {
  MODEL_ROLES,
  nodeRoles,
  personText,
  positionsOf,
  STRUCTURE_LEVELS,
  type ModelRole,
  type NodeRole,
  type StructureLevel,
  type StructureNode,
} from './structure'

/**
 * Матрица RACI (спринт 61, ADR-48): строки — применимые процессы, столбцы — узлы одного уровня
 * структуры, в ячейке — старшая роль узла. Чистая функция; файл Excel считает сервер
 * (`app/domain/raci.py`), оба расчёта сверяет общий набор `docs/tests/raci/cases.json`.
 *
 * Участники (спринт 64, ADR-49) — узлы структуры любых уровней строками «b:<блок>»,
 * «d:<блок>|<направление>», «p:<ключ должности>». Строка узла сравнивается целиком: в названиях бывает
 * «|», поэтому по нему она не разбирается.
 *
 * Этапы и гейты (спринт 65, ADR-49): группы показывают те же строки по этапам. Какие документы гейта
 * обязательны, решает `gateState` — одно правило с сеткой; роли документа — роли процесса-источника.
 */

export type RaciLetter = 'A' | 'R' | 'C' | 'I'

export const LETTERS: Record<ModelRole, RaciLetter> = {
  owner: 'A',
  executor: 'R',
  participant: 'C',
  informed: 'I',
}
/** Буквы по старшинству. */
export const RACI: readonly RaciLetter[] = MODEL_ROLES.map((role) => LETTERS[role])

export interface RaciColumn {
  /** `node.id` — путь ключей: одноимённые направления бывают в разных блоках */
  node: StructureNode
  /** названия узлов выше */
  path: string[]
  /** кто на должности; у блока и направления — null */
  person: string | null
}

export interface RaciRow {
  process: ProcessNode
  code: string
  spans: Span[]
  /** роли, которых нет ни в одном столбце: «A, R вне структуры», «A нет» */
  mark: string | null
  /** по порядку столбцов */
  cells: (NodeRole | null)[]
}

/** Что стоит в строках. */
export type RowsMode = 'processes' | 'stages' | 'gates'
/** id этапа, `none` — «Без этапа», null — все этапы */
export type StageChoice = number | 'none' | null

/** Обязательный документ гейта. */
export interface RaciDocument {
  item: GateItem
  /** почему ячейки пустые */
  note: string | null
  /** пометка источника, как у строки процесса; с `note` — null */
  mark: string | null
  cells: (NodeRole | null)[]
}

export interface RaciGate {
  gate: Gate
  documents: RaciDocument[]
}

export interface RaciGroup {
  /** null — «Без этапа» */
  stage: Stage | null
  /** по номеру; процесс с несколькими интервалами — в каждом своём этапе, той же строкой */
  rows: RaciRow[]
  gate: RaciGate | null
}

export interface RaciMatrix {
  columns: RaciColumn[]
  /** каждый процесс — один раз: по ним считаются итоги */
  rows: RaciRow[]
  /** строки по этапам; у строк «Процессы» — пусто */
  groups: RaciGroup[]
  /** буква → число по столбцам */
  totals: Record<RaciLetter, number[]>
  /** столбцы без ролей у этих строк: их добавляет флажок; от него самого не зависит */
  emptyColumns: number
  /** применимые процессы без роли у участников; от `allRows` не зависит */
  hiddenRows: number
  /** то же об обязательных документах; вне строк «Этапы и гейты» — 0 */
  hiddenDocuments: number
  /** участники, которых нет в структуре */
  unknown: number
}

// ---------- участники ----------

/** Участников в адресе и в выгрузке — не больше. */
export const PARTICIPANTS_MAX = 30

/**
 * id узла → его строки участника, первая — основная. У слитой должности строка на каждый ключ; ключ,
 * занятый должностью выше, ведёт к ней — как у ролей. Группа «Не сопоставлены» не выбирается.
 */
export function participantIds(nodes: readonly StructureNode[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const taken = new Set<string>()
  const visit = (node: StructureNode) => {
    if (node.position) {
      const own = [...new Set(node.position.keys)].filter((key) => !taken.has(key))
      for (const key of own) taken.add(key)
      out.set(
        node.id,
        own.map((key) => `p:${key}`),
      )
      return
    }
    const [block, direction] = JSON.parse(node.id) as string[]
    out.set(node.id, [node.level === 'block' ? `b:${block}` : `d:${block}|${direction}`])
    node.children.forEach(visit)
  }
  nodes.filter((n) => !n.unmatched).forEach(visit)
  return out
}

/** Участники из адреса: в основном виде и без повторов; сколько из них нет в структуре. */
export function resolveParticipants(
  who: readonly string[],
  nodes: readonly StructureNode[],
): { known: string[]; unknown: number } {
  const main = new Map<string, string>()
  for (const own of participantIds(nodes).values()) for (const id of own) main.set(id, own[0])
  const known = new Set(who.flatMap((id) => main.get(id) ?? []))
  return { known: [...known], unknown: new Set(who.filter((id) => !main.has(id))).size }
}

interface Columns {
  columns: RaciColumn[]
  /** столбец — сам отмеченный узел: виден и без ролей */
  marked: boolean[]
  /** найденные участники */
  found: Set<string>
}

/**
 * Столбцы в порядке дерева, узел — перед подчинёнными. Без участников — все узлы уровня. Отмеченный узел
 * раскрывается до уровня; узел этого уровня или глубже — сам столбец.
 */
function columnsOf(
  nodes: readonly StructureNode[],
  level: StructureLevel,
  participants: readonly string[],
): Columns {
  const out: Columns = { columns: [], marked: [], found: new Set() }
  const target = STRUCTURE_LEVELS.findIndex((l) => l.id === level)
  const wanted = new Set(participants)
  const ids = participantIds(nodes)
  const visit = (node: StructureNode, path: string[], inside: boolean) => {
    const chosen = ids.get(node.id)!.filter((id) => wanted.has(id))
    for (const id of chosen) out.found.add(id)
    const marked = chosen.length > 0 && path.length >= target
    if (marked || (inside && path.length === target)) {
      out.columns.push({ node, path, person: node.position ? personText(node.position) : null })
      out.marked.push(marked)
    }
    for (const child of node.children)
      visit(child, [...path, node.name], inside || chosen.length > 0)
  }
  for (const node of nodes) visit(node, [], wanted.size === 0)
  return out
}

// ---------- расчёт ----------

/** Интервал процесса включает этап; null — у процесса нет этапов. */
export const atStage = (spans: readonly Span[], stage: Stage | null): boolean =>
  stage
    ? spans.some(({ from, to }) => from.number <= stage.number && stage.number <= to.number)
    : spans.length === 0

export function raciMatrix({
  nodes,
  processes,
  stages,
  processStages,
  level,
  inactive,
  showEmpty,
  participants = [],
  allRows = false,
  rowsMode = 'processes',
  stage = null,
  gates = [],
  gateStates,
}: {
  /** дерево `buildStructure`: группа «Не сопоставлены» даёт пометки строк, а не столбцы */
  nodes: readonly StructureNode[]
  processes: readonly ProcessNode[]
  stages: readonly Stage[]
  processStages: readonly ProcessStages[]
  level: StructureLevel
  /** не применимы в сценарии (`scenarioActivity`) */
  inactive: ReadonlySet<string>
  showEmpty: boolean
  /** строки участников; пусто — вся структура */
  participants?: readonly string[]
  /** и процессы, где у участников нет роли */
  allRows?: boolean
  rowsMode?: RowsMode
  /** при строках «Процессы» не действует */
  stage?: StageChoice
  gates?: readonly Gate[]
  /** документы гейтов при выбранном сценарии, по id гейта */
  gateStates?: ReadonlyMap<number, GateState>
}): RaciMatrix {
  const {
    columns: all,
    marked,
    found: known,
  } = columnsOf(
    nodes.filter((n) => !n.unmatched),
    level,
    participants,
  )
  const roles = all.map((c) => nodeRoles(c.node))
  /** процесс → его роли вне структуры */
  const outside = new Map<string, Set<ModelRole>>()
  for (const position of nodes.filter((n) => n.unmatched).flatMap(positionsOf))
    for (const [number, own] of position.roles)
      outside.set(number, new Set([...(outside.get(number) ?? []), ...own]))

  const lookup = stageLookup(stages)
  const intervals = new Map(
    processStages.filter((p) => !p.process_missing).map((p) => [p.process_number, p.intervals]),
  )
  const markOf = ({ number, owner_key, owner }: ProcessNode): string | null => {
    const lost = outside.get(number)
    return (
      [
        owner_key || owner?.trim() ? null : `${LETTERS.owner} нет`,
        lost
          ? `${MODEL_ROLES.filter((r) => lost.has(r))
              .map((r) => LETTERS[r])
              .join(', ')} вне структуры`
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    )
  }
  const cellsOf = (number: string) => roles.map((own) => own.get(number) ?? null)
  const everywhere = processes
    // группы уровня 1 — не строки
    .filter((p) => p.number.includes('.') && !inactive.has(p.number))
    .map((process) => ({
      process,
      code: displayCode(process),
      spans: spansOf(intervals.get(process.number) ?? [], lookup),
      mark: markOf(process),
      cells: cellsOf(process.number),
    }))
    .sort(
      (a, b) =>
        (a.spans[0]?.from.number ?? Infinity) - (b.spans[0]?.from.number ?? Infinity) ||
        compareNumbers(a.process.number, b.process.number),
    )

  const documentOf = (item: GateItem): RaciDocument => {
    const { artifact, source, stopped } = item
    const note =
      artifact.source_number === null
        ? 'источник не указан'
        : source === null
          ? `процесса ${artifact.source_number} нет в перечне`
          : stopped
            ? 'источник не действует в сценарии'
            : null
    const active = note === null ? source : null
    return {
      item,
      note,
      mark: active && markOf(active),
      cells: active ? cellsOf(active.number) : all.map(() => null),
    }
  }
  /** этапы по порядку, «Без этапа» — последним */
  const sections: Omit<RaciGroup, 'rows'>[] = []
  if (rowsMode !== 'processes') {
    const gateOf = (id: number): RaciGate | null => {
      const gate = rowsMode === 'gates' ? gates.find((g) => g.stage_id === id) : undefined
      return gate
        ? { gate, documents: (gateStates?.get(gate.id)?.required ?? []).map(documentOf) }
        : null
    }
    for (const own of [...stages].sort((a, b) => a.number - b.number))
      if (stage === null || stage === own.id) sections.push({ stage: own, gate: gateOf(own.id) })
    if (stage === null || stage === 'none') sections.push({ stage: null, gate: null })
  }
  const applicable =
    rowsMode === 'processes'
      ? everywhere
      : everywhere.filter((row) => sections.some((s) => atStage(row.spans, s.stage)))

  const chosen = participants.length > 0
  const withRole = <T extends { cells: (NodeRole | null)[] }>(list: readonly T[]) =>
    list.filter((line) => line.cells.some(Boolean))
  const own = chosen ? withRole(applicable) : applicable
  // не найден ни один участник — ни столбцов, ни строк
  const whole = !chosen || (allRows && known.size > 0)
  const found = whole ? applicable : own
  /** гейт остаётся вместе с хотя бы одним документом участников */
  const shownGate = (gate: RaciGate | null): RaciGate | null => {
    if (!gate || whole) return gate
    const documents = withRole(gate.documents)
    return documents.length > 0 ? { ...gate, documents } : null
  }
  const shown = sections.map((s) => ({ ...s, gate: shownGate(s.gate) }))
  const documents = sections.flatMap((s) => s.gate?.documents ?? [])

  const lines = [...found, ...shown.flatMap((s) => s.gate?.documents ?? [])]
  const used = all.map((_, i) => marked[i] || lines.some((line) => line.cells[i]))
  const kept = <T>(list: readonly T[]) => list.filter((_, i) => showEmpty || used[i])
  const rows = found.map((row) => ({ ...row, cells: kept(row.cells) }))
  const byNumber = [...rows].sort((a, b) => compareNumbers(a.process.number, b.process.number))
  const columns = kept(all)
  const count = (role: ModelRole) =>
    columns.map((_, i) => rows.filter((row) => row.cells[i]?.role === role).length)
  return {
    columns,
    rows,
    groups: shown
      .map(({ stage, gate }) => ({
        stage,
        rows: byNumber.filter((row) => atStage(row.spans, stage)),
        gate: gate && {
          ...gate,
          documents: gate.documents.map((d) => ({ ...d, cells: kept(d.cells) })),
        },
      }))
      .filter((group) => group.rows.length > 0 || group.gate),
    totals: {
      A: count('owner'),
      R: count('executor'),
      C: count('participant'),
      I: count('informed'),
    },
    emptyColumns: used.filter((u) => !u).length,
    hiddenRows: applicable.length - own.length,
    hiddenDocuments: chosen ? documents.length - withRole(documents).length : 0,
    unknown: new Set(participants).size - known.size,
  }
}

// ---------- строки подряд ----------

export type RaciLine =
  | { kind: 'process'; row: RaciRow }
  | { kind: 'stage'; stage: Stage | null }
  | { kind: 'gate'; gate: Gate }
  | { kind: 'document'; document: RaciDocument }
  /** у гейта нет обязательных документов */
  | { kind: 'none' }

export type RaciRows = Pick<RaciMatrix, 'rows' | 'groups'>

const linesOfGroup = ({ stage, rows, gate }: RaciGroup): RaciLine[] => [
  { kind: 'stage', stage },
  ...rows.map((row): RaciLine => ({ kind: 'process', row })),
  ...(gate
    ? [
        { kind: 'gate', gate: gate.gate } as const,
        ...(gate.documents.length > 0
          ? gate.documents.map((document): RaciLine => ({ kind: 'document', document }))
          : [{ kind: 'none' } as const]),
      ]
    : []),
]

/** Строки сверху вниз — в таблице, для стрелок и на листах PDF. */
export const linesOf = ({ rows, groups }: RaciRows): RaciLine[] =>
  groups.length > 0 ? groups.flatMap(linesOfGroup) : rows.map((row) => ({ kind: 'process', row }))

export const lineCells = (line: RaciLine): (NodeRole | null)[] =>
  line.kind === 'process' ? line.row.cells : line.kind === 'document' ? line.document.cells : []

/**
 * Поиск: процессы — по номеру, коду и названию, документы — по названию и коду источника, гейты — по
 * коду и названию. Найденный документ стоит под своим гейтом, найденный гейт — со всеми документами;
 * группы без найденного нет.
 */
export function searchMatrix(
  matrix: RaciRows,
  hit: (...texts: (string | null)[]) => boolean,
): RaciRows & { found: { processes: number; documents: number; gates: number } } {
  const rows = matrix.rows.filter(({ process: p }) => hit(p.number, p.map_code, p.name))
  const numbers = new Set(rows.map((row) => row.process.number))
  const found = { processes: rows.length, documents: 0, gates: 0 }
  const gateOf = (gate: RaciGate | null): RaciGate | null => {
    if (!gate) return null
    const documents = gate.documents.filter(({ item: { artifact, source } }) =>
      hit(artifact.name, artifact.source_number, source?.map_code ?? null),
    )
    const own = hit(gate.gate.code, gate.gate.name)
    found.documents += documents.length
    found.gates += Number(own)
    return own ? gate : documents.length > 0 ? { ...gate, documents } : null
  }
  const groups = matrix.groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter((row) => numbers.has(row.process.number)),
      gate: gateOf(group.gate),
    }))
    .filter((group) => group.rows.length > 0 || group.gate)
  return { rows, groups, found }
}

// ---------- подписи: те же — в файле Excel (`raci_export.py`) ----------

export const ROWS_MODES: { id: RowsMode; label: string }[] = [
  { id: 'processes', label: 'Процессы' },
  { id: 'stages', label: 'По этапам' },
  { id: 'gates', label: 'Этапы и гейты' },
]
export const WITHOUT_STAGE = 'Без этапа'
export const NO_DOCUMENTS = 'обязательных документов нет'

export const stageTitle = (stage: Stage | null): string =>
  stage ? `Этап ${stage.number} · ${stage.name}` : WITHOUT_STAGE

export const gateTitle = ({ code, name, decided_by }: Gate): string =>
  `${code} ${name} — ${decided_by?.trim() ? `решает: ${decided_by}` : 'кто решает, не указано'}`

/** Источник документа: «1.2 · Название»; нет в перечне — null. */
export const sourceText = ({ item: { source } }: RaciDocument): string | null =>
  source && `${displayCode(source)} · ${source.name}`

/** Вторая строка документа: источник и пометка. */
export const documentText = (document: RaciDocument): string =>
  [sourceText(document), document.note, document.mark].filter(Boolean).join(' · ')

/** «Скрыто процессов без участия: 3»; в «Этапах и гейтах» — ещё и документов. */
export const hiddenText = (
  { hiddenRows, hiddenDocuments }: Pick<RaciMatrix, 'hiddenRows' | 'hiddenDocuments'>,
  rowsMode: RowsMode,
  word = 'Скрыто',
): string =>
  rowsMode === 'gates'
    ? `${word} без участия: процессов ${hiddenRows}, документов ${hiddenDocuments}`
    : `${word} процессов без участия: ${hiddenRows}`

/** Столбцов нет: ролей в структуре не нашлось. */
export const NO_COLUMNS = 'У этих процессов нет ролей в оргструктуре'
/** То же при выбранных участниках. */
export const NO_PARTICIPANT_ROLES = 'У выбранных участников нет ролей в этих процессах'

/** «этап 1», «этапы 1–2; 4»; этапов нет — «без этапа». */
export const stagesText = (spans: readonly Span[]): string => {
  if (spans.length === 0) return 'без этапа'
  const one = spans.length === 1 && spans[0].from.id === spans[0].to.id
  const list = spans.map(({ from, to }) =>
    from.id === to.id ? `${from.number}` : `${from.number}–${to.number}`,
  )
  return `${one ? 'этап' : 'этапы'} ${list.join('; ')}`
}

export interface Band {
  id: string
  name: string
  /** первый столбец, от 0 */
  from: number
  span: number
}

/** Строк шапки над самым глубоким столбцом. */
export const bandLevels = (columns: readonly RaciColumn[]): number =>
  Math.max(0, ...columns.map((c) => c.path.length))

/**
 * Полосы над столбцами: блок, у должности — ещё направление. Столбцы участников бывают разной глубины:
 * полоса — только над теми, у кого есть этот предок; сам блок с полосой над его должностью не сливается.
 */
export const bandsOf = (columns: readonly RaciColumn[], levels = bandLevels(columns)): Band[][] =>
  Array.from({ length: levels }, (_, depth) => {
    const out: Band[] = []
    columns.forEach(({ node, path }, i) => {
      if (path.length <= depth) return
      const id = JSON.stringify((JSON.parse(node.id) as string[]).slice(0, depth + 1))
      const last = out.at(-1)
      if (last?.id === id && last.from + last.span === i) last.span += 1
      else out.push({ id, name: path[depth], from: i, span: 1 })
    })
    return out
  })
