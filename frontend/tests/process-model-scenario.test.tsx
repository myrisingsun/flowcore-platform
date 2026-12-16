import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Flow, ProcessConditions } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import type { ChartTheme } from '../src/features/orgchart/theme'
import { legendSamples, scenarioText } from '../src/features/process-model/captions'
import {
  conditionGroups,
  conditionLookup,
  conditionsText,
  scenarioSelection,
  scenarioValues,
  selectionIds,
  selectionOf,
  selectionText,
  type Selection,
} from '../src/features/process-model/conditions'
import { buildModelGraph } from '../src/features/process-model/graph'
import { buildModelLayout } from '../src/features/process-model/layout'
import { ModelContent } from '../src/features/process-model/ModelSvg'
import {
  hideInactive,
  levelScenario,
  scenarioActivity,
  type Activity,
} from '../src/features/process-model/scenario'
import {
  EMPTY_URL_STATE,
  readModelUrl,
  writeModelUrl,
  type ModelUrlState,
} from '../src/features/process-model/urlState'
import { flatten } from '../src/features/processes/model'
import { flow } from './fixtures/processes'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  modelTreeFixture,
  syntheticModel,
} from './fixtures/processModel'
import {
  conditionsFixture,
  mulberry32,
  processConditionsRow,
  randomScenario,
  scenariosFixture,
  shuffle,
} from './fixtures/scenario'

/**
 * Условия и сценарии процессной модели (спринт 39, ADR-29): чистая функция активности
 * (`scenario.ts`) — случаи и свойства на случайных данных с фиксированным зерном, сценарий на
 * уровне схемы, «Скрыть неактивные», адрес страницы, статичная разметка для PDF. Данные
 * синтетические — «Синт-…».
 */

const lookup = conditionLookup(conditionsFixture())
const sel = (...pairs: Array<[number, number]>): Selection => new Map(pairs)

const tree = analysisTreeFixture()
const processes = flatten(tree)

/**
 * Условия: 2.3 — генподряд собственный (11); 2.3.2 — паркинг нет (22); 2.8 — собственный и
 * паркинг есть (11, 21); строка «разрыва» 4.4 и строка удалённого 2.8 — не действуют. Связь 1
 * (2.1 → 2.2) — паркинг есть (21); связь 14 (1.1 → 2.1) — генподряд внешний (12); связь 50 —
 * вторая связь пары 2.3 → 2.4, паркинг нет (22).
 */
const CONDITIONS: ProcessConditions[] = [
  processConditionsRow('2.3', [11]),
  processConditionsRow('2.3.2', [22]),
  processConditionsRow('2.8', [11, 21]),
  processConditionsRow('4.4', [12], true),
  processConditionsRow('2.8', [12], true),
]
const flows: Flow[] = [
  ...analysisFlowsFixture().map((f) =>
    f.id === 1
      ? { ...f, condition_value_ids: [21] }
      : f.id === 14
        ? { ...f, condition_value_ids: [12] }
        : f,
  ),
  flow(50, 'Синт-выход 50', {
    source_number: '2.3',
    target_number: '2.4',
    condition_value_ids: [22],
  }),
]
const activityOf = (
  selection: Selection,
  extra: Partial<Parameters<typeof scenarioActivity>[0]> = {},
) =>
  scenarioActivity({ processes, flows, processConditions: CONDITIONS, lookup, ...extra }, selection)
const sorted = (set: ReadonlySet<string | number>) => [...set].map(String).sort()

