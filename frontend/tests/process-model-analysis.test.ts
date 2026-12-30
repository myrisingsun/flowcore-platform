import { describe, expect, it } from 'vitest'
import type { Flow } from '../src/api/processModel'
import type { ProcessNode, ProcessRoleMeta } from '../src/api/processes'
import type { PositionProcess } from '../src/api/reference'
import { visibleColumns } from '../src/components/columnPrefs'
import {
  buildModelGraph,
  nodeOf,
  type ModelGraph,
  type ModelIoItem,
} from '../src/features/process-model/graph'
import {
  cleanText,
  effectiveOwnerScope,
  highlightOf,
  highlightOptions,
  isOwnedBy,
  ownerOf,
  ownerOptionOf,
  ownerProcesses,
  ownerScopeForced,
  ownerScopeNumbers,
  textKey,
  unlinkedHighlight,
  type Highlight,
  type OwnerRef,
} from '../src/features/process-model/highlight'
import { buildModelLayout, MODEL, type ModelLayout } from '../src/features/process-model/layout'
import { OWNER_GROUPS, positionProcessGroups } from '../src/features/structure/positionProcesses'
import {
  traceFrom,
  type ModelActive,
  type TraceDepth,
  type TraceDirection,
} from '../src/features/process-model/trace'
import {
  EMPTY_URL_STATE,
  isPositionKey,
  ownerKeysOf,
  readModelUrl,
  writeModelUrl,
  type ModelUrlState,
} from '../src/features/process-model/urlState'
import {
  NO_VIEW_FIELDS,
  VIEW_FIELDS,
  VIEW_FIELDS_ID,
  VIEW_TOGGLES,
  type ViewFieldKey,
} from '../src/features/process-model/viewFields'
import { modelNode } from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'

/**
 * Анализ схемы процессной модели (спринт 37, ADR-27; схема по связям — спринт 42, ADR-31): входы
 * и выходы узла, содержимое узла, трассировка, подсветка (узел — по своему процессу, строки списка
 * «Не связаны» — по владельцу и точке), владельцы, адрес страницы. Данные синтетические:
 * владельцы и названия связей — «Синт-…».
 */

const TITLES: Record<string, string> = {
  '1': 'Процессы управления',
  '2': 'Основные процессы',
  '3': 'Обеспечивающие процессы',
}

/** Процесс без ролей и подразделений; название типа — по номеру. */
const proc = (number: string, extra: Partial<ProcessNode> = {}): ProcessNode =>
  modelNode(number, TITLES[number] ?? `Процесс ${number}`, {
    kind: null,
    business_unit: null,
    owner: null,
    manager: null,
    methodologist: null,
    ...extra,
  })

/** Дерево: `sort` — порядок в списке; элемент — номер или готовый процесс. */
const treeOf = (items: Array<string | ProcessNode>): ProcessNode[] =>
  toTree(items.map((item) => (typeof item === 'string' ? proc(item) : item)))

const link = (id: number, source: string, target: string, extra: Partial<Flow> = {}): Flow =>
  flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target, ...extra })

const node = (graph: ModelGraph, number: string) => {
  const found = graph.nodes.find((n) => n.number === number)
  if (!found) throw new Error(`нет узла ${number}`)
  return found
}

const ids = (items: readonly ModelIoItem[]) => items.map((item) => item.flowId)

const sets = (active: ModelActive | null) => ({
  nodes: [...(active?.nodes ?? [])].sort(),
  edges: [...(active?.edges ?? [])].sort(),
})

// ---------- входы и выходы узла ----------

describe('процессная модель: входы и выходы узла', () => {
  it('порядок входов и выходов — по sort, затем по id; id связей ребра — по возрастанию', () => {
    const sorted = buildModelGraph(treeOf(['2', '2.1', '2.2']), [
      link(1, '2.1', '2.2', { sort: 5 }),
      link(2, '2.1', '2.2', { sort: 1, is_trigger: true }),
      link(3, '2.1', '2.2', { sort: 5 }),
      link(4, '2.1', '2.2', { sort: 0 }),
    ])
    expect(ids(node(sorted, '2.2').inputs)).toEqual([4, 2, 1, 3])
    expect(node(sorted, '2.2').inputs.map((item) => item.isTrigger)).toEqual([
      false,
      true,
      false,
      false,
    ])
    // id связей ребра — по возрастанию
    expect(sorted.edges[0].flowIds).toEqual([1, 2, 3, 4])
  })

  it('внешняя сторона — текст без пробелов по краям; пустой текст — сторона не указана', () => {
    const graph = buildModelGraph(treeOf(['2', '2.1']), [
      flow(1, 'Синт-выход 1', { source_number: '2.1', target_text: '  Синт-Заказчик ' }),
      flow(2, 'Синт-выход 2', { source_number: '2.1', target_text: '   ' }),
    ])
    expect(node(graph, '2.1').outgoing.map((item) => [item.counterpart, item.external])).toEqual([
      [{ kind: 'external', text: 'Синт-Заказчик' }, true],
      [{ kind: 'none' }, false],
    ])
  })
})

// ---------- содержимое узла ----------

const lines = (layout: ModelLayout, number: string) =>
  layout.nodes.find((n) => n.number === number)?.lines.map((l) => `${l.kind}|${l.text}`) ?? []

const fieldsOf = (...keys: ViewFieldKey[]) => ({ fields: new Set(keys) })

