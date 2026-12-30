import { positionNote } from '../src/features/process-model/gridNotes'
import { describe, expect, it } from 'vitest'
import type { PositionProcess } from '../src/api/reference'
import { modelChecks, withoutExecutor } from '../src/features/process-model/checks'
import { conditionLookup } from '../src/features/process-model/conditions'
import { gateState } from '../src/features/process-model/gates'
import { buildModelGraph } from '../src/features/process-model/graph'
import { buildStageGrid, layoutGrid } from '../src/features/process-model/gridLayout'
import { structureLinks } from '../src/features/process-model/gridLinks'
import {
  buildStructure,
  nodeRoles,
  positionByKey,
  positionGates,
  positionGroups,
  seniorRole,
  visibleNodes,
  type ModelRole,
  type StructureLevel,
} from '../src/features/process-model/structure'
import {
  buildStructureGrid,
  type StructureGridInput,
} from '../src/features/process-model/structureGrid'
import { positionProcessGroups } from '../src/features/structure/positionProcesses'
import { modelNode } from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'
import { conditionsFixture } from './fixtures/scenario'
import { gate, gateArtifact, processStages, STAGES } from './fixtures/stages'
import {
  ANALYST,
  DIRECTOR,
  DIRECTOR_TWIN,
  ENGINEER,
  GONE,
  ownedBy,
  processRoles,
  role,
  structureFixture,
  VACANT,
} from './fixtures/structure'

/** Разрез «По структуре» (спринт 60, ADR-48): чистые функции. Данные — «Синт-…». */

const PROCESSES = [
  modelNode('2', 'Синт-Группа', ownedBy(DIRECTOR)),
  // владелец — ключ-брат слитой должности; исполняют двое в разных блоках
  modelNode('2.1', 'Синт-Первый', ownedBy(DIRECTOR_TWIN)),
  // исполняют двое одного направления
  modelNode('2.2', 'Синт-Второй', ownedBy(ENGINEER)),
  // исполнителя нет, владелец записан текстом
  modelNode('2.3', 'Синт-Третий', { owner: 'Синт-Внешний владелец', owner_key: null }),
  // владельца нет в оргструктуре, исполнитель — тоже прежняя должность
  modelNode('2.4', 'Синт-Четвёртый', ownedBy(GONE, false)),
  // без этапа и без исполнителя
  modelNode('2.5', 'Синт-Пятый', ownedBy(ANALYST)),
]
const ROLES = [
  processRoles('2.1', [
    role('executor', ANALYST),
    role('executor', ENGINEER),
    role('participant', DIRECTOR),
    role('informed', VACANT),
  ]),
  processRoles('2.2', [role('executor', ANALYST), role('executor', VACANT)]),
  processRoles('2.4', [role('executor', GONE, false)]),
  // удалённого процесса в счётчиках быть не должно
  processRoles('2.99', [role('executor', ANALYST)], true),
]
const FLOWS = [flow(1, 'Синт-выход', { source_number: '2.1', target_number: '2.2' })]
const tree = () => buildStructure(structureFixture(), PROCESSES, ROLES)

const base: StructureGridInput = {
  processes: PROCESSES,
  stages: STAGES,
  gates: [],
  processStages: [
    processStages('2.1', [
      [71, 72],
      [74, 74],
    ]),
    processStages('2.2', [[72, 73]]),
    processStages('2.3', [[73, 73]]),
    processStages('2.4', [[73, 74]]),
  ],
  conditions: new Map(),
  lookup: conditionLookup(conditionsFixture()),
  nodes: tree(),
  processRoles: ROLES,
  level: 'block',
  toggled: new Map(),
  empty: false,
  inactive: new Set(),
}
const grid = (extra: Partial<StructureGridInput> = {}) => buildStructureGrid({ ...base, ...extra })
const titles = (g: ReturnType<typeof grid>) => g.rows.map((r) => r.title)
const cardsOf = (g: ReturnType<typeof grid>, title: string) =>
  g.rows
    .filter((r) => r.title === title)
    .flatMap((r) => r.items.map((c) => `${c.process.number}:${c.span.index} ${c.role ?? '—'}`))