describe('сценарий: активность процессов и связей', () => {
  it('пустой выбор — активно всё', () => {
    const a = activityOf(sel())
    expect(a.inactiveProcesses.size).toBe(0)
    expect(a.inactiveFlows.size).toBe(0)
    expect(a.failing.size).toBe(0)
  })

  it('значение не из набора процесса — процесс и вся его ветка неактивны; связи с ними — тоже', () => {
    const a = activityOf(sel([1, 12]))
    expect(sorted(a.inactiveProcesses)).toEqual(
      ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2', '2.8'].sort(),
    )
    // свои условия не выполнены только у 2.3 и 2.8; подпроцессы — по предку
    expect([...a.failing.keys()].sort()).toEqual(['2.3', '2.8'])
    expect(a.failing.get('2.3')).toEqual([1])
    // связи с концами в неактивных ветках, в том числе с внешней стороной и подпроцессами
    for (const id of [2, 3, 4, 5, 6, 7, 11, 12, 13, 18, 26, 30, 40, 41, 42, 43])
      expect(a.inactiveFlows.has(id), `связь ${id}`).toBe(true)
    // связь 14 — внешний генподряд: её условие выполнено
    expect(a.inactiveFlows.has(14)).toBe(false)
    expect(a.inactiveFlows.has(1)).toBe(false)
  })

  it('значение из набора — активен; невыбранное условие не ограничивает', () => {
    const a = activityOf(sel([1, 11]))
    expect(a.inactiveProcesses.size).toBe(0)
    // связь 14 требует «внешний»
    expect(sorted(a.inactiveFlows)).toEqual(['14'])
  })

  it('процесс с двумя условиями — по каждому; называются невыполненные условия', () => {
    const a = activityOf(sel([1, 11], [2, 22]))
    expect(a.inactiveProcesses.has('2.8')).toBe(true)
    expect(a.failing.get('2.8')).toEqual([2])
    // 2.3.2 требует «нет» — активен; связь 1 требует «есть» — неактивна
    expect(a.inactiveProcesses.has('2.3.2')).toBe(false)
    expect(a.inactiveFlows.has(1)).toBe(true)
    const b = activityOf(sel([1, 12], [2, 21]))
    expect(b.failing.get('2.8')).toEqual([1])
    expect(b.inactiveProcesses.has('2.3.2')).toBe(true)
  })

  it('«разрыв» на конце связи и строки удалённых процессов не делают неактивным', () => {
    // связь 31: 4.7 (нет в перечне) → 2.9
    const a = activityOf(sel([1, 12]))
    expect(a.inactiveFlows.has(31)).toBe(false)
    expect(a.inactiveProcesses.has('4.4')).toBe(false)
    // у связи свой «разрыв» к номеру неактивной ветки: конец не процесс перечня — активен
    const broken = flows.map((f) =>
      f.id === 31 ? { ...f, target_number: '2.3.9', target_missing: true } : f,
    )
    expect(activityOf(sel([1, 12]), { flows: broken }).inactiveFlows.has(31)).toBe(false)
  })

  it('значение, которого нет в справочнике, и чужое условие — без ошибки', () => {
    const odd = [processConditionsRow('2.1', [999]), ...CONDITIONS]
    const a = activityOf(sel([1, 12], [7, 70]), { processConditions: odd })
    expect(a.inactiveProcesses.has('2.1')).toBe(false)
  })

  it('сирота: предок — по началу номера, пропуск в цепочке не обрывает наследование', () => {
    // «2.1» неактивен, «2.1.5» нет в перечне, «2.1.5.1» есть: он неактивен по «2.1»
    const processes = [{ number: '2.1' }, { number: '2.1.5.1' }, { number: '2.10' }]
    const a = scenarioActivity(
      {
        processes,
        flows: [
          flow(41, 'Синт-связь', { source_number: '2.1.5.1', target_number: '2.10' }),
          flow(42, 'Синт-выход', { source_number: '2.10' }),
        ],
        processConditions: [processConditionsRow('2.1', [11])],
        lookup,
      },
      sel([1, 12]),
    )
    // «2.10» — не потомок «2.1»: начало номера сравнивается по частям, а не по строке
    expect(sorted(a.inactiveProcesses)).toEqual(['2.1', '2.1.5.1'])
    expect(sorted(a.inactiveFlows)).toEqual(['41'])
  })
})

// ---------- свойства ----------

interface Sample {
  label: string
  processes: ProcessNode[]
  input: Parameters<typeof scenarioActivity>[0]
  selection: Map<number, number>
}

