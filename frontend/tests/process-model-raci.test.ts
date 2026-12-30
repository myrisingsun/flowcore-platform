import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProcessModel, ProcessStructure } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import { conditionLookup, selectionOf } from '../src/features/process-model/conditions'
import {
  bandsOf,
  documentText,
  gateTitle,
  LETTERS,
  linesOf,
  participantIds,
  raciMatrix,
  RACI,
  resolveParticipants,
  searchMatrix,
  stageTitle,
  type RaciMatrix,
  type RowsMode,
  type StageChoice,
} from '../src/features/process-model/raci'
import { gateState } from '../src/features/process-model/gates'
import { scenarioActivity } from '../src/features/process-model/scenario'
import { buildStructure, type StructureLevel } from '../src/features/process-model/structure'
import { displayCode, shortFio } from '../src/features/processes/model'

/**
 * Матрица RACI (спринт 61, ADR-48): общий с pytest набор случаев `docs/tests/raci/cases.json` — экран
 * и файл Excel дают один результат. Участники (спринт 64, ADR-49) — `participant_cases`, этапы и
 * гейты (спринт 65) — `stage_cases`. Данные — «Синт-…».
 */

type Span = [number, number]
interface Case {
  level: StructureLevel
  value_ids: number[]
  show_empty: boolean
  expected: {
    columns: { id: string[]; name: string; path: string[]; person: string | null }[]
    rows: {
      number: string
      code: string
      name: string
      stages: Span[]
      mark: string | null
      cells: string[]
    }[]
    totals: Record<string, number[]>
    empty_columns: number
    /** в `cases` участников нет: 0 */
    hidden_rows?: number
    unknown?: number
    /** только в `stage_cases` */
    hidden_documents?: number
    groups?: {
      stage: number | null
      name: string
      rows: string[]
      gate: {
        code: string
        name: string
        decided_by: string | null
        documents: {
          name: string
          source: string | null
          code: string | null
          process: string | null
          note: string | null
          mark: string | null
          cells: string[]
        }[]
      } | null
    }[]
  }
}
interface ParticipantCase extends Case {
  name: string
  participants: string[]
  all_rows: boolean
}
interface StageCase extends ParticipantCase {
  rows_mode: RowsMode
  stage: StageChoice
  input?: Partial<Input>
}
type Input = Pick<
  ProcessModel,
  'conditions' | 'process_conditions' | 'stages' | 'process_stages' | 'process_roles' | 'gates'
> & { structure: ProcessStructure; processes: ProcessNode[] }

const shared = JSON.parse(
  readFileSync(resolve(process.cwd(), '../docs/tests/raci/cases.json'), 'utf8'),
) as {
  input: Input
  cases: Case[]
  participant_cases: ParticipantCase[]
  stage_cases: StageCase[]
  short_fio: { fio: string; short: string }[]
}
const { input, cases } = shared

function build(
  level: StructureLevel,
  valueIds: number[],
  showEmpty = false,
  participants: string[] = [],
  allRows = false,
  rowsMode: RowsMode = 'processes',
  stage: StageChoice = null,
  input: Input = shared.input,
): RaciMatrix {
  const lookup = conditionLookup(input.conditions)
  const { inactiveProcesses } = scenarioActivity(
    {
      processes: input.processes,
      flows: [],
      processConditions: input.process_conditions,
      lookup,
    },
    selectionOf(valueIds, lookup),
  )
  const context = {
    selection: selectionOf(valueIds, lookup),
    lookup,
    index: new Map(input.processes.map((p) => [p.number, p])),
    inactive: inactiveProcesses,
  }
  return raciMatrix({
    nodes: buildStructure(input.structure, input.processes, input.process_roles),
    processes: input.processes,
    stages: input.stages,
    processStages: input.process_stages,
    level,
    inactive: inactiveProcesses,
    showEmpty,
    participants,
    allRows,
    rowsMode,
    stage,
    gates: input.gates,
    gateStates: new Map(input.gates.map((g) => [g.id, gateState(g, context)])),
  })
}

