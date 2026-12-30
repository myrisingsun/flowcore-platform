import type { Flow, ProcessRoles, ProcessStructure } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { modelNode } from './processModel'
import { flow } from './processes'
import { conditionsFixture, mulberry32, processConditionsRow, scenariosFixture } from './scenario'
import { gate, gateArtifact, processStages, stage } from './stages'
import { ownedBy, position, processRoles, role } from './structure'

/**
 * Целевой объём спринта 62: 200 процессов, 100 должностей, 400 связей, 8 этапов. У каждого процесса —
 * владелец и 3–6 ролей, у каждого пятого — условие. Данные случайные, зерно постоянное; «Синт-…».
 */
export const LARGE = { processes: 200, positions: 100, flows: 400, stages: 8 }

const keyOf = (n: number) => {
  const block = Math.floor(n / 20)
  const direction = Math.floor(n / 5) % 4
  return `Синт-Блок ${block + 1}|Синт-Направление ${block + 1}.${direction + 1}|Синт-Должность ${n + 1}`
}

function structure(): ProcessStructure {
  const keys = Array.from({ length: LARGE.positions }, (_, n) => keyOf(n))
  const parts = (depth: number, from: string[]) => [
    ...new Set(from.map((k) => k.split('|')[depth])),
  ]
  return {
    import: { id: 1, file_name: 'synthetic.xlsx', structure_date: null },
    blocks: parts(0, keys).map((block) => ({
      id: block,
      name: block,
      directions: parts(
        1,
        keys.filter((k) => k.startsWith(`${block}|`)),
      ).map((direction) => ({
        id: direction,
        name: direction,
        positions: keys
          .filter((k) => k.startsWith(`${block}|${direction}|`))
          .map((k) => position(k)),
      })),
    })),
  }
}

export function largeModel() {
  const rng = mulberry32(62)
  const int = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1))
  const groups = Array.from({ length: 10 }, (_, g) => `${g + 1}`)
  const numbers = Array.from(
    { length: LARGE.processes },
    (_, i) => `${groups[Math.floor(i / 20)]}.${(i % 20) + 1}`,
  )
  const processes: ProcessNode[] = [
    ...groups.map((g) => modelNode(g, `Синт-Группа ${g}`, ownedBy(keyOf(0)))),
    ...numbers.map((n) =>
      // последние пять должностей ролей не имеют: их столбцы и строки — пустые
      modelNode(n, `Синт-Процесс ${n} с обычным названием`, ownedBy(keyOf(int(0, 94)))),
    ),
  ]
  const spans = numbers.map((): [number, number] => {
    const start = int(1, LARGE.stages)
    return [start, Math.min(LARGE.stages, start + int(0, 2))]
  })
  const pairs = new Set<string>()
  while (pairs.size < LARGE.flows) {
    const [a, b] = [int(0, numbers.length - 1), int(0, numbers.length - 1)]
    if (a !== b && spans[a][0] <= spans[b][0]) pairs.add(`${a}>${b}`)
  }
  const flows: Flow[] = [...pairs].map((pair, i) => {
    const [a, b] = pair.split('>').map(Number)
    return flow(i + 1, `Синт-Выход ${i + 1}`, {
      source_number: numbers[a],
      target_number: numbers[b],
      condition_value_ids: i % 10 === 0 ? [11] : [],
    })
  })
  const roles: ProcessRoles[] = numbers.map((n) => {
    const codes = ['executor', 'participant', 'informed'] as const
    const taken = new Set<number>()
    while (taken.size < int(3, 6)) taken.add(int(0, 94))
    return processRoles(
      n,
      [...taken].map((k, i) => role(codes[i % 3], keyOf(k))),
    )
  })
  return {
    processes,
    structure: structure(),
    owners: [],
    model: {
      flows,
      outputs: [],
      artifacts: [],
      parties: [],
      control_points: [],
      process_points: [],
      conditions: conditionsFixture(),
      process_conditions: numbers
        .filter((_, i) => i % 5 === 0)
        .map((n) => processConditionsRow(n, [11])),
      scenarios: scenariosFixture(),
      stages: Array.from({ length: LARGE.stages }, (_, i) =>
        stage(70 + i, i + 1, `Синт-Этап ${i + 1}`),
      ),
      gates: Array.from({ length: LARGE.stages }, (_, i) =>
        gate(
          i + 1,
          70 + i,
          `G${i + 1}`,
          [0, 1, 2].map((j) =>
            gateArtifact(i * 10 + j, `Синт-Артефакт ${i}-${j}`, numbers[i * 20 + j]),
          ),
        ),
      ),
      process_stages: numbers.map((n, i) =>
        processStages(n, [[69 + spans[i][0], 69 + spans[i][1]]]),
      ),
      process_roles: roles,
      owners_missing: [],
    },
  }
}