describe('процессная модель: содержимое узла по переключателям', () => {
  // у 2.2: пять входов от процессов и два внешних, один выход — внешней стороне; у 2.3 — только
  // вход от внешней стороны (узел схемы без стрелок)
  const tree = treeOf([
    '2',
    proc('2.1', { owner: 'Синт-Директор по строительству — Синт-Петров П.П.' }),
    proc('2.2', { owner: '  ' }),
    '2.3',
  ])
  const flows = [
    ...[1, 2, 3, 4, 5].map((id) => link(id, '2.1', '2.2')),
    flow(6, 'Синт-выход 6', { source_text: 'Синт-Подрядчик', target_number: '2.2', sort: 0 }),
    flow(7, 'Синт-выход 7', { source_text: 'Синт-Банк', target_number: '2.2' }),
    flow(8, 'Синт-выход 8', { source_number: '2.2', target_text: 'Синт-Заказчик' }),
    flow(9, 'Синт-выход 9', { source_text: 'Синт-Банк', target_number: '2.3' }),
  ]
  const graph = buildModelGraph(tree, flows)
  const base = buildModelLayout(graph)
  const h = (layout: ModelLayout, number: string) =>
    layout.nodes.find((n) => n.number === number)?.h ?? 0

  it('по умолчанию — сжатый вид: код, название и владелец', () => {
    expect(lines(base, '2.2')).toEqual(['code|2.2', 'name|Процесс 2.2', 'owner|Владелец: —'])
    // без «Расширенный вид» галочки ничего не меняют
    expect(buildModelLayout(graph, fieldsOf('io', 'external', 'owner'))).toEqual(base)
    expect(buildModelLayout(graph, { fields: NO_VIEW_FIELDS })).toEqual(base)
  })

  it('«Владелец» в расширенном виде — строка до двух строк; пусто — «—»', () => {
    const bare = buildModelLayout(graph, fieldsOf('expanded'))
    expect(lines(bare, '2.1')).toEqual(['code|2.1', 'name|Процесс 2.1'])
    const layout = buildModelLayout(graph, fieldsOf('expanded', 'owner'))
    expect(lines(layout, '2.1')).toEqual([
      'code|2.1',
      'name|Процесс 2.1',
      'owner|Владелец: Синт-Директор по',
      'owner|строительству — Синт-…',
    ])
    expect(lines(layout, '2.2')).toEqual(['code|2.2', 'name|Процесс 2.2', 'owner|Владелец: —'])
    expect(h(layout, '2.2') - h(bare, '2.2')).toBe(MODEL.blockGap + MODEL.lineLh)
    expect(h(layout, '2.1') - h(bare, '2.1')).toBe(MODEL.blockGap + MODEL.lineLh * 2)
    // сжатый вид показывает владельца и без галочки: та же высота
    expect(h(base, '2.1')).toBe(h(layout, '2.1'))
  })

  it('«Входы и выходы» — до трёх строк и «ещё K»; внешние стороны — только с переключателем', () => {
    const bare = buildModelLayout(graph, fieldsOf('expanded'))
    const io = buildModelLayout(graph, fieldsOf('expanded', 'io'))
    expect(lines(io, '2.2')).toEqual([
      'code|2.2',
      'name|Процесс 2.2',
      'section|ВХОДЫ · 5',
      'io|← Синт-выход 1',
      'io|← Синт-выход 2',
      'io|← Синт-выход 3',
      'more|ещё 2',
      // единственный выход — внешней стороне
      'section|Выходы: —',
    ])
    expect(h(io, '2.2') - h(bare, '2.2')).toBe(MODEL.blockGap * 2 + MODEL.lineLh * 6)
    expect(lines(io, '2.3')).toEqual([
      'code|2.3',
      'name|Процесс 2.3',
      'section|Входы: —',
      'section|Выходы: —',
    ])

    const external = buildModelLayout(graph, fieldsOf('expanded', 'io', 'external'))
    expect(lines(external, '2.2')).toEqual([
      'code|2.2',
      'name|Процесс 2.2',
      'section|ВХОДЫ · 7',
      // связь 6 — первая по sort
      'io|← Синт-выход 6',
      'io|← Синт-выход 1',
      'io|← Синт-выход 2',
      'more|ещё 4',
      'section|ВЫХОДЫ · 1',
      'io|→ Синт-выход 8',
    ])
    // ровно три строки — без «ещё»
    const three = buildModelLayout(
      buildModelGraph(tree, flows.slice(0, 3)),
      fieldsOf('expanded', 'io'),
    )
    expect(lines(three, '2.2').filter((l) => !l.startsWith('section'))).toEqual([
      'code|2.2',
      'name|Процесс 2.2',
      'io|← Синт-выход 1',
      'io|← Синт-выход 2',
      'io|← Синт-выход 3',
    ])
  })

  it('все переключатели: «в составе …», владелец, входы, выходы — сверху вниз; длинное название связи — одна строка', () => {
    const inner = buildModelGraph(treeOf(['2', '2.1', '2.1.1', '2.1.2', '2.2']), [
      link(1, '2.1.1', '2.1.2'),
      flow(2, 'Синт-акт сдачи-приёмки выполненных работ по этапу', {
        source_number: '2.1.2',
        target_number: '2.2',
      }),
    ])
    const layout = buildModelLayout(inner, fieldsOf('expanded', 'owner', 'io', 'external'))
    expect(lines(layout, '2.1.2')).toEqual([
      'code|2.1.2',
      'name|Процесс 2.1.2',
      // «в составе …» — до двух строк
      'parent|в составе 2.1 — Процесс',
      'parent|2.1',
      'owner|Владелец: —',
      'section|ВХОДЫ · 1',
      'io|← Синт-выход 1',
      'section|ВЫХОДЫ · 1',
      'io|→ Синт-акт сдачи-приёмки…',
    ])
    const n = layout.nodes.find((x) => x.number === '2.1.2')
    if (!n) throw new Error('нет узла 2.1.2')
    const ys = n.lines.map((l) => l.y)
    expect(ys).toEqual([...ys].sort((a, b) => a - b))
    const text =
      MODEL.padY * 2 +
      MODEL.codeH +
      MODEL.nameLh +
      MODEL.lineLh * 2 +
      (MODEL.blockGap + MODEL.lineLh) * 3 +
      MODEL.lineLh * 2
    // высота узла чётная: узел стоит по центру ряда на целых координатах
    expect(n.h).toBe(2 * Math.ceil(text / 2))
    // узлы ряда разной высоты — центры на одной линии
    const other = layout.nodes.find((x) => x.number === '2.2')
    if (!other) throw new Error('нет узла 2.2')
    expect(other.h).toBeLessThan(n.h)
    expect(other.y + other.h / 2).toBe(n.y + n.h / 2)
  })

  it('дефис внутри слова не укорачивает строку: 24 знака названия — одна строка', () => {
    // название — жирным 14 px: в колонку помещается 20 знаков
    const name = 'Синт-контроль услуги'
    expect(name).toHaveLength(20)
    const ext = (number: string) =>
      flow(Number(number.replace('.', '')), 'Синт-выход', {
        source_text: 'Синт-Банк',
        target_number: number,
      })
    const one = buildModelLayout(
      buildModelGraph(treeOf(['2', proc('2.1', { name })]), [ext('2.1')]),
    )
    expect(lines(one, '2.1')).toEqual(['code|2.1', `name|${name}`, 'owner|Владелец: —'])
    // на знак длиннее — перенос по словам, дефис остаётся в конце строки при переносе по нему
    const two = buildModelLayout(
      buildModelGraph(
        treeOf([
          '2',
          proc('2.1', { name: 'Синт-контроль услугам' }),
          proc('2.2', { name: 'Административно-хозяйственное' }),
        ]),
        [ext('2.1'), ext('2.2')],
      ),
    )
    expect(lines(two, '2.1')).toEqual([
      'code|2.1',
      'name|Синт-контроль',
      'name|услугам',
      'owner|Владелец: —',
    ])
    expect(lines(two, '2.2')).toEqual([
      'code|2.2',
      'name|Административно-',
      'name|хозяйственное',
      'owner|Владелец: —',
    ])
  })

  it('переключатели в порядке панели; по умолчанию включены только контрольные точки', () => {
    expect(VIEW_FIELDS.map((f) => [f.key, f.header])).toEqual([
      ['owner', 'Владелец'],
      ['io', 'Входы и выходы'],
      ['external', 'Внешние стороны'],
      ['points', 'Контрольные точки'],
      ['expanded', 'Расширенный вид'],
    ])
    // галочки расширенного вида — те же поля без самого переключателя вида
    expect(VIEW_TOGGLES.map((f) => f.key)).toEqual(['owner', 'io', 'external', 'points'])
    expect(VIEW_FIELDS_ID).toMatch(/^[a-z0-9][a-z0-9._-]*$/)
    expect(NO_VIEW_FIELDS.size).toBe(0)
    // механизм настройки столбцов: пустая настройка — только точки (спринт 38), каждое поле
    // спринта 37 включается своим ключом, точки выключаются своим
    expect(visibleColumns(VIEW_FIELDS, []).map((f) => f.key)).toEqual(['points'])
    for (const field of VIEW_FIELDS.filter((f) => f.key !== 'points' && f.key !== 'expanded'))
      expect(visibleColumns(VIEW_FIELDS, [field.key]).map((f) => f.key)).toEqual([
        field.key,
        'points',
      ])
    // «Расширенный вид» по умолчанию выключен и включается своим ключом
    expect(visibleColumns(VIEW_FIELDS, ['expanded']).map((f) => f.key)).toEqual([
      'points',
      'expanded',
    ])
    expect(visibleColumns(VIEW_FIELDS, ['points'])).toEqual([])
  })

  it('настройка, сохранённая до спринта 38 (без `points`), показывает точки', () => {
    // сохранённые значения спринта 37 — ключи включённых полей
    for (const hidden of [[], ['owner'], ['owner', 'io'], ['owner', 'io', 'external']])
      expect(visibleColumns(VIEW_FIELDS, hidden).map((f) => f.key)).toContain('points')
    expect(visibleColumns(VIEW_FIELDS, ['io', 'points']).map((f) => f.key)).toEqual(['io'])
  })
})