describe('дерево и роли', () => {
  it('старшая роль: владеет → исполняет → участвует → информируется', () => {
    expect(seniorRole(['informed', 'participant', 'executor', 'owner'])).toBe('owner')
    expect(seniorRole(['informed', 'participant'])).toBe('participant')
    expect(seniorRole([])).toBeNull()
  })

  it('роли ищутся по всем ключам слитой должности; роли удалённых процессов не считаются', () => {
    const director = positionByKey(tree(), DIRECTOR_TWIN)!
    expect(director.key).toBe(DIRECTOR)
    expect([...director.roles]).toEqual([
      ['2', ['owner']],
      ['2.1', ['owner', 'participant']],
    ])
    expect([...positionByKey(tree(), ANALYST)!.roles.keys()]).toEqual(['2.1', '2.2', '2.5'])
    expect(positionByKey(tree(), 'Синт-Нет||Синт-Нет')).toBeNull()
    // должность вне оргструктуры — не выбор для паспорта
    expect(positionByKey(tree(), GONE)).toBeNull()
  })

  it('не потеряно ничего: прежние должности и владельцы-тексты — последней группой', () => {
    const last = tree().at(-1)!
    expect(last.name).toBe('Не сопоставлены с оргструктурой')
    expect(last.children.map((c) => c.name)).toEqual([
      'Синт-Прежняя должность',
      'Синт-Внешний владелец',
    ])
    expect([...nodeRoles(last)].map(([n, r]) => [n, r.role])).toEqual([
      ['2.4', 'owner'],
      ['2.3', 'owner'],
    ])
  })

  it('пустой id направления — законный: узлы разных блоков не сливаются', () => {
    const ids = tree().flatMap((b) => b.children.map((d) => d.id))
    expect(new Set(ids).size).toBe(ids.length)
    expect(tree()[0].children[0]).toMatchObject({ name: 'Руководство департамента' })
  })

  it('пустая оргструктура: владельцы и роли остаются в группе «Не сопоставлены»', () => {
    const nodes = buildStructure({ import: null, blocks: [] }, PROCESSES, ROLES)
    expect(nodes).toHaveLength(1)
    expect(nodeRoles(nodes[0]).size).toBe(6)
  })

  it('раскрытие: по уровню и по нажатию на узел', () => {
    const shown = (level: StructureLevel, toggled = new Map<string, boolean>()) =>
      visibleNodes(tree(), level, toggled).map(
        (v) => `${v.depth}${v.open ? '-' : '+'} ${v.node.name}`,
      )
    expect(shown('block').slice(0, 2)).toEqual(['0+ Синт-Деп 1', '0+ Синт-Деп 2'])
    expect(shown('direction').slice(0, 4)).toEqual([
      '0- Синт-Деп 1',
      '1+ Руководство департамента',
      '1+ Синт-Блок 1',
      '0- Синт-Деп 2',
    ])
    expect(shown('position').slice(0, 3)).toEqual([
      '0- Синт-Деп 1',
      '1- Руководство департамента',
      '2+ Синт-Директор',
    ])
    const first = tree()[0].id
    expect(shown('block', new Map([[first, true]])).slice(0, 4)).toEqual([
      '0- Синт-Деп 1',
      '1+ Руководство департамента',
      '1+ Синт-Блок 1',
      '0+ Синт-Деп 2',
    ])
    expect(shown('position', new Map([[first, false]]))[0]).toBe('0+ Синт-Деп 1')
  })
})

