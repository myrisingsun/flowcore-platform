import type { Gate, ProcessModel, ProcessStructure } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { conditionLookup } from '../../src/features/process-model/conditions'
import { gateState } from '../../src/features/process-model/gates'
import { buildModelGraph } from '../../src/features/process-model/graph'
import { buildStageGrid } from '../../src/features/process-model/gridLayout'
import type { GridPagesInput } from '../../src/features/process-model/pdf/gridPages'
import { participantIds, raciMatrix, type RowsMode } from '../../src/features/process-model/raci'
import { buildStructure, type StructureLevel } from '../../src/features/process-model/structure'
import { buildStructureGrid } from '../../src/features/process-model/structureGrid'
import { modelNode } from './processModel'
import { flow, toTree } from './processes'
import { mulberry32 } from './scenario'
import { gate, gateArtifact, processStages, stage } from './stages'
import { developerGrid, demoConditions, mcGrid, type GridFixture } from './stageGrid'
import { largeModel } from './largeModel'
import { DEMO_SHAPE, shapeText } from './demoShape'
import {
  DEMO_NAMES,
  gridRoles,
  gridStructure,
  ownedBy,
  position,
  processRoles,
  role,
} from './structure'

/** Наборы для листов PDF сетки и матрицы (спринт 62): демо, целевой объём, случайные. «Синт-…». */

export interface ViewFixture {
  processes: ProcessNode[]
  owners: GridFixture['owners']
  structure: ProcessStructure
  model: Pick<
    ProcessModel,
    | 'flows'
    | 'conditions'
    | 'process_conditions'
    | 'stages'
    | 'gates'
    | 'process_stages'
    | 'process_roles'
  >
}

const demo = (f: GridFixture): ViewFixture => ({
  processes: f.processes,
  owners: f.owners,
  structure: gridStructure(),
  model: {
    flows: f.flows,
    conditions: demoConditions(),
    process_conditions: f.processConditions,
    stages: f.stages,
    gates: f.gates,
    process_stages: f.processStages,
    process_roles: gridRoles(f.processes),
  },
})
export const developerView = () => demo(developerGrid())
export const mcView = () => demo(mcGrid())
export const largeView = (): ViewFixture => largeModel() as unknown as ViewFixture

/** Матрица размера демо-набора Застройщика: 34 процесса, 9 блоков, 42 направления, 86 должностей. */
export function demoSizeView(): ViewFixture {
  const view = developerView()
  const keys: string[] = []
  const blocks = DEMO_SHAPE.map(([block, directions], b) => ({
    id: `блок ${b}`,
    name: shapeText(block),
    directions: directions.map(([direction, positions], d) => ({
      id: `направление ${b}.${d}`,
      name: shapeText(direction),
      positions: positions.map((shape, p) => {
        const key = `блок ${b}|направление ${b}.${d}|должность ${p}`
        keys.push(key)
        // половина должностей демо — вакансии
        return { ...position(key, p % 2), name: shapeText(shape) }
      }),
    })),
  }))
  const processes = view.processes.map((p, i) => ({
    ...p,
    name: DEMO_NAMES[p.number] ?? p.name,
    ...ownedBy(keys[i % keys.length]),
  }))
  const leaf = processes.filter((p) => p.number.includes('.'))
  return {
    ...view,
    processes,
    structure: { ...view.structure, blocks },
    model: {
      ...view.model,
      process_roles: leaf.map((p, i) =>
        processRoles(
          p.number,
          keys.filter((_, k) => k % leaf.length === i).map((key) => role('participant', key)),
        ),
      ),
    },
  }
}

const WORDS = [
  'Синт-Согласование',
  'проекта',
  'с',
  'исходно-разрешительной',
  'документации',
  'и',
  'делопроизводство',
  'сверхдлинноесловобезпробеловидефисов',
]