const letters = (cells: RaciMatrix['rows'][number]['cells']) =>
  cells.map((cell) => (cell ? LETTERS[cell.role] : ''))

/** Матрица в форме общего набора. */
const plain = (m: RaciMatrix): Case['expected'] => ({
  columns: m.columns.map((c) => ({
    id: JSON.parse(c.node.id) as string[],
    name: c.node.name,
    path: c.path,
    person: c.person,
  })),
  rows: m.rows.map((r) => ({
    number: r.process.number,
    code: r.code,
    name: r.process.name,
    stages: r.spans.map((s): Span => [s.from.number, s.to.number]),
    mark: r.mark,
    cells: letters(r.cells),
  })),
  totals: m.totals,
  empty_columns: m.emptyColumns,
  hidden_rows: m.hiddenRows,
  unknown: m.unknown,
  hidden_documents: m.hiddenDocuments,
  groups: m.groups.map(({ stage, rows, gate }) => ({
    stage: stage?.number ?? null,
    name: stage?.name ?? 'Без этапа',
    rows: rows.map((r) => r.process.number),
    gate: gate && {
      code: gate.gate.code,
      name: gate.gate.name,
      decided_by: gate.gate.decided_by,
      documents: gate.documents.map((d) => ({
        name: d.item.artifact.name,
        source: d.item.artifact.source_number,
        code: d.item.source && displayCode(d.item.source),
        process: d.item.source?.name ?? null,
        note: d.note,
        mark: d.mark,
        cells: letters(d.cells),
      })),
    },
  })),
})
const NO_GROUPS = { hidden_documents: 0, groups: [] }

const LEVELS: StructureLevel[] = ['block', 'direction', 'position']
const VALUES = [...new Set(cases.map((c) => c.value_ids.join()))]

describe('общий набор docs/tests/raci', () => {
  it('в наборе есть все уровни, без сценария и с ним', () => {
    expect(new Set(cases.map((c) => c.level))).toEqual(new Set(LEVELS))
    expect(VALUES).toContain('')
    expect(VALUES.length).toBeGreaterThan(1)
  })

  it.each(cases.map((c) => [c.level, c.value_ids.join(), c.show_empty, c] as const))(
    'уровень %s, значения «%s», пустые столбцы: %s',
    (_level, _values, _empty, c) => {
      expect(plain(build(c.level, c.value_ids, c.show_empty))).toEqual({
        hidden_rows: 0,
        unknown: 0,
        ...NO_GROUPS,
        ...c.expected,
      })
    },
  )

  it.each(shared.participant_cases.map((c) => [c.name, c] as const))('участники: %s', (_, c) => {
    expect(plain(build(c.level, c.value_ids, c.show_empty, c.participants, c.all_rows))).toEqual({
      ...NO_GROUPS,
      ...c.expected,
    })
  })

  const staged = (c: StageCase, rowsMode = c.rows_mode, stage = c.stage) =>
    build(c.level, c.value_ids, c.show_empty, c.participants, c.all_rows, rowsMode, stage, {
      ...input,
      ...c.input,
    })

  it.each(shared.stage_cases.map((c) => [c.name, c] as const))('этапы и гейты: %s', (_, c) => {
    expect(plain(staged(c))).toEqual(c.expected)
  })

  it.each(shared.stage_cases.map((c) => [c.name, c] as const))(
    'повторы с теми же ролями; итоги — как у строк «Процессы»: %s',
    (_, c) => {
      const flat = staged(c, 'processes', null)
      const m = staged(c, 'stages', null)
      expect(m.totals).toEqual(flat.totals)
      expect(m.rows).toEqual(flat.rows)
      for (const group of m.groups) for (const row of group.rows) expect(m.rows).toContain(row)
    },
  )

  it.each(shared.short_fio.map((c) => [c.fio, c.short]))('ФИО «%s» — «%s»', (fio, short) => {
    expect(shortFio(fio)).toBe(short)
  })
})