const SAMPLES: Sample[] = Array.from({ length: 40 }, (_, i) => {
  const rng = mulberry32(3900 + i)
  const base =
    i % 2 === 0
      ? { tree: modelTreeFixture(), flows: analysisFlowsFixture() }
      : syntheticModel(120 + i, 200)
  const all = flatten(base.tree)
  // вторые связи тех же пар: стрелки из нескольких связей (смешанная активность)
  const paired = [
    ...base.flows,
    ...base.flows.slice(0, 20).map((f) => ({ ...f, id: f.id + 10000 })),
  ]
  const random = randomScenario(rng, all, paired)
  return {
    label: `зерно ${3900 + i}`,
    processes: all,
    input: {
      processes: all,
      flows: random.flows,
      processConditions: random.processConditions,
      lookup: conditionLookup(random.conditions),
    },
    selection: random.selection,
  }
})

const forAll = (check: (s: Sample) => void) => {
  for (const s of SAMPLES) {
    try {
      check(s)
    } catch (error) {
      throw new Error(`${s.label}: ${(error as Error).message}`, { cause: error })
    }
  }
}

const snapshot = (a: Activity) => ({
  processes: sorted(a.inactiveProcesses),
  flows: sorted(a.inactiveFlows),
  failing: [...a.failing].sort((x, y) => (x[0] < y[0] ? -1 : 1)),
})

describe('сценарий: свойства на случайных данных', () => {
  it('набор случаев покрывает неактивные процессы, связи и смешанные стрелки', () => {
    const results = SAMPLES.map((s) => scenarioActivity(s.input, s.selection))
    expect(results.some((a) => a.inactiveProcesses.size > 0)).toBe(true)
    expect(results.some((a) => a.inactiveFlows.size > 0)).toBe(true)
    expect(SAMPLES.some((s) => s.selection.size === 0)).toBe(true)
    const mixed = SAMPLES.some((s, i) => {
      const graph = buildModelGraph(
        i % 2 === 0 ? modelTreeFixture() : syntheticModel(120 + i, 200).tree,
        s.input.flows as Flow[],
      )
      return levelScenario(graph, results[i]).mixedEdges.size > 0
    })
    expect(mixed).toBe(true)
  })

  it('пустой выбор — активно всё', () => {
    forAll((s) => {
      const a = scenarioActivity(s.input, new Map())
      expect(a.inactiveProcesses.size).toBe(0)
      expect(a.inactiveFlows.size).toBe(0)
    })
  })

  it('добавление выбора ничего не активирует (монотонность)', () => {
    forAll((s) => {
      const rng = mulberry32(s.processes.length)
      const conditions = [...s.input.lookup.conditions.values()]
      // выбор растёт по одному условию: каждый следующий — надмножество предыдущего
      let current = new Map<number, number>()
      let before = scenarioActivity(s.input, current)
      for (const c of shuffle(rng, conditions)) {
        const next = new Map(current)
        next.set(c.id, c.values[Math.floor(rng() * c.values.length)].id)
        const after = scenarioActivity(s.input, next)
        for (const n of before.inactiveProcesses) expect(after.inactiveProcesses.has(n)).toBe(true)
        for (const f of before.inactiveFlows) expect(after.inactiveFlows.has(f)).toBe(true)
        current = next
        before = after
      }
    })
  })

  it('результат не зависит от порядка входных данных', () => {
    forAll((s) => {
      const rng = mulberry32(s.processes.length + 7)
      const base = snapshot(scenarioActivity(s.input, s.selection))
      for (let k = 0; k < 3; k++) {
        const shuffled = {
          ...s.input,
          processes: shuffle(rng, s.input.processes),
          flows: shuffle(rng, s.input.flows).map((f) => ({
            ...f,
            condition_value_ids: shuffle(rng, f.condition_value_ids),
          })),
          processConditions: shuffle(rng, s.input.processConditions),
          lookup: conditionLookup(shuffle(rng, [...s.input.lookup.conditions.values()])),
        }
        const selection = new Map(shuffle(rng, [...s.selection]))
        expect(snapshot(scenarioActivity(shuffled, selection))).toEqual(base)
      }
    })
  })

  it('неактивный процесс — неактивны все его подпроцессы; связь с неактивным концом неактивна', () => {
    forAll((s) => {
      const a = scenarioActivity(s.input, s.selection)
      for (const p of s.processes)
        for (const q of s.processes)
          if (p.number.startsWith(`${q.number}.`) && a.inactiveProcesses.has(q.number))
            expect(a.inactiveProcesses.has(p.number)).toBe(true)
      for (const f of s.input.flows) {
        const end = (n: string | null, missing: boolean) =>
          n !== null && !missing && a.inactiveProcesses.has(n)
        if (end(f.source_number, f.source_missing) || end(f.target_number, f.target_missing))
          expect(a.inactiveFlows.has(f.id)).toBe(true)
      }
    })
  })
})