// ---------- трассировка ----------

/**
 * Ветвление 2.1 → 2.2 и 2.3, слияние в 2.4, цикл 2.4 ⇄ 2.5, боковые 1.1 → 2.2, 2.6 → 2.3,
 * 2.2 → 3.1 и обход 2.1 → 2.5; узел 3.2 — только со входом от внешней стороны (без стрелок);
 * подпроцесс 2.2.1 без связей — не узел.
 */
const TRACE_GRAPH = () =>
  buildModelGraph(
    treeOf(['1', '1.1', '2', '2.1', '2.2', '2.2.1', '2.3', '2.4', '2.5', '2.6', '3', '3.1', '3.2']),
    [
      link(1, '2.1', '2.2'),
      link(2, '2.1', '2.3'),
      link(3, '2.2', '2.4'),
      link(4, '2.3', '2.4'),
      link(5, '2.4', '2.5'),
      link(6, '2.5', '2.4'),
      link(7, '1.1', '2.2'),
      link(8, '2.6', '2.3'),
      link(9, '2.2', '3.1'),
      link(10, '2.1', '2.5'),
      flow(11, 'Синт-выход 11', { source_text: 'Синт-Банк', target_number: '3.2' }),
    ],
  )

describe('процессная модель: трассировка', () => {
  const graph = TRACE_GRAPH()
  const trace = (start: string, direction: TraceDirection, depth: TraceDepth) =>
    sets(traceFrom(graph, start, { direction, depth }))

  it('к процессу: соседи и вся цепочка', () => {
    expect(trace('2.4', 'to', 'neighbours')).toEqual({
      nodes: ['2.2', '2.3', '2.4', '2.5'],
      edges: ['2.2>2.4', '2.3>2.4', '2.5>2.4'],
    })
    expect(trace('2.4', 'to', 'all')).toEqual({
      nodes: ['1.1', '2.1', '2.2', '2.3', '2.4', '2.5', '2.6'],
      edges: [
        '1.1>2.2',
        '2.1>2.2',
        '2.1>2.3',
        '2.1>2.5',
        '2.2>2.4',
        '2.3>2.4',
        '2.4>2.5',
        '2.5>2.4',
        '2.6>2.3',
      ],
    })
  })

  it('от процесса: соседи и вся цепочка; цикл не зацикливает обход', () => {
    expect(trace('2.4', 'from', 'neighbours')).toEqual({
      nodes: ['2.4', '2.5'],
      edges: ['2.4>2.5'],
    })
    expect(trace('2.4', 'from', 'all')).toEqual({
      nodes: ['2.4', '2.5'],
      edges: ['2.4>2.5', '2.5>2.4'],
    })
    expect(trace('2.1', 'from', 'neighbours')).toEqual({
      nodes: ['2.1', '2.2', '2.3', '2.5'],
      edges: ['2.1>2.2', '2.1>2.3', '2.1>2.5'],
    })
    expect(trace('2.1', 'from', 'all')).toEqual({
      nodes: ['2.1', '2.2', '2.3', '2.4', '2.5', '3.1'],
      edges: [
        '2.1>2.2',
        '2.1>2.3',
        '2.1>2.5',
        '2.2>2.4',
        '2.2>3.1',
        '2.3>2.4',
        '2.4>2.5',
        '2.5>2.4',
      ],
    })
  })

  it('в обе стороны — объединение цепочек к процессу и от него', () => {
    expect(trace('2.4', 'both', 'neighbours')).toEqual({
      nodes: ['2.2', '2.3', '2.4', '2.5'],
      edges: ['2.2>2.4', '2.3>2.4', '2.4>2.5', '2.5>2.4'],
    })
    for (const start of graph.nodes.map((n) => n.number))
      for (const depth of ['neighbours', 'all'] as const) {
        const to = trace(start, 'to', depth)
        const from = trace(start, 'from', depth)
        expect(trace(start, 'both', depth)).toEqual({
          nodes: [...new Set([...to.nodes, ...from.nodes])].sort(),
          edges: [...new Set([...to.edges, ...from.edges])].sort(),
        })
      }
  })

  it('в обе стороны — не всё связное: сосед источника, не ведущий к процессу, не входит', () => {
    const both = trace('2.2', 'both', 'all')
    expect(both).toEqual({
      nodes: ['1.1', '2.1', '2.2', '2.4', '2.5', '3.1'],
      edges: ['1.1>2.2', '2.1>2.2', '2.2>2.4', '2.2>3.1', '2.4>2.5', '2.5>2.4'],
    })
    // 2.3 и 2.6 связаны с 2.2 только через 2.1 и 2.4 «против стрелок»
    expect(both.nodes).not.toContain('2.3')
    expect(both.nodes).not.toContain('2.6')
    // оба конца активны, но стрелка не входит ни в цепочку к 2.2, ни в цепочку от него
    expect(both.nodes).toEqual(expect.arrayContaining(['2.1', '2.5']))
    expect(both.edges).not.toContain('2.1>2.5')

    // связное с 2.2 без учёта направления — вся схема, кроме 3.2
    const closure = new Set(['2.2'])
    for (let grew = true; grew;) {
      grew = false
      for (const e of graph.edges)
        if (closure.has(e.source) !== closure.has(e.target)) {
          closure.add(e.source).add(e.target)
          grew = true
        }
    }
    expect(closure.size).toBe(8)
    expect(both.nodes.length).toBeLessThan(closure.size)
  })

  it('узел без стрелок — только он сам; процесса нет на схеме — пусто', () => {
    // узел процесса — сам процесс, если он на схеме: без подъёма к предку
    expect(['3.2', '2.2', '2.2.1', '2', '9.9'].map((n) => nodeOf(graph, n))).toEqual([
      '3.2',
      '2.2',
      null,
      null,
      null,
    ])
    for (const direction of ['to', 'from', 'both'] as const)
      for (const depth of ['neighbours', 'all'] as const) {
        expect(trace('3.2', direction, depth)).toEqual({ nodes: ['3.2'], edges: [] })
        expect(trace('2.2.1', direction, depth)).toEqual({ nodes: [], edges: [] })
        expect(trace('9.9', direction, depth)).toEqual({ nodes: [], edges: [] })
      }
  })

  it('результат не зависит от порядка рёбер', () => {
    const reversed = { nodes: graph.nodes, edges: [...graph.edges].reverse() }
    for (const start of graph.nodes.map((n) => n.number))
      for (const direction of ['to', 'from', 'both'] as const)
        for (const depth of ['neighbours', 'all'] as const)
          expect(sets(traceFrom(reversed, start, { direction, depth }))).toEqual(
            trace(start, direction, depth),
          )
  })

  it('подсветка трассировкой — тот же результат', () => {
    expect(
      sets(
        highlightOf(graph, { kind: 'trace', start: '2.4', direction: 'to', depth: 'neighbours' }),
      ),
    ).toEqual(trace('2.4', 'to', 'neighbours'))
  })
})

