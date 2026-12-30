import type {
  Condition,
  Flow,
  Gate,
  ProcessConditions,
  ProcessStages,
  Stage,
} from '../../src/api/processModel'
import type { ProcessNode, ProcessOwners } from '../../src/api/processes'
import { modelNode } from './processModel'
import { flow } from './processes'
import { condition, processConditionsRow } from './scenario'
import { gate, gateArtifact, processStages, stage } from './stages'

/**
 * Демо-набор (ADR-38) для сетки этапов без названий и людей: номера процессов, интервалы по номерам
 * этапов, владелец — место в порядке оргструктуры, источники артефактов гейтов, связи между
 * процессами и условия. Подписи — «Синт-…».
 */

type Row = [number: string, owner: number, intervals: [number, number][]]

const DEVELOPER: Row[] = [
  ['1', 1, []],
  ['1.1', 1, [[1, 2]]],
  ['1.1.1', 1, [[1, 1]]],
  ['1.1.2', 11, [[1, 2]]],
  ['1.2', 15, [[1, 3]]],
  ['1.2.1', 16, [[1, 1]]],
  ['1.2.2', 27, [[2, 3]]],
  ['2', 30, []],
  ['2.1', 30, [[2, 3]]],
  ['2.1.1', 32, [[2, 2]]],
  ['2.1.2', 33, [[3, 3]]],
  ['2.2', 31, [[3, 3]]],
  ['3', 34, []],
  ['3.1', 34, [[4, 4]]],
  ['3.1.1', 26, [[4, 4]]],
  ['3.2', 34, [[5, 5]]],
  ['3.2.1', 28, [[4, 5]]],
  ['3.2.2', 25, [[5, 6]]],
  ['3.3', 23, [[6, 7]]],
  ['3.3.1', 15, [[6, 6]]],
  ['4', 17, []],
  ['4.1', 24, [[4, 7]]],
  ['4.1.1', 14, [[4, 6]]],
  ['4.1.2', 21, [[4, 7]]],
  ['4.2', 18, [[3, 6]]],
  [
    '4.2.1',
    19,
    [
      [4, 4],
      [6, 6],
    ],
  ],
  ['4.3', 22, [[7, 8]]],
  ['4.3.1', 20, [[7, 8]]],
  ['5', 8, []],
  [
    '5.1',
    10,
    [
      [2, 3],
      [5, 5],
    ],
  ],
  ['5.1.1', 6, [[2, 3]]],
  ['5.2', 9, [[3, 6]]],
  ['5.2.1', 7, [[3, 4]]],
  ['5.2.2', 13, [[4, 6]]],
  ['5.3', 12, [[1, 8]]],
  ['6', 2, []],
  [
    '6.1',
    3,
    [
      [2, 2],
      [4, 5],
    ],
  ],
  ['6.2', 4, [[1, 8]]],
  [
    '6.2.1',
    5,
    [
      [2, 2],
      [4, 6],
    ],
  ],
  ['7', 29, []],
  ['7.1', 29, [[1, 8]]],
]
/** источник артефакта и id значений его условия (`DEMO_CONDITIONS`) */
type Source = string | [string, number[]]
const DEVELOPER_GATES: [number, Source[]][] = [
  [1, ['1.1.1', '1.2.1']],
  [2, ['1.1.2', '1.2', ['2.1.1', [12, 13]]]],
  [3, ['2.1', '2.1', '2.2', '5.1.1']],
  [4, ['3.1.1', '3.1', ['5.2.1', [31]]]],
  [5, ['3.2', '3.2']],
  [6, ['3.3.1', ['4.1.1', [21]]]],
  [7, ['3.3', '4.1']],
  [8, ['4.3.1', '5.3']],
]

/** Связи между процессами: источник, приёмник, условие. У УК в демо-наборе связей нет. */
const DEVELOPER_FLOWS: [string, string, number[]?][] = [
  ['1.1.1', '1.1.2'],
  ['1.1.2', '1.2'],
  ['1.2.1', '1.2.2'],
  ['1.2', '2.1'],
  ['2.1.1', '2.1.2'],
  ['2.1', '2.2'],
  ['2.1', '5.1.1'],
  ['2.2', '3.1'],
  ['3.1.1', '3.2'],
  ['3.1', '3.2.1'],
  ['3.2.1', '3.2.2'],
  ['3.2', '5.2.2'],
  ['3.2', '3.3.1'],
  ['3.3.1', '4.3'],
  ['3.3', '4.3'],
  ['3.2', '6.1'],
  ['6.1', '3.2'],
  ['6.2.1', '6.1'],
  ['5.1.1', '5.2'],
  ['5.2.1', '5.2.2', [31]],
  ['5.3', '5.1'],
  ['4.2.1', '4.1.2'],
  ['4.1.2', '4.1.1'],
  ['4.1.1', '5.3'],
  ['4.1', '5.2.2'],
  ['4.3.1', '3.3'],
  ['7.1', '6.2'],
  ['7.1', '5.3'],
]
const DEVELOPER_CONDITIONS: [string, number[]][] = [
  ['2.1.1', [12, 13]],
  ['4.1.1', [21]],
  ['5.2', [31]],
  ['5.2.1', [31]],
]
/** Условия демо-набора: id значений — `номер условия * 10 + место`. */
export const demoConditions = (): Condition[] => [
  condition(1, 'Синт-Класс объекта', ['Синт-Комфорт', 'Синт-Бизнес', 'Синт-Премиум']),
  condition(2, 'Синт-Тип договора', ['Синт-ДДУ', 'Синт-Купля-продажа']),
  condition(3, 'Синт-Финансирование', ['Синт-Проектное', 'Синт-Собственное']),
]