describe('строки сетки', () => {
  it('«Блок» — только верхние строки, затем «Не сопоставлены» и «Без исполнителя»', () => {
    const g = grid()
    expect(titles(g)).toEqual([
      'Синт-Деп 1',
      'Синт-Деп 2',
      'Не сопоставлены с оргструктурой',
      'Без исполнителя',
    ])
    // блок без ролей скрыт и посчитан
    expect(titles(grid({ empty: true }))).toContain('Синт-Деп 3')
  })

  it('«Должность» — все должности с ролями, с ФИО; вакансия подписана', () => {
    const g = grid({ level: 'position' })
    const people = g.rows.filter((r) => r.position).map((r) => [r.title, r.person])
    expect(people).toEqual([
      ['Синт-Директор', 'Синт-Первый И.И. и ещё 1'],
      ['Синт-Аналитик', 'Синт-Первый И.И.'],
      ['Синт-Эксперт', 'Вакансия'],
      ['Синт-Инженер', 'Синт-Первый И.И.'],
      ['Синт-Прежняя должность', 'Нет в оргструктуре'],
      ['Синт-Внешний владелец', 'Указан текстом'],
    ])
    // раскрытый узел — заголовок без карточек
    expect(g.rows[0]).toMatchObject({ title: 'Синт-Деп 1', open: true, items: [], caption: '' })
  })

  it('свёрнутая строка: каждый интервал процесса один раз, роль — старшая среди подчинённых', () => {
    const g = grid()
    // 2.1: директор владеет и участвует, аналитик исполняет, эксперт информируется
    expect(cardsOf(g, 'Синт-Деп 1')).toEqual(['2.1:1 owner', '2.1:2 owner', '2.2:1 executor'])
    expect(cardsOf(g, 'Синт-Деп 2')).toEqual(['2.2:1 owner', '2.1:1 executor', '2.1:2 executor'])
    for (const level of ['block', 'direction', 'position'] as const)
      for (const row of grid({ level }).rows) {
        const spans = row.items.map((c) => `${c.process.number}:${c.span.index}`)
        expect(new Set(spans).size).toBe(spans.length)
      }
    const card = g.rows[0].items.find((c) => c.process.number === '2.2')!
    expect(card.below).toBe(true)
    expect(card.roleFact).toBe('Роль: исполняет — подчинённые: Синт-Аналитик и ещё 1')
  })

  it('роль самой должности — без тени; все её роли названы', () => {
    const row = grid({ level: 'position' }).rows.find((r) => r.title === 'Синт-Директор')!
    expect(row.items[0]).toMatchObject({ role: 'owner', roleFact: 'Роль: владеет, участвует' })
    expect(row.items[0].below).toBeFalsy()
  })

  it('процесс с двумя исполнителями — в строках обоих', () => {
    const g = grid({ level: 'position' })
    expect(cardsOf(g, 'Синт-Аналитик')).toContain('2.1:1 executor')
    expect(cardsOf(g, 'Синт-Инженер')).toContain('2.1:1 executor')
  })

  it('подпись строки словами: нулевых ролей нет, у свёрнутой — «вместе с подчинёнными»', () => {
    expect(grid().rows[0].caption).toBe('владеет 3 · исполняет 1 · вместе с подчинёнными')
    const analyst = grid({ level: 'position' }).rows.find((r) => r.title === 'Синт-Аналитик')!
    expect(analyst.caption).toBe('владеет 1 · исполняет 2')
  })

  it('сценарий: недействующий процесс карточку сохраняет, в подписи не считается', () => {
    const g = grid({ inactive: new Set(['2.2']), level: 'position' })
    const analyst = g.rows.find((r) => r.title === 'Синт-Аналитик')!
    expect(cardsOf(g, 'Синт-Аналитик')).toContain('2.2:1 executor')
    expect(analyst.caption).toBe('владеет 1 · исполняет 1')
    // место под подпись — как без сценария: высота строки не меняется
    expect(analyst.base).toBe('владеет 1 · исполняет 2')
    const vacant = grid({ inactive: new Set(['2.1', '2.2']), level: 'position' }).rows.find(
      (r) => r.title === 'Синт-Эксперт',
    )!
    expect(vacant.caption).toBe('не действует')
  })

  it('«Скрыть неактивные»: те же процессы, что и в разрезе по владельцам', () => {
    const processes = PROCESSES.filter((p) => p.number !== '2.2')
    const numbers = (rows: readonly { items: readonly { process: { number: string } }[] }[]) =>
      [...new Set(rows.flatMap((r) => r.items.map((c) => c.process.number)))].sort()
    const g = grid({ processes })
    expect(numbers(g.rows)).toEqual(
      numbers(buildStageGrid({ ...base, processes, owners: [] }).rows),
    )
    expect(g.unstaged.map((p) => p.number)).toEqual(['2.5'])
    // строка, чьи процессы скрыты сценарием, — не «без ролей»
    expect(g.hidden).toEqual({ block: 1, direction: 0, position: 0 })
  })

  it('«Без исполнителя»: число — как в «Проверке модели»; строка владельца остаётся', () => {
    const g = grid()
    const row = g.rows.at(-1)!
    expect(row.title).toBe('Без исполнителя')
    const checks = modelChecks({
      tree: toTree(PROCESSES),
      flows: [],
      outputs: [],
      points: [],
      links: [],
      processRoles: ROLES,
    })
    const found = [...checks.warnings, ...checks.info].find((c) => c.kind === 'no-executor')!
    expect(row.count).toBe(found.items.length)
    expect(withoutExecutor(PROCESSES, ROLES).map((p) => p.number)).toEqual(['2.3', '2.5'])
    // 2.5 без этапа: в числе есть, карточки нет — сказано подписью
    expect(row.items.map((c) => c.process.number)).toEqual(['2.3'])
    expect(row.caption).toBe('без этапа 1')
    expect(cardsOf(g, 'Не сопоставлены с оргструктурой')).toContain('2.3:1 owner')
    const all = PROCESSES.map((p) => processRoles(p.number, [role('executor', ANALYST)]))
    expect(titles(grid({ processRoles: all }))).not.toContain('Без исполнителя')
  })

  it('процессы сетки — те же, что в разрезе по владельцам, на любом уровне', () => {
    const owners = buildStageGrid({ ...base, owners: [] })
    const seen = (rows: readonly { items: readonly { process: { number: string } }[] }[]) =>
      new Set(rows.flatMap((r) => r.items.map((c) => c.process.number)))
    for (const level of ['block', 'direction', 'position'] as const)
      expect(seen(grid({ level }).rows)).toEqual(seen(owners.rows))
    expect(grid().unstaged).toEqual(owners.unstaged)
  })

  it('скрыто без ролей — столько строк, сколько флажок добавит на этом уровне', () => {
    const expected = {
      block: { block: 1, direction: 0, position: 0 },
      direction: { block: 1, direction: 1, position: 0 },
      position: { block: 1, direction: 1, position: 2 },
    }
    for (const level of ['block', 'direction', 'position'] as const) {
      const g = grid({ level })
      expect(g.hidden).toEqual(expected[level])
      const added = grid({ level, empty: true }).rows.length - g.rows.length
      expect(added).toBe(Object.values(g.hidden).reduce((a, b) => a + b))
    }
    // раскрытый нажатием блок — тоже
    const second = tree()[1].id
    const direction = tree()[1].children[0].id
    const toggled = new Map([
      [second, true],
      [direction, true],
    ])
    expect(grid({ toggled }).hidden).toEqual({ block: 1, direction: 0, position: 1 })
  })

  it('место строки в структуре: одноимённые узлы и должности различимы', () => {
    const g = grid({ level: 'position' })
    expect(g.rows.find((r) => r.title === 'Синт-Блок 1')!.path).toEqual(['Синт-Деп 1'])
    expect(g.rows.find((r) => r.title === 'Синт-Инженер')!.path).toEqual([
      'Синт-Деп 2',
      'Синт-Блок 2',
    ])
    expect(g.rows[0].path).toEqual([])
  })

  it('свёрнутый узел знает свои должности, раскрытый — нет', () => {
    expect(grid().rows[0].holds.has(DIRECTOR)).toBe(true)
    expect(grid().rows[1].holds.has(DIRECTOR)).toBe(false)
    expect(grid({ level: 'direction' }).rows[0].holds.size).toBe(0)
  })

  it('«Без исполнителя» при сценарии: сколько из них не действует; место отведено заранее', () => {
    const row = grid({ inactive: new Set(['2.3']) }).rows.at(-1)!
    expect(row.count).toBe(2)
    expect(row.caption).toBe('из них не действуют 1 · без этапа 1')
    expect(row.base).toBe(grid().rows.at(-1)!.base)
    expect(row.base).toBe('из них скрыто сценарием 2 · без этапа 1')
    // «Скрыть неактивные»: число прежнее, карточек скрытых нет, место то же
    const off = PROCESSES.filter((p) => p.number === '2.3' || p.number === '2.5')
    for (const concealed of [off.slice(0, 1), off]) {
      const inactive = new Set(concealed.map((p) => p.number))
      const processes = PROCESSES.filter((p) => !inactive.has(p.number))
      const hidden = grid({ inactive, processes, concealed }).rows.at(-1)!
      expect(hidden).toMatchObject({ count: 2, items: [], base: row.base })
      expect(hidden.caption).toBe(
        concealed.length === 1
          ? 'из них скрыто сценарием 1 · без этапа 1'
          : 'из них скрыто сценарием 2',
      )
    }
  })
})