describe('свойства матрицы', () => {
  const inside = (keys: readonly string[]) =>
    input.structure.blocks.some((b) =>
      b.directions.some((d) =>
        d.positions.some((p) => [p.key, ...p.keys].some((key) => keys.includes(key))),
      ),
    )
  const values = VALUES.map((v) => v.split(',').filter(Boolean).map(Number))

  it('уровень «Должность»: одна A у процесса с владельцем из структуры; R — у каждого исполнителя, кроме владельца', () => {
    for (const ids of values)
      for (const row of build('position', ids).rows) {
        const letters = row.cells.map((c) => c?.role)
        const { owner_key: owner, number } = row.process
        expect(letters.filter((r) => r === 'owner')).toHaveLength(owner && inside([owner]) ? 1 : 0)
        const executors = (
          input.process_roles.find((r) => r.process_number === number && !r.process_missing)
            ?.roles ?? []
        ).filter((r) => r.role === 'executor' && inside([r.position_key, ...r.keys]))
        const other = executors.filter(
          (r) => !owner || ![r.position_key, ...r.keys].includes(owner),
        )
        expect(letters.filter((r) => r === 'executor')).toHaveLength(other.length)
      }
  })

  it('«Блок» и «Направление»: буква равна старшей среди подчинённых', () => {
    const order = [...RACI, '']
    for (const ids of values) {
      const low = plain(build('position', ids, true))
      for (const level of ['block', 'direction'] as const) {
        const high = plain(build(level, ids, true))
        expect(high.rows.map((r) => r.number)).toEqual(low.rows.map((r) => r.number))
        high.columns.forEach((column, c) =>
          high.rows.forEach((row, r) => {
            const own = low.rows[r].cells.filter((_, i) =>
              column.id.every((key, k) => low.columns[i].id[k] === key),
            )
            const senior = own.sort((a, b) => order.indexOf(a) - order.indexOf(b))[0] ?? ''
            expect(row.cells[c]).toBe(senior)
          }),
        )
      }
    }
  })

  it('«Должность»: сумма A и процессов без владельца в структуре равна числу строк', () => {
    for (const ids of values) {
      const m = build('position', ids)
      const outside = m.rows.filter((r) => /^A/.test(r.mark ?? '')).length
      expect(m.totals.A.reduce((a, b) => a + b, 0) + outside).toBe(m.rows.length)
    }
  })

  it('сценарий убирает неприменимые процессы из строк и итогов', () => {
    const all = build('position', [])
    const some = build('position', [12])
    expect(some.rows.length).toBeLessThan(all.rows.length)
    const sum = (m: RaciMatrix) => RACI.flatMap((l) => m.totals[l]).reduce((a, b) => a + b, 0)
    expect(sum(some)).toBe(some.rows.flatMap((r) => r.cells).filter(Boolean).length)
    expect(sum(some)).toBeLessThan(sum(all))
  })

  it('оргструктуры или процессов нет — столбцов или строк нет', () => {
    const base = { stages: [], processStages: [], inactive: new Set<string>() }
    const none = raciMatrix({
      ...base,
      level: 'position',
      nodes: buildStructure({ import: null, blocks: [] }, input.processes, input.process_roles),
      processes: input.processes,
      showEmpty: true,
    })
    expect(none.columns).toEqual([])
    expect(none.rows.length).toBeGreaterThan(0)
    expect(
      raciMatrix({ ...base, level: 'position', nodes: [], processes: [], showEmpty: false }),
    ).toMatchObject({ columns: [], rows: [], emptyColumns: 0 })
  })
})