// ---------- подсветка ----------

const meta = (
  role: ProcessRoleMeta['role'],
  key: string,
  keys: string[],
  position: string | null,
) => ({ role, key, keys, position, in_orgchart: true, vacant: false }) satisfies ProcessRoleMeta

/**
 * Должность «Синт-Директор» слита из ключей k1 и k2; у 2.6 — должность без сведений оргструктуры;
 * у 2.3 ключ k1 и у 2.4 ключи k7 и k8 — у менеджера, а не у владельца; у 2.1 одно и то же
 * подразделение в обоих полях.
 */
const HIGHLIGHT_TREE = () =>
  treeOf([
    proc('1', { direction: 'Продажи', owner: 'Синт-Руководитель проекта' }),
    proc('1.1', { owner: 'Синт-Руководитель  проекта', responsible_unit: 'Синт-отдел' }),
    proc('1.2', {
      owner: ' синт-руководитель проекта [уточнить] ',
      manager: 'Синт-Аналитик',
      business_unit: 'синт-отдел',
    }),
    '2',
    proc('2.1', {
      direction: 'Продажи',
      responsible_unit: 'Синт-Застройщик',
      business_unit: 'Синт-Застройщик',
    }),
    '2.2',
    proc('2.2.1', { direction: '  продажи ', responsible_unit: 'Синт-Отдел' }),
    proc('2.3', {
      direction: 'Стройка',
      owner: 'Синт-Руководитель проекта',
      manager: 'Синт-Директор — Синт-Иванов И.И.',
      manager_key: 'k1',
      methodologist: 'Синт-Руководитель проекта',
      roles_meta: [meta('manager', 'k1', ['k1', 'k2'], 'Синт-Директор')],
    }),
    proc('2.4', {
      owner: 'Синт-Директор — Синт-Иванов И.И.',
      owner_key: 'k1',
      manager_key: 'k7',
      roles_meta: [
        meta('manager', 'k7', ['k7', 'k8'], 'Синт-Менеджер'),
        meta('owner', 'k1', ['k1', 'k2'], 'Синт-Директор'),
      ],
    }),
    '2.5',
    proc('2.5.1', {
      owner: 'Синт-Директор — Синт-Иванов И.И.',
      owner_key: 'k2',
      manager: 'Синт-Руководитель проекта',
      roles_meta: [meta('owner', 'k2', ['k1', 'k2'], 'Синт-Директор')],
    }),
    proc('2.6', { owner: 'Синт-Руководитель проекта', owner_key: 'k3' }),
    '3',
    proc('3.1', { owner: '[уточнить владельца]', direction: 'Ёлки' }),
    proc('3.2', { direction: 'Аренда', methodologist: 'СИНТ-АНАЛИТИК' }),
  ])

const HIGHLIGHT_FLOWS = () => [
  link(1, '2.1', '2.2'),
  link(2, '2.2', '2.3'),
  link(3, '2.4', '2.5'),
  link(4, '2.5', '2.6'),
  link(5, '1.1', '2.3'),
  link(6, '1.2', '1.1'),
  link(7, '3.1', '3.2'),
]