/** Случайная модель: до 60 процессов, 1–20 этапов, повторы, длинные названия, много связей. */
export function randomView(seed: number): ViewFixture {
  const rng = mulberry32(seed)
  const int = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1))
  const words = (n: number) =>
    Array.from({ length: n }, () => WORDS[int(0, WORDS.length - 1)]).join(' ')
  const stages = [1, 3, 8, 13, 20][seed % 5]
  const blocks = int(1, 4)
  const keys = Array.from({ length: int(1, 30) }, (_, n) => {
    const block = n % blocks
    return `Синт-Блок ${block}|Синт-Направление ${block}.${int(0, 2)}|Синт-Должность ${n} ${words(int(0, 4))}`
  })
  const key = () => keys[int(0, keys.length - 1)]
  const numbers = Array.from({ length: int(1, 60) }, (_, i) => `1.${i + 1}`)
  const processes = [
    modelNode('1', 'Синт-Группа', ownedBy(keys[0])),
    ...numbers.map((n) =>
      modelNode(
        n,
        `Синт-Процесс ${n} ${words(int(0, 9))}`,
        rng() < 0.1
          ? { owner: null, owner_key: null }
          : rng() < 0.1
            ? { owner: `Синт-Внешний владелец ${int(1, 3)}`, owner_key: null }
            : // у трети — один и тот же владелец: его строка выше листа
              ownedBy(rng() < 0.33 ? keys[0] : key()),
      ),
    ),
  ]
  const uniq = (depth: number, prefix: string) => [
    ...new Set(keys.filter((k) => k.startsWith(prefix)).map((k) => k.split('|')[depth])),
  ]
  const gates: Gate[] = Array.from({ length: stages }, (_, i) => i)
    .filter(() => rng() < 0.7)
    .map((i) =>
      gate(
        i + 1,
        70 + i,
        `G${i + 1}`,
        Array.from({ length: int(0, 4) }, (_, j) =>
          gateArtifact(i * 10 + j, `Синт-Артефакт ${i}-${j}`, numbers[int(0, numbers.length - 1)]),
        ),
      ),
    )
  return {
    processes,
    owners: [],
    structure: {
      import: { id: 1, file_name: 'synthetic.xlsx', structure_date: null },
      blocks: uniq(0, '').map((block) => ({
        id: block,
        name: block,
        directions: uniq(1, `${block}|`).map((direction) => ({
          id: direction,
          name: direction,
          positions: keys
            .filter((k) => k.startsWith(`${block}|${direction}|`))
            .map((k) => position(k)),
        })),
      })),
    },
    model: {
      flows: Array.from({ length: int(0, 90) }, (_, i) => {
        const [a, b] = [int(0, numbers.length - 1), int(0, numbers.length - 1)]
        return flow(i + 1, `Синт-Выход ${i + 1}`, {
          source_number: numbers[a],
          target_number: a === b ? '1' : numbers[b],
          condition_value_ids: rng() < 0.2 ? [11, 12, 21, 31] : [],
        })
      }),
      conditions: demoConditions(),
      process_conditions: [],
      stages: Array.from({ length: stages }, (_, i) =>
        stage(70 + i, i + 1, `Синт-Этап ${i + 1} ${words(int(0, 2))}`),
      ),
      gates,
      process_stages: numbers
        .filter(() => rng() < 0.9)
        .map((n) => {
          const from = int(1, stages)
          const to = int(from, stages)
          return processStages(n, [
            [69 + from, 69 + to],
            ...(to + 2 <= stages ? [[71 + to, 69 + stages] as [number, number]] : []),
          ])
        }),
      process_roles: numbers.map((n) =>
        processRoles(
          n,
          [...new Set(Array.from({ length: int(0, 5) }, key))].map((k, i) =>
            role((['executor', 'participant', 'informed'] as const)[i % 3], k),
          ),
        ),
      ),
    },
  }
}

export type Cut = 'owners' | StructureLevel

const NONE: ReadonlySet<string> = new Set()

/** Вход разбивки: разрез «По владельцам» — со связями, «По структуре» — без линий, как на экране. */
export function gridInput(
  { processes, owners, structure, model }: ViewFixture,
  cut: Cut,
  inactive = NONE,
): Omit<GridPagesInput, 'width' | 'height'> {
  const lookup = conditionLookup(model.conditions)
  const base = {
    processes,
    stages: model.stages,
    gates: model.gates,
    processStages: model.process_stages,
    conditions: new Map(model.process_conditions.map((c) => [c.process_number, c.value_ids])),
    lookup,
  }
  const context = {
    selection: new Map(),
    lookup,
    index: new Map(processes.map((p) => [p.number, p])),
    inactive,
  }
  return {
    model:
      cut === 'owners'
        ? buildStageGrid({ ...base, owners })
        : buildStructureGrid({
            ...base,
            nodes: buildStructure(structure, processes, model.process_roles),
            processRoles: model.process_roles,
            level: cut,
            toggled: new Map(),
            empty: false,
            inactive,
          }),
    edges: cut === 'owners' ? buildModelGraph(toTree(processes), model.flows).edges : [],
    flows: model.flows,
    lookup,
    gates: new Map(model.gates.map((g) => [g.id, gateState(g, context)])),
    inactive,
  }
}

export const matrixOf = (
  { processes, structure, model }: ViewFixture,
  level: StructureLevel,
  showEmpty = false,
  participants: string[] = [],
  rowsMode: RowsMode = 'processes',
) =>
  raciMatrix({
    rowsMode,
    gates: model.gates,
    gateStates: new Map(
      model.gates.map((g) => [
        g.id,
        gateState(g, {
          selection: new Map(),
          lookup: conditionLookup(model.conditions),
          index: new Map(processes.map((p) => [p.number, p])),
          inactive: NONE,
        }),
      ]),
    ),
    nodes: buildStructure(structure, processes, model.process_roles),
    processes,
    stages: model.stages,
    processStages: model.process_stages,
    level,
    inactive: NONE,
    showEmpty,
    participants,
  })

/** Участники всех уровней: блок со своей должностью, направление, должность — по кругу. */
export function mixedParticipants({ structure, processes, model }: ViewFixture): string[] {
  const nodes = buildStructure(structure, processes, model.process_roles)
  const ids = participantIds(nodes)
  const id = (node: { id: string }) => ids.get(node.id)![0]
  return nodes
    .filter((n) => !n.unmatched)
    .flatMap((block, i) => {
      const [direction] = block.children
      const own = direction?.children.slice(0, 2).map(id) ?? []
      return i % 3 === 0 ? [id(block), ...own] : i % 3 === 1 && direction ? [id(direction)] : own
    })
}