describe('участники', () => {
  const pos = (key: string, ...extra: string[]) => ({
    key,
    keys: [key, ...extra],
    name: key.split('|').pop()!,
    employees: [],
    vacant: true,
  })
  const nodesOf = (blocks: ProcessStructure['blocks']) =>
    buildStructure({ import: null, blocks }, [], [])
  const nodes = buildStructure(input.structure, input.processes, input.process_roles)
  const matrix = (own: typeof nodes, participants: string[], level: StructureLevel = 'block') =>
    raciMatrix({
      nodes: own,
      processes: [],
      stages: [],
      processStages: [],
      level,
      inactive: new Set(),
      showEmpty: true,
      participants,
    })

  it('«|» в названии блока: строки узлов сравниваются целиком', () => {
    const own = nodesOf([
      {
        id: 'Синт-А|Б',
        name: 'Синт-А|Б',
        directions: [
          { id: '', name: 'Руководство департамента', positions: [pos('Синт-А|Б||Синт-Глава')] },
          { id: 'В|Г', name: 'В|Г', positions: [pos('Синт-А|Б|В|Г|Синт-Юрист')] },
        ],
      },
      { id: 'Синт-А', name: 'Синт-А', directions: [] },
    ])
    const names = (who: string[]) => matrix(own, who).columns.map((c) => c.node.name)
    expect(names(['b:Синт-А|Б'])).toEqual(['Синт-А|Б'])
    expect(names(['b:Синт-А'])).toEqual(['Синт-А'])
    expect(names(['d:Синт-А|Б|'])).toEqual(['Руководство департамента'])
    expect(names(['d:Синт-А|Б|В|Г'])).toEqual(['В|Г'])
    expect(names(['p:Синт-А|Б|В|Г|Синт-Юрист'])).toEqual(['Синт-Юрист'])
    expect(resolveParticipants(['d:Синт-А|Б|В|Г', 'd:Синт-А|Б|В'], own)).toEqual({
      known: ['d:Синт-А|Б|В|Г'],
      unknown: 1,
    })
  })

  it('ключ слитой должности приводится к основному, повтор убирается, неизвестные считаются', () => {
    const twin = 'p:Синт-Деп 1|Руководство департамента|Синт-Директор'
    const main = 'p:Синт-Деп 1||Синт-Директор'
    expect(resolveParticipants([twin, 'b:Синт-Деп 2', main, 'b:Синт-Нет'], nodes)).toEqual({
      known: [main, 'b:Синт-Деп 2'],
      unknown: 1,
    })
  })

  it('ключ, занятый должностью выше, ведёт к ней', () => {
    const own = nodesOf([
      {
        id: 'Синт-А',
        name: 'Синт-А',
        directions: [
          { id: '', name: 'Синт-Р', positions: [pos('Синт-А||Синт-1', 'Синт-А|Б|Синт-2')] },
          { id: 'Б', name: 'Б', positions: [pos('Синт-А|Б|Синт-2', 'Синт-А|Б|Синт-3')] },
        ],
      },
    ])
    expect(resolveParticipants(['p:Синт-А|Б|Синт-2'], own).known).toEqual(['p:Синт-А||Синт-1'])
    const ids = participantIds(own)
    expect(ids.get(own[0].children[1].children[0].id)).toEqual(['p:Синт-А|Б|Синт-3'])
  })

  it('группа «Не сопоставлены» не выбирается', () => {
    const lost = nodes.find((n) => n.unmatched)!
    const ids = participantIds(nodes)
    expect(ids.has(lost.id)).toBe(false)
    for (const child of lost.children) expect(ids.has(child.id)).toBe(false)
  })

  it('полосы — только над столбцами с предками; блок рядом со своей должностью — отдельно', () => {
    const { columns } = build('block', [], false, [
      'b:Синт-Деп 1',
      'p:Синт-Деп 1|Синт-Блок 1|Синт-Инженер',
      'd:Синт-Деп 2|Синт-Блок 1',
      'b:Синт-Деп 3',
    ])
    expect(columns.map((c) => c.node.name)).toEqual([
      'Синт-Деп 1',
      'Синт-Инженер',
      'Синт-Блок 1',
      'Синт-Деп 3',
    ])
    expect(
      bandsOf(columns).map((b) => b.map(({ name, from, span }) => [name, from, span])),
    ).toEqual([
      [
        ['Синт-Деп 1', 1, 1],
        ['Синт-Деп 2', 2, 1],
      ],
      [['Синт-Блок 1', 1, 1]],
    ])
  })
})