describe('процессная модель: подсветка', () => {
  const tree = HIGHLIGHT_TREE()
  const graph = buildModelGraph(tree, HIGHLIGHT_FLOWS())
  const active = (highlight: Highlight) => sets(highlightOf(graph, highlight))
  const position = (key: string): OwnerRef => ({ kind: 'position', key })
  const text = (value: string): OwnerRef => ({ kind: 'text', text: value })

  it('без подсветки — null: ничего не приглушается', () => {
    expect(highlightOf(graph, null)).toBeNull()
  })

  it('«Направление»: узел — по своему процессу; стрелка — когда активны оба конца', () => {
    // 2.2 не подсвечен по подпроцессу 2.2.1 (его нет на схеме); значение типа «1» не в счёт
    expect(active({ kind: 'direction', value: 'Продажи' })).toEqual({
      nodes: ['2.1'],
      edges: [],
    })
    expect(active({ kind: 'direction', value: ' ПРОДАЖИ' })).toEqual(
      active({ kind: 'direction', value: 'Продажи' }),
    )
    // у ребра 2.2 → 2.3 активен один конец
    expect(active({ kind: 'direction', value: 'Стройка' })).toEqual({ nodes: ['2.3'], edges: [] })
    expect(active({ kind: 'direction', value: 'Синт-нет такого' })).toEqual({
      nodes: [],
      edges: [],
    })
    expect(active({ kind: 'direction', value: '  ' })).toEqual({ nodes: [], edges: [] })
  })

  it('подразделение: ответственное или бизнес-подразделение', () => {
    // у 2.2.1 то же подразделение, но его нет на схеме — 2.2 не подсвечен
    expect(active({ kind: 'unit', value: 'Синт-отдел' })).toEqual({
      nodes: ['1.1', '1.2'],
      edges: ['1.2>1.1'],
    })
    expect(active({ kind: 'unit', value: 'Синт-Застройщик' })).toEqual({
      nodes: ['2.1'],
      edges: [],
    })
  })

  it('владелец-должность: по любому из слитых ключей, только роль владельца', () => {
    // владелец 2.5.1 (k2) — не узел: 2.5 по нему не подсвечен
    for (const key of ['k1', 'k2'])
      expect(active({ kind: 'owner', owner: position(key) })).toEqual({
        nodes: ['2.4'],
        edges: [],
      })
    // k1 у 2.3 — ключ менеджера; k7 и k8 у 2.4 — слитые ключи менеджера
    expect(active({ kind: 'owner', owner: position('k1') }).nodes).not.toContain('2.3')
    for (const key of ['k7', 'k8'])
      expect(active({ kind: 'owner', owner: position(key) })).toEqual({ nodes: [], edges: [] })
    expect(active({ kind: 'owner', owner: position('k3') })).toEqual({ nodes: ['2.6'], edges: [] })
    expect(active({ kind: 'owner', owner: position('k9') })).toEqual({ nodes: [], edges: [] })
  })

  it('владелец-текст: без регистра, лишних пробелов и пометок; процесс с должностью — не текст', () => {
    const expected = { nodes: ['1.1', '1.2', '2.3'], edges: ['1.1>2.3', '1.2>1.1'] }
    for (const value of [
      'Синт-Руководитель проекта',
      '  СИНТ-РУКОВОДИТЕЛЬ   ПРОЕКТА ',
      'синт-руководитель проекта [уточнить]',
    ])
      expect(active({ kind: 'owner', owner: text(value) })).toEqual(expected)
    // у 2.6 тот же текст, но указана должность k3
    expect(expected.nodes).not.toContain('2.6')
    // текст поля менеджера и методолога владельцем не делает
    expect(active({ kind: 'owner', owner: text('Синт-Аналитик') })).toEqual({
      nodes: [],
      edges: [],
    })
    // поле из одной пометки — само себе владелец
    expect(active({ kind: 'owner', owner: text('[уточнить владельца]') })).toEqual({
      nodes: ['3.1'],
      edges: [],
    })
    expect(active({ kind: 'owner', owner: text('') })).toEqual({ nodes: [], edges: [] })
  })

  it('явный набор процессов: узел активен только по своему номеру', () => {
    const numbers = (...list: string[]): Highlight => ({
      kind: 'processes',
      numbers: new Set(list),
    })
    expect(active(numbers('2.1', '2.2.1', '2.6'))).toEqual({
      nodes: ['2.1', '2.6'],
      edges: [],
    })
    expect(active(numbers('2.1', '2.2'))).toEqual({ nodes: ['2.1', '2.2'], edges: ['2.1>2.2'] })
    // номер типа и номер вне перечня узлов не дают
    expect(active(numbers('2', '9.9'))).toEqual({ nodes: [], edges: [] })
    expect(active(numbers())).toEqual({ nodes: [], edges: [] })
  })

  it('ownerOf и isOwnedBy: должность — по наименьшему из слитых ключей, иначе текст', () => {
    const all = (nodes: readonly ProcessNode[]): ProcessNode[] =>
      nodes.flatMap((p) => [p, ...all(p.children)])
    const at = (number: string) => all(tree).find((p) => p.number === number) as ProcessNode
    expect(ownerOf(at('2.4'))).toEqual({ kind: 'position', key: 'k1' })
    expect(ownerOf(at('2.5.1'))).toEqual({ kind: 'position', key: 'k1' })
    expect(ownerOf(at('2.6'))).toEqual({ kind: 'position', key: 'k3' })
    expect(ownerOf(at('1.2'))).toEqual({ kind: 'text', text: 'синт-руководитель проекта' })
    expect(ownerOf(at('3.1'))).toEqual({ kind: 'text', text: '[уточнить владельца]' })
    expect(ownerOf(at('2.1'))).toBeNull()
    expect(isOwnedBy(at('2.5.1'), position('k1'))).toBe(true)
    expect(isOwnedBy(at('2.3'), position('k1'))).toBe(false)
    expect(isOwnedBy(at('2.6'), text('Синт-Руководитель проекта'))).toBe(false)
    expect(cleanText('  Синт-Директор  [уточнить]  по [разрыв: нет в ФМ] стройке ')).toBe(
      'Синт-Директор по стройке',
    )
    expect(textKey(' [Уточнить] ')).toBe('[уточнить]')
    expect(textKey(null)).toBe('')
  })

  it('узел — по своему процессу: подпроцесс на схеме не подсвечивает родителя, и наоборот', () => {
    // 2.2.1 и 2.5.1 — узлы схемы, их родители 2.2 и 2.5 — тоже
    const deep = buildModelGraph(tree, [...HIGHLIGHT_FLOWS(), link(8, '2.2.1', '2.5.1')])
    const lit = (highlight: Highlight) => sets(highlightOf(deep, highlight))
    expect(lit({ kind: 'direction', value: 'продажи' })).toEqual({
      nodes: ['2.1', '2.2.1'],
      edges: [],
    })
    expect(lit({ kind: 'owner', owner: position('k1') })).toEqual({
      nodes: ['2.4', '2.5.1'],
      edges: [],
    })
    expect(lit({ kind: 'point', id: 1, numbers: new Set(['2.2.1', '2.5']) })).toEqual({
      nodes: ['2.2.1', '2.5'],
      edges: [],
    })
    expect(lit({ kind: 'processes', numbers: new Set(['2.2.1', '2.5.1']) })).toEqual({
      nodes: ['2.2.1', '2.5.1'],
      edges: ['2.2.1>2.5.1'],
    })
  })

  it('список «Не связаны»: по владельцу и точке — свои строки; по направлению и трассировке — нет', () => {
    // без связей: 2.2.1, 2.5.1 (до связи 8)
    expect(graph.unlinked.map((p) => p.number)).toEqual(['2.2.1', '2.5.1'])
    const rows = (highlight: Highlight | null) => {
      const lit = unlinkedHighlight(graph.unlinked, highlight)
      return lit === null ? null : [...lit].sort()
    }
    // владелец-должность (поле перечня, пока карточка должности не загружена) — по слитым ключам
    expect(rows({ kind: 'owner', owner: position('k1') })).toEqual(['2.5.1'])
    expect(rows({ kind: 'owner', owner: text('Синт-Руководитель проекта') })).toEqual([])
    // процессы владельца из карточки и точка: только процессы списка
    expect(rows({ kind: 'processes', numbers: new Set(['2.1', '2.2.1', '9.9']) })).toEqual([
      '2.2.1',
    ])
    expect(rows({ kind: 'point', id: 1, numbers: new Set(['2.5.1', '2.4']) })).toEqual(['2.5.1'])
    // «Направление», подразделение и трассировка строки списка не приглушают
    expect(rows({ kind: 'direction', value: 'продажи' })).toBeNull()
    expect(rows({ kind: 'unit', value: 'синт-отдел' })).toBeNull()
    expect(rows({ kind: 'trace', start: '2.1', direction: 'both', depth: 'all' })).toBeNull()
    expect(rows(null)).toBeNull()
  })

  it('списки выбора: разные значения по алфавиту с числом процессов', () => {
    const options = highlightOptions(tree)
    // «Ёлки» — после «Аренда», а не первыми; тип «1» не в счёт; написание — самое частое
    expect(options.directions).toEqual([
      { value: 'аренда', label: 'Аренда', count: 1 },
      { value: 'ёлки', label: 'Ёлки', count: 1 },
      { value: 'продажи', label: 'Продажи', count: 2 },
      { value: 'стройка', label: 'Стройка', count: 1 },
    ])
    // процесс с одним подразделением в обоих полях считается один раз; при равенстве написаний —
    // первое по порядку символов
    expect(options.units).toEqual([
      { value: 'синт-застройщик', label: 'Синт-Застройщик', count: 1 },
      { value: 'синт-отдел', label: 'Синт-Отдел', count: 3 },
    ])
    expect(options.owners).toEqual([
      { owner: text('[уточнить владельца]'), label: '[уточнить владельца]', count: 1, keys: [] },
      { owner: position('k1'), label: 'Синт-Директор', count: 2, keys: ['k1', 'k2'] },
      {
        owner: text('синт-руководитель проекта'),
        label: 'Синт-Руководитель проекта',
        count: 3,
        keys: [],
      },
      // должность без сведений оргструктуры — подписана ключом (латиница — после кириллицы)
      { owner: position('k3'), label: 'k3', count: 1, keys: ['k3'] },
    ])
    // число процессов в списке — число процессов, которые подсветка считает совпавшими
    for (const option of options.owners) {
      const all = tree.flatMap((t) => t.children).flatMap((p) => [p, ...p.children])
      expect(all.filter((p) => isOwnedBy(p, option.owner))).toHaveLength(option.count)
    }
    expect(ownerOptionOf(options.owners, position('k2'))?.label).toBe('Синт-Директор')
    expect(ownerOptionOf(options.owners, text(' СИНТ-руководитель проекта'))?.count).toBe(3)
    expect(ownerOptionOf(options.owners, position('k9'))).toBeUndefined()
    expect(ownerOptionOf(options.owners, text('k3'))).toBeUndefined()
  })

  it('подсветка и списки не зависят от порядка процессов на входе', () => {
    const reversed = (nodes: readonly ProcessNode[]): ProcessNode[] =>
      [...nodes].reverse().map((p) => ({ ...p, children: reversed(p.children) }))
    const mirror = reversed(tree)
    expect(highlightOptions(mirror)).toEqual(highlightOptions(tree))
    const other = buildModelGraph(mirror, [...HIGHLIGHT_FLOWS()].reverse())
    for (const highlight of [
      { kind: 'direction', value: 'продажи' },
      { kind: 'unit', value: 'синт-отдел' },
      { kind: 'owner', owner: position('k2') },
      { kind: 'owner', owner: text('синт-руководитель проекта') },
    ] satisfies Highlight[])
      expect(sets(highlightOf(other, highlight))).toEqual(active(highlight))
  })
})

