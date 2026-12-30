import type { Page } from '@playwright/test'
import type { ProcessNode } from '../../../src/api/processes'
import { toTree } from '../../fixtures/processes'
import { modelNode } from '../../fixtures/processModel'
import { conditionsFixture, processConditionsRow, scenariosFixture } from '../../fixtures/scenario'
import { developerGrid } from '../../fixtures/stageGrid'
import { DEMO_NAMES, gridRoles, gridStructure } from '../../fixtures/structure'
import { processStages, stage } from '../../fixtures/stages'
import { mockModelToolbar } from './modelToolbarMock'

/** Процессы, которых в демо-наборе нет: без этапа и без владельца, с длинными названиями. */
const EXTRA: ProcessNode[] = [
  modelNode('8', 'Синт-Прочее'),
  modelNode('8.1', 'Синт-Процесс без владельца с длинным названием для проверки переноса строк', {
    owner: null,
  }),
  modelNode('8.2', 'Синт-Процесс без этапа'),
  modelNode('8.3', 'Синт-Второй процесс без этапа'),
]

/**
 * «Этапы и гейты» (спринт 58): демо-набор Застройщика без названий и людей (34 процесса, 8 этапов,
 * 8 гейтов), процессы без владельца и без этапа; 4.1.1 и 5.2 действуют при своём значении условия. Связи — из демо-
 * набора; 5.2.1, его связь с 5.2.2 и его артефакт у G4 — только при «Синт-Москва» (31).
 */
export async function mockStageGrid(
  page: Page,
  {
    role = 'admin',
    empty = false,
    twelve = false,
    structure = false,
    names = false,
  }: {
    role?: 'admin' | 'viewer'
    empty?: boolean
    /** ещё четыре этапа без гейтов: 12 столбцов, процесс 8.2 — на трёх последних */
    twelve?: boolean
    /** роли процессов и оргструктура для разреза «По структуре» (спринт 60) */
    structure?: boolean
    /** названия демо-набора сервиса вместо «Синт-Процесс N» */
    names?: boolean
  } = {},
) {
  await mockModelToolbar(page, role)
  const grid = developerGrid()
  if (names)
    grid.processes = grid.processes.map((p) => ({ ...p, name: DEMO_NAMES[p.number] ?? p.name }))
  if (twelve) {
    for (let n = 9; n <= 12; n++)
      grid.stages.push(stage(69 + n, n, `Синт-Этап ${n} с длинным названием`))
    grid.processStages.push(processStages('8.2', [[79, 81]]))
  }
  await page.route('**/api/v1/processes/tree', (route) =>
    route.fulfill({ json: toTree([...grid.processes, ...EXTRA]) }),
  )
  await page.route('**/api/v1/processes/owners', (route) =>
    route.fulfill({ json: { import: null, rows: grid.owners, unmatched: [] } }),
  )
  await page.route('**/api/v1/process-model/structure', (route) =>
    route.fulfill({ json: structure ? gridStructure() : { import: null, blocks: [] } }),
  )
  await page.route('**/api/v1/process-model', (route) =>
    route.fulfill({
      json: {
        flows: grid.flows,
        outputs: [],
        artifacts: [],
        parties: [],
        control_points: [],
        process_points: [],
        conditions: conditionsFixture(),
        process_conditions: [
          processConditionsRow('4.1.1', [11]),
          processConditionsRow('5.2', [11]),
          processConditionsRow('5.2.1', [31]),
        ],
        scenarios: scenariosFixture(),
        stages: empty ? [] : grid.stages,
        gates: empty ? [] : grid.gates,
        process_stages: empty
          ? []
          : [
              ...grid.processStages,
              {
                process_number: '8.1',
                process_missing: false,
                intervals: [{ from_stage_id: 71, to_stage_id: 71, index: 1, total: 1 }],
              },
            ],
        process_roles: structure ? gridRoles(grid.processes) : [],
        owners_missing: [],
      },
    }),
  )
}