// ---------- уровень схемы ----------

describe('сценарий на схеме по связям', () => {
  const graph = buildModelGraph(tree, flows)

  it('узел неактивен, если неактивен его процесс — в том числе по родителю', () => {
    // генподряд внешний: свои условия не выполнены у 2.3 и 2.8; 2.3.1, 2.3.1.1, 2.3.1.2 и 2.3.2 —
    // узлы схемы, неактивны по родителю 2.3
    const level = levelScenario(graph, activityOf(sel([1, 12])))
    expect(sorted(level.inactiveNodes)).toEqual(
      ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2', '2.8'].sort(),
    )
    // соседняя ветка (2.1.2 → 2.3.1) и номер «2.30» — не потомки 2.3
    expect(level.inactiveNodes.has('2.1')).toBe(false)
    expect(graph.nodes.some((n) => n.number === '2.1.2')).toBe(true)
    expect(level.inactiveNodes.has('2.1.2')).toBe(false)
    // «2.30» начинается с «2.3», но предок — по сегментам номера, а не по началу строки
    const wider = activityOf(sel([1, 12]), {
      processes: [...processes, { number: '2.30' }, { number: '2.30.1' }],
    })
    expect(wider.inactiveProcesses.has('2.3')).toBe(true)
    expect(wider.inactiveProcesses.has('2.30')).toBe(false)
    expect(wider.inactiveProcesses.has('2.30.1')).toBe(false)
  })

  it('стрелка неактивна по своим условиям, даже когда оба конца активны', () => {
    // паркинг нет: связь 1 (паркинг есть) не выполнена; 2.1 и 2.2 активны
    const level = levelScenario(graph, activityOf(sel([2, 22])))
    expect(level.inactiveNodes.has('2.1')).toBe(false)
    expect(level.inactiveNodes.has('2.2')).toBe(false)
    expect(level.inactiveEdges.has('2.1>2.2')).toBe(true)
  })

  it('стрелка неактивна при неактивном конце', () => {
    // 2.1.2 активен, 2.3.1 неактивен по родителю 2.3 — стрелка 2.1.2 → 2.3.1 неактивна
    const level = levelScenario(graph, activityOf(sel([1, 12])))
    expect(level.inactiveNodes.has('2.1.2')).toBe(false)
    expect(level.inactiveEdges.has('2.1.2>2.3.1')).toBe(true)
    expect(level.inactiveEdges.has('2.3>2.4')).toBe(true)
    expect(level.mixedEdges.has('2.3>2.4')).toBe(false)
  })

  it('стрелка нескольких связей — «активных / всего»; подпроцессы узла — N из M', () => {
    // паркинг есть: связь 50 (паркинг нет) неактивна — у 2.3 → 2.4 активна 1 из 2;
    // 2.3.2 (паркинг нет) неактивен — у 2.3 активен 1 подпроцесс из 2
    const level = levelScenario(graph, activityOf(sel([2, 21])))
    expect(graph.edges.find((e) => e.id === '2.3>2.4')?.flowIds).toEqual([3, 50])
    expect(level.mixedEdges.get('2.3>2.4')).toEqual({ active: 1, total: 2 })
    expect(level.inactiveEdges.has('2.3>2.4')).toBe(false)
    expect(level.subprocesses.get('2.3')).toEqual({ active: 1, total: 2 })
    expect(sorted(level.inactiveNodes)).toEqual(['2.3.2'])
    // неактивный узел — без счётчика подпроцессов
    expect(levelScenario(graph, activityOf(sel([1, 12]))).subprocesses.has('2.3')).toBe(false)
  })

  it('сценарий не меняет граф и раскладку', () => {
    const fields = new Set(['owner', 'io', 'external', 'points'] as const)
    const frozen = JSON.stringify(graph)
    const before = buildModelLayout(graph, { fields })
    for (const selection of [sel([1, 12]), sel([2, 21]), sel([1, 11], [2, 22], [3, 31])])
      levelScenario(graph, activityOf(selection))
    expect(JSON.stringify(graph)).toBe(frozen)
    expect(buildModelLayout(graph, { fields })).toEqual(before)
  })

  it('«Скрыть неактивные»: без неактивных узлов и стрелок; раскладка — заново', () => {
    const a = activityOf(sel([1, 12]))
    const hidden = hideInactive(graph, a)
    const numbers = hidden.nodes.map((n) => n.number)
    for (const off of ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2', '2.8'])
      expect(numbers).not.toContain(off)
    // скрыты только неактивные узлы: активные остаются все
    expect(numbers).toEqual(
      graph.nodes.filter((n) => !a.inactiveProcesses.has(n.number)).map((n) => n.number),
    )
    for (const n of hidden.nodes) {
      expect(a.inactiveProcesses.has(n.number)).toBe(false)
      for (const item of [...n.inputs, ...n.outgoing])
        expect(a.inactiveFlows.has(item.flowId)).toBe(false)
    }
    for (const e of hidden.edges) {
      expect(numbers).toContain(e.source)
      expect(numbers).toContain(e.target)
      expect(e.flowIds.length).toBeGreaterThan(0)
      expect(e.count).toBe(e.flowIds.length)
      for (const id of e.flowIds) expect(a.inactiveFlows.has(id)).toBe(false)
    }
    // активный процесс, у которого остались только неактивные связи, — узел без стрелок и
    // без входов и выходов: 2.1.2 связан лишь с неактивным 2.3.1
    expect(numbers).toContain('2.1.2')
    const lone = hidden.nodes.find((n) => n.number === '2.1.2')
    expect(lone?.inputs).toEqual([])
    expect(lone?.outgoing).toEqual([])
    expect(hidden.edges.some((e) => e.source === '2.1.2' || e.target === '2.1.2')).toBe(false)
    // стрелки — те же, что у графа только по активным связям (без неактивных узлов)
    const active = buildModelGraph(
      tree,
      flows.filter((f) => !a.inactiveFlows.has(f.id)),
    )
    expect(hidden.edges.map((e) => [e.id, e.flowIds, e.count, e.back])).toEqual(
      active.edges.map((e) => [e.id, e.flowIds, e.count, e.back]),
    )
    const layout = buildModelLayout(hidden)
    expect(layout.nodes.map((n) => n.number)).toEqual(numbers)
    expect(layout.edges.map((e) => e.id)).toEqual(hidden.edges.map((e) => e.id))
    expect(hidden.unlinked).toBe(graph.unlinked)
    // стрелка со смешанной активностью остаётся с активными связями: паркинг есть — из связей 3 и
    // 50 пары 2.3 → 2.4 активна только 3
    const parking = hideInactive(graph, activityOf(sel([2, 21])))
    expect(parking.edges.find((e) => e.id === '2.3>2.4')).toMatchObject({
      flowIds: [3],
      count: 1,
    })
  })

  it('«Скрыть неактивные», когда неактивно всё: узлов и стрелок нет — раскладка пустая', () => {
    // все процессы с условием «генподряд собственный», выбран «внешний»
    const all = processes
      .filter((p) => p.depth === 1)
      .map((p) => processConditionsRow(p.number, [11]))
    const a = activityOf(sel([1, 12]), { processConditions: all })
    // и «разрыв» 4.7 → 2.9, и связи с внешней стороной — у них неактивен конец-процесс
    expect(a.inactiveFlows.size).toBe(flows.length)
    const hidden = hideInactive(graph, a)
    expect(hidden.nodes).toEqual([])
    expect(hidden.edges).toEqual([])
    expect(buildModelLayout(hidden).nodes).toEqual([])
  })
})

// ---------- справочник и выбор ----------

describe('условия: подписи и выбор', () => {
  it('условия элемента — по условиям в порядке справочника', () => {
    expect(conditionsText([21, 12, 11, 999], lookup)).toBe(
      'Синт-Генподряд: Синт-собственный, Синт-внешний; Синт-Паркинг: Синт-есть',
    )
    expect(conditionsText([], lookup)).toBeNull()
    expect(conditionGroups([22], lookup).map((g) => g.condition.id)).toEqual([2])
  })

  it('выбор из адреса: неизвестные id отброшены, у условия — первое значение', () => {
    const selection = selectionOf([22, 999, 12, 11, 21], lookup)
    expect([...selection]).toEqual([
      [2, 22],
      [1, 12],
    ])
    expect(selectionIds(selection, lookup)).toEqual([12, 22])
    expect(selectionText(selection, lookup)).toBe(
      'Синт-Генподряд: Синт-внешний; Синт-Паркинг: Синт-нет',
    )
    expect(scenarioValues(selection, lookup)).toEqual([
      { condition_id: 1, value_id: 12 },
      { condition_id: 2, value_id: 22 },
    ])
  })

  it('сохранённый сценарий: значения не своего условия и чужие id отброшены', () => {
    const [own, other] = scenariosFixture()
    expect([...scenarioSelection(own, lookup)]).toEqual([[1, 11]])
    expect([...scenarioSelection(other, lookup)]).toEqual([
      [1, 12],
      [2, 21],
    ])
    const broken = {
      values: [
        { condition_id: 2, value_id: 11 },
        { condition_id: 3, value_id: 999 },
      ],
    }
    expect(scenarioSelection(broken, lookup).size).toBe(0)
  })

  it('легенда и колонтитул PDF', () => {
    const labels = (s: Parameters<typeof legendSamples>[1]) =>
      legendSamples({ nodes: [] }, s).map((x) => x.label)
    expect(labels(undefined)).not.toContain('Условие не выбрано — показаны все ветви')
    expect(labels({ conditions: true, selected: false })).toContain(
      'Условие не выбрано — показаны все ветви',
    )
    expect(labels({ conditions: true, selected: true })).toContain(
      'Неактивно при выбранных условиях',
    )
    expect(scenarioText({ kind: 'saved', name: 'Синт-Сценарий', hidden: false })).toBe(
      'Сценарий: Синт-Сценарий',
    )
    expect(scenarioText({ kind: 'own', pairs: 'Синт-Генподряд: Синт-внешний', hidden: true })).toBe(
      'Выбор условий: Синт-Генподряд: Синт-внешний · неактивные скрыты',
    )
    expect(scenarioText(null)).toBeNull()
  })
})

// ---------- адрес страницы ----------

describe('сценарий в адресе страницы', () => {
  const read = (query: string) => readModelUrl(new URLSearchParams(query))
  const write = (state: Partial<ModelUrlState>, query = '') =>
    writeModelUrl(new URLSearchParams(query), { ...EMPTY_URL_STATE, ...state }).toString()

  it('`sc`, `cond`, `hide` — туда и обратно', () => {
    for (const state of [
      { sc: 3 },
      { cond: [12, 21] },
      { cond: [11], hide: true },
      { sc: 2, hide: true, sel: '2.3' },
    ] satisfies Array<Partial<ModelUrlState>>) {
      const query = write(state)
      expect(read(query)).toEqual({ ...EMPTY_URL_STATE, ...state })
    }
    expect(write({ cond: [12, 21], hide: true })).toBe('cond=12%2C21&hide=1')
    // `sc` и `cond` вместе — остаётся сценарий
    expect(read('sc=2&cond=11')).toMatchObject({ sc: 2, cond: [] })
    expect(write({ sc: 2, cond: [11] })).toBe('sc=2')
  })

  it('испорченные значения отбрасываются; повторы id убираются', () => {
    expect(read('cond=11,21,11').cond).toEqual([11, 21])
    for (const raw of ['cond=11,x', 'cond=,', 'cond=011', 'cond=-1', `cond=${'1,'.repeat(101)}1`])
      expect(read(raw).cond).toEqual([])
    for (const raw of ['sc=0', 'sc=abc', 'sc=1.5', 'sc=1234567890']) expect(read(raw).sc).toBeNull()
    for (const raw of ['hide=true', 'hide=0', 'hide=']) expect(read(raw).hide).toBe(false)
  })

  it('в адресе — только id: названия условий, значений и сценариев не принимаются', () => {
    const names = [
      ...conditionsFixture().flatMap((c) => [c.name, ...c.values.map((v) => v.name)]),
      ...scenariosFixture().map((s) => s.name),
    ]
    for (const name of names) {
      const state = read(`sc=${encodeURIComponent(name)}&cond=${encodeURIComponent(name)}`)
      expect(state.sc).toBeNull()
      expect(state.cond).toEqual([])
      expect(decodeURIComponent(write(state))).not.toContain(name)
    }
  })
})

// ---------- статичная разметка (PDF) ----------

describe('ModelContent — сценарий', () => {
  const theme: ChartTheme = {
    color: (token) => `#${token.length}a2b3c`.slice(0, 7),
    font: 'Open Sans',
    bold: 'bold',
  }
  const graph = buildModelGraph(tree, flows)
  const layout = buildModelLayout(graph)
  const markup = (props: Partial<Parameters<typeof ModelContent>[0]> = {}) =>
    renderToStaticMarkup(
      <svg xmlns="http://www.w3.org/2000/svg">
        <ModelContent layout={layout} theme={theme} {...props} />
      </svg>,
    )
  const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml')
  /** Рамки узлов и линии стрелок: координаты и пути. */
  const frames = (svg: string) => {
    const doc = parse(svg)
    return [
      ...[...doc.querySelectorAll('g[data-process] > rect:first-child')].map((el) =>
        ['x', 'y', 'width', 'height'].map((a) => el.getAttribute(a)).join(','),
      ),
      ...[...doc.querySelectorAll('g[data-edge] > path')].map((el) => el.getAttribute('d')),
    ].sort()
  }

  it('неактивные — пунктиром, счётчики — текстом; координаты узлов и стрелок те же', () => {
    const plain = markup()
    const mixed = markup({ scenario: levelScenario(graph, activityOf(sel([2, 21]))) })
    const off = markup({ scenario: levelScenario(graph, activityOf(sel([1, 12]))) })
    expect(frames(mixed)).toEqual(frames(plain))
    expect(frames(off)).toEqual(frames(plain))
    const doc = parse(off)
    expect(
      [...doc.querySelectorAll('g[data-process][data-inactive]')]
        .map((el) => el.getAttribute('data-process'))
        .sort(),
    ).toEqual(['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2', '2.8'].sort())
    expect(
      doc.querySelector('g[data-process="2.3"] > rect')?.getAttribute('stroke-dasharray'),
    ).toBe('6 4')
    expect(doc.querySelector('g[data-edge="2.3>2.4"]')?.hasAttribute('data-inactive')).toBe(true)
    expect(
      doc.querySelector('g[data-edge="2.3>2.4"] > path')?.getAttribute('stroke-dasharray'),
    ).toBe('5 4')
    const m = parse(mixed)
    expect(m.querySelector('g[data-badge="2.3>2.4"]')?.textContent).toBe('1/2')
    expect(m.querySelector('g[data-badge="2.3>2.4"]')?.hasAttribute('data-mixed')).toBe(true)
    expect(m.querySelector('g[data-process="2.3"] [data-subprocesses]')?.textContent).toBe(
      'активных подпроцессов 1 из 2',
    )
    // правый край счётчика — у наконечника, как у обычного
    const right = (svg: Document) => {
      const r = svg.querySelector('g[data-badge="2.3>2.4"] > rect')
      return Number(r?.getAttribute('x')) + Number(r?.getAttribute('width'))
    }
    expect(right(m)).toBe(right(parse(plain)))
    // статичная схема: без кнопок, var() и <marker>
    for (const svg of [mixed, off]) {
      for (const part of ['<marker', 'var(', 'role="button"', 'tabindex', 'aria-pressed'])
        expect(svg, part).not.toContain(part)
    }
    expect(plain).not.toContain('stroke-dasharray')
    expect(plain).not.toContain('data-inactive')
  })

  it('подсветка и сценарий вместе: оба признака', () => {
    const scenario = levelScenario(graph, activityOf(sel([1, 12])))
    const svg = markup({
      scenario,
      active: { nodes: new Set(['2.1']), edges: new Set() },
    })
    const node = parse(svg).querySelector('g[data-process="2.3"]')
    expect(node?.hasAttribute('data-dim')).toBe(true)
    expect(node?.hasAttribute('data-inactive')).toBe(true)
  })
})