// ---------- процессы владельца ----------

describe('процессная модель: процессы владельца', () => {
  const NO_ROLES = { result: [], executor: [], participant: [], informed: [], manager: [] }
  const tree = HIGHLIGHT_TREE()

  it('блоки панели: «Отвечает за результат», «Исполняет», «Участвует», «Информируется», менеджеры — отдельно', () => {
    expect(OWNER_GROUPS.map((g) => [g.key, g.title])).toEqual([
      ['result', 'Отвечает за результат'],
      ['executor', 'Исполняет'],
      ['participant', 'Участвует'],
      ['informed', 'Информируется'],
      ['manager', 'Менеджер и методолог'],
    ])
  })

  it('владелец-текст: владелец — в первом блоке, менеджер и методолог — в своём, процесс один раз', () => {
    const groups = ownerProcesses(tree, { kind: 'text', text: ' СИНТ-руководитель  проекта' })
    // тип «1» не в счёт; у 2.6 указана должность владельца
    expect(groups.result).toEqual([
      {
        number: '1.1',
        name: 'Процесс 1.1',
        map_code: null,
        roles: ['process_owner'],
        caption: 'Владелец',
      },
      {
        number: '1.2',
        name: 'Процесс 1.2',
        map_code: null,
        roles: ['process_owner'],
        caption: 'Владелец',
      },
      {
        number: '2.3',
        name: 'Процесс 2.3',
        map_code: null,
        // и владелец, и методолог: под старшей ролью
        roles: ['process_owner', 'process_methodologist'],
        caption: 'Владелец, методолог',
      },
    ])
    expect(groups.participant).toEqual([])
    expect(groups.manager.map((item) => [item.number, item.roles, item.caption])).toEqual([
      ['2.5.1', ['process_manager'], 'Менеджер'],
    ])

    const analyst = ownerProcesses(tree, { kind: 'text', text: 'синт-аналитик' })
    expect(analyst.result).toEqual([])
    expect(analyst.manager.map((item) => [item.number, item.caption])).toEqual([
      ['1.2', 'Менеджер'],
      ['3.2', 'Методолог'],
    ])
    // текст поля с указанной должностью (менеджер 2.3) — не текст
    expect(
      ownerProcesses(tree, { kind: 'text', text: 'Синт-Директор — Синт-Иванов И.И.' }),
    ).toEqual(NO_ROLES)
    expect(ownerProcesses(tree, { kind: 'text', text: ' ' })).toEqual(NO_ROLES)
  })

  it('роли карточки процесса (спринт 57): «исполняет» и «информируется» — свои блоки', () => {
    const groups = positionProcessGroups([
      {
        number: '2.1',
        name: 'Процесс 2.1',
        map_code: null,
        role: 'process_executor',
        roles: ['process_executor', 'process_participant', 'participant'],
      },
      {
        number: '2.2',
        name: 'Процесс 2.2',
        map_code: null,
        role: 'process_informed',
        roles: ['process_informed'],
      },
    ])
    expect(groups.result).toEqual([])
    expect(groups.executor.map((p) => [p.number, p.caption])).toEqual([
      ['2.1', 'Исполнитель, участник, участник по матрице'],
    ])
    expect(groups.participant).toEqual([])
    expect(groups.informed.map((p) => [p.number, p.caption])).toEqual([
      ['2.2', 'Получает информацию'],
    ])
    expect([...ownerScopeNumbers(groups, 'all')]).toEqual(['2.1', '2.2'])
    expect(ownerScopeForced(groups)).toBe(true)
  })

  it('владелец-должность: список карточки должности — в те же блоки', () => {
    const item = (
      number: string,
      roles: PositionProcess['roles'],
      name: string | null = `Процесс ${number}`,
    ): PositionProcess => ({ number, name, map_code: null, role: roles[0], roles })
    const groups = positionProcessGroups([
      item('2.10', ['process_manager', 'participant']),
      item('2.9', ['process_owner', 'owner', 'process_methodologist']),
      item('3.1', ['participant'], null),
      item('1.1', ['owner']),
      item('2.4', ['process_methodologist', 'process_manager']),
    ])
    // по номеру: «2.9» раньше «2.10»; роли — в порядке блока
    expect(groups.result.map((p) => [p.number, p.roles, p.caption])).toEqual([
      ['1.1', ['owner'], 'Владеет по матрице'],
      [
        '2.9',
        ['process_owner', 'owner', 'process_methodologist'],
        'Владелец, владеет по матрице, методолог',
      ],
    ])
    expect(groups.participant.map((p) => [p.number, p.roles, p.caption])).toEqual([
      ['2.10', ['participant', 'process_manager'], 'Участник по матрице, менеджер'],
      ['3.1', ['participant'], 'Участник по матрице'],
    ])
    expect(groups.manager.map((p) => [p.number, p.roles, p.caption])).toEqual([
      ['2.4', ['process_manager', 'process_methodologist'], 'Менеджер, методолог'],
    ])
    // процесса нет в перечне — без названия
    expect(groups.participant[1].name).toBeNull()
    // область подсветки: «Отвечает за результат» или все процессы
    expect([...ownerScopeNumbers(groups, 'result')]).toEqual(['1.1', '2.9'])
    expect([...ownerScopeNumbers(groups, 'all')].sort()).toEqual([
      '1.1',
      '2.10',
      '2.4',
      '2.9',
      '3.1',
    ])
    expect(positionProcessGroups([])).toEqual(NO_ROLES)
    // нет процессов «Отвечает за результат», а участие есть — подсвечиваются все
    const onlyParticipant = { ...NO_ROLES, participant: groups.participant }
    expect(effectiveOwnerScope(groups, 'result')).toBe('result')
    expect(effectiveOwnerScope(groups, 'all')).toBe('all')
    expect(ownerScopeForced(groups)).toBe(false)
    expect(effectiveOwnerScope(onlyParticipant, 'result')).toBe('all')
    expect(ownerScopeForced(onlyParticipant)).toBe(true)
    expect(effectiveOwnerScope(NO_ROLES, 'result')).toBe('result')
  })
})