describe('линии выбранного процесса', () => {
  const graph = buildModelGraph(toTree(PROCESSES), FLOWS)
  const links = (
    extra: Partial<StructureGridInput>,
    selected: string | null = '2.1',
    flows = FLOWS,
  ) =>
    structureLinks(
      layoutGrid(grid(extra).rows),
      buildModelGraph(toTree(PROCESSES), flows).edges,
      flows,
      base.lookup,
      selected,
    )
  const rowOf = (g: ReturnType<typeof grid>, id: string) =>
    g.rows.find((r) => r.items.some((c) => c.id === id))?.title

  it('в спокойном состоянии линий нет', () => {
    expect(links({ level: 'position' }, null)).toEqual([])
    expect(graph.edges).toHaveLength(1)
  })

  it('к каждому исполнителю источника и приёмника; у линий разные id и общая связь', () => {
    const g = grid({ level: 'position' })
    const found = links({ level: 'position' })
    expect(found.map((l) => [rowOf(g, l.source), rowOf(g, l.target)])).toEqual([
      ['Синт-Аналитик', 'Синт-Аналитик'],
      ['Синт-Аналитик', 'Синт-Эксперт'],
      ['Синт-Инженер', 'Синт-Аналитик'],
      ['Синт-Инженер', 'Синт-Эксперт'],
    ])
    expect(new Set(found.map((l) => l.id)).size).toBe(4)
    expect(new Set(found.map((l) => l.edge))).toEqual(new Set(['2.1>2.2']))
  })

  it('исполнители одной свёрнутой строки — одна линия', () => {
    const g = grid()
    expect(links({}).map((l) => [rowOf(g, l.source), rowOf(g, l.target)])).toEqual([
      ['Синт-Деп 1', 'Синт-Деп 1'],
      ['Синт-Деп 2', 'Синт-Деп 1'],
    ])
  })

  it('исполнителя нет — от строки «Без исполнителя»', () => {
    const flows = [flow(1, 'Синт-выход', { source_number: '2.3', target_number: '2.2' })]
    const g = grid()
    expect(links({}, '2.2', flows).map((l) => rowOf(g, l.source))).toEqual(['Без исполнителя'])
    expect(g.rows.at(-1)!.items.map((c) => c.id)).toContain(links({}, '2.2', flows)[0].source)
  })
})