describe('этапы и гейты', () => {
  const VALUES = [[], [11], [12], [21], [22], [11, 21], [11, 22], [12, 21], [12, 22]]

  it('число документов равно счётчику гейта в сетке', () => {
    const lookup = conditionLookup(input.conditions)
    const { gates } = input
    for (const ids of VALUES) {
      const selection = selectionOf(ids, lookup)
      const m = build('block', ids, false, [], false, 'gates')
      for (const { gate, documents } of m.groups.flatMap((g) => g.gate ?? [])) {
        const { required } = gateState(gate, {
          selection,
          lookup,
          index: new Map(input.processes.map((p) => [p.number, p])),
          inactive: new Set(),
        })
        expect(documents.map((d) => d.item.artifact.id)).toEqual(required.map((i) => i.artifact.id))
      }
      expect(m.groups.flatMap((g) => g.gate ?? [])).toHaveLength(gates.length)
    }
  })

  it('подписи — те же, что в файле Excel', () => {
    const m = build('block', [12], false, [], false, 'gates')
    expect(m.groups.map((g) => stageTitle(g.stage))).toEqual([
      ...[1, 2, 3, 4, 5, 6].map((n) => `Этап ${n} · Синт-Этап ${n}`),
      'Без этапа',
    ])
    expect(gateTitle(m.groups[0].gate!.gate)).toBe('G1 Синт-Гейт 1 — решает: Синт-Комитет')
    expect(gateTitle(m.groups[3].gate!.gate)).toBe('G4 Синт-Гейт 4 — кто решает, не указано')
    expect(m.groups[0].gate!.documents.map(documentText)).toEqual([
      '1.2 · Синт-Процесс 1.2',
      'источник не указан',
      'процесса 9.9 нет в перечне',
    ])
    expect(documentText(m.groups[3].gate!.documents[0])).toBe(
      '1.6.1 · Синт-Процесс 1.6.1 · источник не действует в сценарии',
    )
  })

  it('строки подряд: этап, процессы, гейт, документы; без документов — строка об этом', () => {
    const kinds = (m: RaciMatrix) => linesOf(m).map((l) => l.kind)
    expect(kinds(build('block', []))).toEqual(
      input.processes.flatMap((p) => (p.number.includes('.') ? ['process'] : [])),
    )
    expect(kinds(build('block', [], false, [], false, 'gates', 106))).toEqual([
      'stage',
      'gate',
      'none',
    ])
    expect(kinds(build('block', [12], false, [], false, 'gates', 105))).toEqual([
      'stage',
      'process',
      'gate',
      'document',
      'document',
    ])
  })

  it('поиск: процессы, документы и гейты — под своим этапом, пустая группа скрыта', () => {
    const m = build('block', [], false, [], false, 'gates')
    const find = (q: string) => {
      const { groups, found } = searchMatrix(m, (...texts) =>
        texts.some((t) => t?.toLowerCase().includes(q.toLowerCase())),
      )
      return {
        found,
        groups: groups.map((g) => [
          g.stage?.number ?? null,
          g.rows.map((r) => r.process.number),
          g.gate?.documents.map((d) => d.item.artifact.name) ?? null,
        ]),
      }
    }
    // процесс в двух своих этапах и документ, который он готовит
    expect(find('Б.1')).toEqual({
      found: { processes: 1, documents: 1, gates: 0 },
      groups: [
        [1, ['1.3'], null],
        [4, ['1.3'], ['Синт-Документ D']],
        [5, ['1.3'], null],
      ],
    })
    expect(find('документ b')).toEqual({
      found: { processes: 0, documents: 1, gates: 0 },
      groups: [[1, [], ['Синт-Документ B']]],
    })
    // гейт — со всеми документами
    expect(find('g1')).toEqual({
      found: { processes: 0, documents: 0, gates: 1 },
      groups: [[1, [], ['Синт-Документ A', 'Синт-Документ B', 'Синт-Документ C']]],
    })
    expect(find('Гейт 6').groups).toEqual([[6, [], []]])
    expect(find('нет такого').groups).toEqual([])
  })
})