// ---------- адрес страницы ----------

describe('процессная модель: адрес страницы', () => {
  const read = (query: string) => readModelUrl(new URLSearchParams(query))
  const write = (state: Partial<ModelUrlState>, query = '') =>
    writeModelUrl(new URLSearchParams(query), { ...EMPTY_URL_STATE, ...state }).toString()
  const K1 = 'Синт-департамент||Синт-Аналитик'
  const K2 = 'Синт-департамент|Синт-блок|Синт-Директор'
  const [KQ1, KQ2] = [K1, K2].map(encodeURIComponent)

  it('пустой адрес — пустое состояние', () => {
    expect(read('')).toEqual(EMPTY_URL_STATE)
    expect(EMPTY_URL_STATE).toEqual({
      process: null,
      sel: null,
      trace: null,
      depth: 'all',
      owner: [],
      cp: null,
      sc: null,
      cond: [],
      hide: false,
    })
    expect(write({})).toBe('')
  })

  it('разбор: карточка, выбранный процесс, трассировка, владелец-должность', () => {
    // `focus` прежних версий (уровень декомпозиции, спринт 42 — убран) не читается
    expect(read('focus=2.8&process=2.8.1&sel=2.8.3&trace=to&depth=1')).toEqual({
      process: '2.8.1',
      sel: '2.8.3',
      trace: 'to',
      depth: 'neighbours',
      owner: [],
      cp: null,
      sc: null,
      cond: [],
      hide: false,
    })
    expect(read('sel=2.1&trace=both&depth=all')).toMatchObject({ trace: 'both', depth: 'all' })
    // без depth — вся цепочка
    expect(read('sel=2.1&trace=from')).toMatchObject({ trace: 'from', depth: 'all' })
    const key = 'Синт-департамент|Синт-блок|Синт-Аналитик'
    expect(read(`owner=${encodeURIComponent(key)}&sel=2.1`)).toMatchObject({
      owner: [key],
      sel: '2.1',
    })
  })

  it('владелец: только ключи должности «департамент|блок|должность»', () => {
    for (const key of [K1, K2, 'Синт-департамент|Синт-блок|Синт-отдел|Синт-Аналитик'])
      expect(isPositionKey(key)).toBe(true)
    for (const raw of [
      '',
      '.',
      '..',
      'Синт-Руководитель проекта',
      'Синт-департамент|Синт-Аналитик',
      'Синт-департамент||',
      'Синт-департамент||  ',
      '../../admin/users',
      `${'к'.repeat(599)}||к`,
      'Синт-департамент||Синт\nАналитик',
    ])
      expect(isPositionKey(raw)).toBe(false)
    // слитая должность: параметр повторяется; порядок сохраняется, повторы и не-ключи убираются
    const query = [K2, 'Синт-текст', K1, '..', K2].map((v) => `owner=${encodeURIComponent(v)}`)
    expect(read(query.join('&')).owner).toEqual([K2, K1])
    // каждый ключ — запрос карточки должности: не больше 32
    const many = Array.from({ length: 40 }, (_, i) => `Синт-департамент||Синт-должность ${i}`)
    expect(read(many.map((v) => `owner=${encodeURIComponent(v)}`).join('&')).owner).toEqual(
      many.slice(0, 32),
    )
    expect(write({ owner: [K1, 'Синт-текст', K2, K1] })).toBe(`owner=${KQ1}&owner=${KQ2}`)
  })

  it('испорченные и неизвестные значения отбрасываются без ошибок', () => {
    for (const query of [
      'focus=abc&process=2..1&sel=.2',
      'focus=2.8%20&process=-1&sel=2,8',
      'focus=&process=&sel=&trace=&depth=&owner=',
      `focus=${'1'.repeat(65)}&sel=${'1.'.repeat(40)}1`,
      'trace=up&depth=2&sel=x',
      'owner=%20%20',
      `owner=${'к'.repeat(601)}`,
      'owner=a%0Ab',
      'owner=k1&owner=..&owner=.',
      `owner=${encodeURIComponent('Синт-Руководитель проекта')}`,
      'unknown=1&highlight=owner',
    ])
      expect(read(query)).toEqual(EMPTY_URL_STATE)
    // трассировка без выбранного узла; depth без трассировки; неизвестная глубина — вся цепочка
    expect(read('trace=to&depth=1')).toEqual(EMPTY_URL_STATE)
    expect(read('sel=2.1&depth=1')).toEqual({ ...EMPTY_URL_STATE, sel: '2.1' })
    expect(read('sel=2.1&trace=to&depth=7')).toMatchObject({ trace: 'to', depth: 'all' })
    expect(read('sel=2.1&trace=TO')).toMatchObject({ trace: null })
    // подсветка одна: при трассировке владелец отбрасывается
    expect(read(`sel=2.1&trace=to&owner=${KQ1}`)).toMatchObject({ trace: 'to', owner: [] })
    // повтор параметра — первое значение
    expect(read('sel=2.1&sel=2.2')).toMatchObject({ sel: '2.1' })
  })

  it('сборка и разбор обратимы', () => {
    const states: ModelUrlState[] = [
      EMPTY_URL_STATE,
      { ...EMPTY_URL_STATE, process: '2.8.1.2', sel: '2.8.1' },
      { ...EMPTY_URL_STATE, sel: '2.1', trace: 'to', depth: 'neighbours' },
      { ...EMPTY_URL_STATE, sel: '2.1', trace: 'from', depth: 'all' },
      { ...EMPTY_URL_STATE, process: '2', sel: '3.1', trace: 'both', depth: 'neighbours' },
      { ...EMPTY_URL_STATE, owner: ['Синт-департамент||Синт-Директор & Ко = 100%'] },
      { ...EMPTY_URL_STATE, sel: '2.4', owner: [K1, K2] },
    ]
    for (const state of states) {
      const query = write(state)
      expect(read(query)).toEqual(state)
      // через строку адреса — то же
      expect(
        readModelUrl(new URL(`https://example.invalid/process-model?${query}`).searchParams),
      ).toEqual(state)
      expect(write(read(query))).toBe(query)
    }
    expect(write({ sel: '2.1', trace: 'to', depth: 'neighbours' })).toBe('sel=2.1&trace=to&depth=1')
    expect(write({ sel: '2.1', trace: 'both', depth: 'all' })).toBe('sel=2.1&trace=both&depth=all')
  })

  it('сборка: чужие параметры сохраняются, свои заменяются, недопустимое состояние не пишется', () => {
    expect(
      write(
        { process: '2.8' },
        `tab=flows&process=1.1&sel=1.1&trace=to&depth=1&owner=${KQ1}&owner=${KQ2}`,
      ),
    ).toBe('tab=flows&process=2.8')
    // `focus` прежних версий удаляется при любой сборке адреса (спринт 42)
    expect(write({ sel: '2.3.1' }, 'focus=2.3&tab=flows&sel=2.3.1')).toBe('tab=flows&sel=2.3.1')
    expect(write({}, 'focus=2.3')).toBe('')
    // depth — только с трассировкой; трассировка — только с выбранным узлом
    expect(write({ depth: 'neighbours' })).toBe('')
    expect(write({ trace: 'to', depth: 'neighbours' })).toBe('')
    expect(write({ sel: '2.1', trace: 'to', owner: [K1] })).toBe('sel=2.1&trace=to&depth=all')
    expect(write({ sel: '2.1 ', process: '2.x' })).toBe('')
    // исходные параметры не изменяются
    const params = new URLSearchParams('focus=1.1&process=1.1')
    writeModelUrl(params, { ...EMPTY_URL_STATE, process: '2.2' })
    expect(params.toString()).toBe('focus=1.1&process=1.1')
  })

  it('контрольная точка (`cp`, спринт 38): только id, подсветка одна, обратимо', () => {
    expect(read('cp=7')).toEqual({ ...EMPTY_URL_STATE, cp: 7 })
    expect(write({ cp: 7, process: '2.3' })).toBe('process=2.3&cp=7')
    for (const state of [
      { ...EMPTY_URL_STATE, cp: 1 },
      { ...EMPTY_URL_STATE, process: '2.3', sel: '2.3.1', cp: 123456789 },
    ]) {
      expect(read(write(state))).toEqual(state)
      expect(write(read(write(state)))).toBe(write(state))
    }
    // не id — отбрасывается: название, ноль, ведущий ноль, дробь, знак, слишком длинное
    for (const raw of [
      encodeURIComponent('Синт-Решение комитета'),
      '0',
      '07',
      '1.5',
      '-3',
      '+3',
      '1e3',
      '1234567890',
      '',
    ])
      expect(read(`cp=${raw}`).cp).toBeNull()
    // подсветка одна: трассировка и владелец заменяют точку
    expect(read('sel=2.1&trace=to&cp=5')).toMatchObject({ trace: 'to', cp: null })
    expect(read(`owner=${KQ1}&cp=5`)).toMatchObject({ owner: [K1], cp: null })
    expect(write({ sel: '2.1', trace: 'to', cp: 5 })).toBe('sel=2.1&trace=to&depth=all')
    // название точки в адрес не попадает ни при каком состоянии
    expect(decodeURIComponent(write({ cp: 5 }))).not.toMatch(/[А-Яа-я]/)
  })

  it('владелец-текст в адрес не попадает: ключ есть только у должности', () => {
    expect(ownerKeysOf({ kind: 'position', key: K1 })).toEqual([K1])
    expect(ownerKeysOf({ kind: 'text', text: 'Синт-Руководитель проекта' })).toEqual([])
    expect(ownerKeysOf(null)).toEqual([])
    expect(write({ owner: ownerKeysOf({ kind: 'text', text: 'Синт-Руководитель проекта' }) })).toBe(
      '',
    )
  })
})