const MC: Row[] = [
  ['1', 2, []],
  [
    '1.1',
    2,
    [
      [1, 2],
      [4, 4],
    ],
  ],
  [
    '1.1.1',
    2,
    [
      [1, 2],
      [4, 4],
    ],
  ],
  ['1.1.2', 2, [[2, 2]]],
  ['1.2', 3, [[1, 4]]],
  ['1.2.1', 3, [[1, 4]]],
  ['2', 4, []],
  ['2.1', 5, [[1, 4]]],
  ['2.1.1', 5, [[1, 4]]],
  ['2.2', 4, [[2, 4]]],
  ['2.2.1', 4, [[2, 4]]],
  ['2.2.4', 6, [[3, 4]]],
  ['3', 7, []],
  ['3.1', 7, [[1, 4]]],
  ['3.1.1', 8, [[1, 2]]],
  [
    '3.1.2',
    9,
    [
      [1, 1],
      [3, 3],
    ],
  ],
  ['4', 1, []],
  ['4.1', 1, [[1, 4]]],
]
const MC_GATES: [number, Source[]][] = [
  [1, ['1.1.1', '1.1.1']],
  [2, ['1.1.2']],
  [4, ['2.1.1', '4.1']],
]

export interface GridFixture {
  processes: ProcessNode[]
  stages: Stage[]
  gates: Gate[]
  processStages: ProcessStages[]
  owners: ProcessOwners['rows']
  flows: Flow[]
  processConditions: ProcessConditions[]
}

export const ownerKey = (n: number) => `Синт-Департамент||синт-должность ${n}`

/** Владелец-должность; `keys` — все ключи слитой должности. */
export const gridOwner = (n: number, keys = [ownerKey(n)]): Partial<ProcessNode> => ({
  owner: `Синт-Должность ${n} — Синт-Иванов И.И.`,
  owner_key: keys[0],
  roles_meta: [
    {
      role: 'owner',
      key: keys[0],
      keys,
      position: `Синт-Должность ${n}`,
      in_orgchart: true,
      vacant: false,
      via_person: null,
      via_at: null,
    },
  ],
})

export const ownerRow = (n: number, keys = [ownerKey(n)]): ProcessOwners['rows'][number] => ({
  department: 'Синт-Департамент',
  block: '',
  position: `Синт-Должность ${n}`,
  owner_key: keys[0],
  keys,
  fio: 'Синт-Иванов И.И.',
  processes: [],
})

const build = (
  rows: Row[],
  stageCount: number,
  gates: typeof MC_GATES,
  flows: typeof DEVELOPER_FLOWS = [],
  conditions: typeof DEVELOPER_CONDITIONS = [],
): GridFixture => ({
  processes: rows.map(([number, owner]) =>
    modelNode(number, `Синт-Процесс ${number}`, gridOwner(owner)),
  ),
  stages: Array.from({ length: stageCount }, (_, i) => stage(70 + i, i + 1, `Синт-Этап ${i + 1}`)),
  gates: gates.map(([number, sources], i) =>
    gate(
      i + 1,
      69 + number,
      `G${i + 1}`,
      sources.map((s, j) => {
        const [source, condition_value_ids] = typeof s === 'string' ? [s, []] : s
        return gateArtifact(i * 10 + j, `Синт-Артефакт ${i}-${j}`, source, { condition_value_ids })
      }),
    ),
  ),
  processStages: rows
    .filter((r) => r[2].length > 0)
    .map(([number, , list]) =>
      processStages(
        number,
        list.map(([a, b]) => [69 + a, 69 + b]),
      ),
    ),
  owners: [...new Set(rows.map((r) => r[1]))].sort((a, b) => a - b).map((n) => ownerRow(n)),
  flows: flows.map(([source_number, target_number, condition_value_ids = []], i) =>
    flow(i + 1, `Синт-Выход ${i + 1}`, { source_number, target_number, condition_value_ids }),
  ),
  processConditions: conditions.map(([number, ids]) => processConditionsRow(number, ids)),
})

export const developerGrid = () =>
  build(DEVELOPER, 8, DEVELOPER_GATES, DEVELOPER_FLOWS, DEVELOPER_CONDITIONS)
export const mcGrid = () => build(MC, 4, MC_GATES)