describe('паспорт должности', () => {
  /** ответ сервера для окна без функциональной матрицы: роли по всем ключам */
  const CARD_ROLES: PositionProcess[] = [
    {
      number: '2',
      name: 'Синт-Группа',
      map_code: null,
      role: 'process_owner',
      roles: ['process_owner'],
    },
    {
      number: '2.1',
      name: 'Синт-Первый',
      map_code: null,
      role: 'process_owner',
      roles: ['process_owner', 'process_participant', 'process_manager'],
    },
    {
      number: '2.2',
      name: 'Синт-Второй',
      map_code: null,
      role: 'process_manager',
      roles: ['process_manager'],
    },
  ]
  const numbers = (groups: ReturnType<typeof positionGroups>) =>
    (['result', 'executor', 'participant', 'informed'] as const).map((key) =>
      groups[key].map((p) => p.number),
    )
  const passport = () =>
    numbers(
      positionGroups(
        positionByKey(tree(), DIRECTOR)!,
        new Map(PROCESSES.map((p) => [p.number, p])),
      ),
    )

  it('роли из карточки процесса: процессы в каждой роли — как в окне должности', () => {
    // менеджер и методолог в окне — отдельным блоком
    expect(passport()).toEqual(numbers(positionProcessGroups(CARD_ROLES)))
    expect(passport()).toEqual([['2', '2.1'], [], [], []])
  })

  it('роли функциональной матрицы есть в окне должности, а в паспорте их нет', () => {
    const matrix = (number: string, role: 'owner' | 'participant'): PositionProcess => ({
      number,
      name: `Синт-Процесс ${number}`,
      map_code: null,
      role,
      roles: [role],
    })
    const window = [...CARD_ROLES, matrix('2.3', 'owner'), matrix('2.4', 'participant')]
    expect(numbers(positionProcessGroups(window))).toEqual([['2', '2.1', '2.3'], [], ['2.4'], []])
    expect(passport()).toEqual([['2', '2.1'], [], [], []])
  })

  it('гейты: обязательные документы процессов должности при выбранном сценарии', () => {
    const lookup = base.lookup
    const gates = [
      gate(1, 72, 'G1', [gateArtifact(1, 'Синт-Акт', '2.1'), gateArtifact(2, 'Синт-Отчёт', '2.3')]),
      gate(2, 73, 'G2', [gateArtifact(3, 'Синт-План', '2.2', { condition_value_ids: [11] })]),
    ]
    const index = new Map(PROCESSES.map((p) => [p.number, p]))
    const states = (selection: Map<number, number>) =>
      new Map(
        gates.map((g) => [g.id, gateState(g, { selection, lookup, index, inactive: new Set() })]),
      )
    const codes = (selection: Map<number, number>) =>
      positionGates(positionByKey(tree(), ANALYST)!, gates, states(selection)).map((g) => [
        g.gate.code,
        g.items.map((i) => i.artifact.name),
      ])
    expect(codes(new Map())).toEqual([
      ['G1', ['Синт-Акт']],
      ['G2', ['Синт-План']],
    ])
    const condition = lookup.values.get(11)!.condition_id
    const other = lookup.conditions.get(condition)!.values.find((v) => v.id !== 11)!.id
    expect(codes(new Map([[condition, other]]))).toEqual([['G1', ['Синт-Акт']]])
    // влияют те, кто владеет или исполняет: «участвует» и «информируется» — нет
    const all = states(new Map())
    expect(positionGates(positionByKey(tree(), VACANT)!, gates.slice(0, 1), all)).toEqual([])
    const only = (roles: ModelRole[]) =>
      positionGates({ roles: new Map([['2.1', roles]]) }, gates, all).map((g) => g.gate.code)
    expect(only(['participant', 'informed'])).toEqual([])
    expect(only(['owner'])).toEqual(['G1'])
    expect(only(['executor', 'informed'])).toEqual(['G1'])
  })

  it('пояснение: гейты названы, только если они есть', () => {
    expect(positionNote(['informed'], [])).toBe('Выбрана должность: информируется 1')
    expect(positionNote(['owner'], ['G1'])).toBe(
      'Выбрана должность: владеет 1. Влияет на гейты: G1',
    )
  })
})
