import { describe, expect, it } from 'vitest'
import type { Flow, ProcessPoint } from '../src/api/processModel'
import type { ProcessNode } from '../src/api/processes'
import { buildModelGraph, nodeOf } from '../src/features/process-model/graph'
import { rankGraph } from '../src/features/process-model/rank'
import { modelNode, pointsFixture } from './fixtures/processModel'
import { flow, toTree } from './fixtures/processes'

/**
 * Граф схемы «по связям» (спринт 42, ADR-31): узлы — связанные процессы любого уровня ≥ 2 без
 * подъёма к предкам, рёбра — по упорядоченной паре со счётчиком, «Не связаны» — остальные
 * процессы уровня ≥ 2. Данные синтетические.
 */

/** Детерминированный генератор (mulberry32, как в тестах ранжирования) — без потери точности. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function tree(): ProcessNode[] {
  return toTree([
    modelNode('1', 'Процессы управления и развития'),
    modelNode('1.1', 'Синт-Стратегия'),
    modelNode('1.2', 'Синт-Риски'),
    modelNode('2', 'Основные бизнес-процессы'),
    modelNode('2.3', 'Синт-Проектирование', { map_code: 'Д.3' }),
    modelNode('2.3.1', 'Синт-Эскиз'),
    modelNode('2.4', 'Синт-Разрешения'),
    modelNode('2.4.2', 'Синт-Экспертиза'),
    modelNode('2.5', 'Синт-Финансирование'),
    modelNode('3', 'Обеспечивающие бизнес-процессы'),
    modelNode('3.1', 'Синт-Закупки'),
  ])
}

function flows(): Flow[] {
  return [
    flow(1, 'Синт-выход 1', { source_number: '2.3.1', target_number: '2.4.2', is_trigger: true }),
    flow(2, '', { source_number: '2.3.1', target_number: '2.4.2' }),
    flow(3, 'Синт-выход 3', { source_text: 'Синт-Подрядчик', target_number: '3.1' }),
    flow(4, 'Синт-выход 4', { source_number: '4.7', source_missing: true, target_number: '2.5' }),
    flow(5, 'Синт-выход 5', { source_number: '2.4.2', target_number: '2.3.1' }),
    flow(6, 'Синт-выход 6', { source_number: '2', target_number: '1.1' }),
  ]
}

const link = (id: number, number: string, point: number, extra: Partial<ProcessPoint> = {}) =>
  ({
    id,
    process_number: number,
    control_point_id: point,
    responsible_key: null,
    responsible: null,
    responsible_text: null,
    note: null,
    sort: 0,
    process_missing: false,
    ...extra,
  }) satisfies ProcessPoint

const node = (graph: ReturnType<typeof buildModelGraph>, number: string) => {
  const found = graph.nodes.find((n) => n.number === number)
  if (!found) throw new Error(`нет узла ${number}`)
  return found
}

describe('граф схемы по связям', () => {
  it('связь 2.3.1 → 2.4.2 — узлы 2.3.1 и 2.4.2 с родителями уровня 2, без подъёма', () => {
    const graph = buildModelGraph(tree(), [flows()[0]])
    expect(graph.nodes.map((n) => n.number)).toEqual(['2.3.1', '2.4.2'])
    // код родителя — по карте (`displayCode`), без кода — номер
    expect(graph.nodes.map((n) => n.parent)).toEqual([
      { number: '2.3', code: 'Д.3', name: 'Синт-Проектирование' },
      { number: '2.4', code: '2.4', name: 'Синт-Разрешения' },
    ])
    expect(graph.edges).toEqual([
      { id: '2.3.1>2.4.2', source: '2.3.1', target: '2.4.2', count: 1, flowIds: [1], back: false },
    ])
    expect(nodeOf(graph, '2.3.1')).toBe('2.3.1')
    expect(nodeOf(graph, '2.3')).toBeNull()
  })

  it('узлы по номеру; внешняя сторона — узел, «разрыв» и тип — нет; без связей — в «Не связаны»', () => {
    const graph = buildModelGraph(tree(), flows())
    expect(graph.nodes.map((n) => n.number)).toEqual(['1.1', '2.3.1', '2.4.2', '2.5', '3.1'])
    expect(graph.unlinked.map((p) => p.number)).toEqual(['1.2', '2.3', '2.4'])
    expect(node(graph, '2.5').parent).toBeNull()
    // тон — по типу (корню ветки), легенда — все типы по порядку
    expect(graph.nodes.map((n) => n.tone)).toEqual(['manage', 'core', 'core', 'core', 'support'])
    expect(graph.tones).toEqual([
      { number: '1', title: 'Процессы управления и развития', tone: 'manage' },
      { number: '2', title: 'Основные бизнес-процессы', tone: 'core' },
      { number: '3', title: 'Обеспечивающие бизнес-процессы', tone: 'support' },
    ])
  })

  it('связи пары — одно ребро со счётчиком; обратное ребро — из ранжирования', () => {
    const graph = buildModelGraph(tree(), flows())
    expect(graph.edges).toEqual([
      {
        id: '2.3.1>2.4.2',
        source: '2.3.1',
        target: '2.4.2',
        count: 2,
        flowIds: [1, 2],
        back: false,
      },
      { id: '2.4.2>2.3.1', source: '2.4.2', target: '2.3.1', count: 1, flowIds: [5], back: true },
    ])
    const ranking = rankGraph(
      graph.nodes.map((n) => n.number),
      graph.edges,
    )
    expect(graph.edges.filter((e) => e.back).map((e) => e.id)).toEqual([...ranking.back])
  })

  it('входы и выходы — у своего процесса; «разрыв» и внешняя сторона — другой стороной', () => {
    const graph = buildModelGraph(tree(), flows())
    expect(node(graph, '2.3.1').outgoing).toEqual([
      {
        flowId: 1,
        outputId: null,
        name: 'Синт-выход 1',
        isTrigger: true,
        counterpart: { kind: 'process', number: '2.4.2', missing: false },
        external: false,
      },
      {
        flowId: 2,
        outputId: null,
        name: '',
        isTrigger: false,
        counterpart: { kind: 'process', number: '2.4.2', missing: false },
        external: false,
      },
    ])
    expect(node(graph, '2.3.1').inputs.map((i) => i.flowId)).toEqual([5])
    expect(node(graph, '2.5').inputs).toEqual([
      {
        flowId: 4,
        outputId: null,
        name: 'Синт-выход 4',
        isTrigger: false,
        counterpart: { kind: 'process', number: '4.7', missing: true },
        external: false,
      },
    ])
    expect(node(graph, '3.1').inputs[0]).toMatchObject({
      counterpart: { kind: 'external', text: 'Синт-Подрядчик' },
      external: true,
    })
    expect(node(graph, '1.1').inputs[0].counterpart).toEqual({
      kind: 'process',
      number: '2',
      missing: false,
    })
    expect(graph.edges.some((e) => e.source === '2' || e.target === '2')).toBe(false)
  })

  it('контрольные точки — только свои; точки процессов без связей и «разрывы» в граф не попадают', () => {
    const graph = buildModelGraph(tree(), flows(), {
      points: {
        dictionary: pointsFixture(),
        links: [
          link(21, '2.3', 1),
          link(22, '2.3.1', 2, { sort: 2 }),
          link(23, '2.3.1', 3, { sort: 1 }),
          link(24, '4.7', 1, { process_missing: true }),
          link(25, '2.5', 99),
        ],
      },
    })
    expect(node(graph, '2.3.1').points).toEqual([
      { linkId: 23, pointId: 3, kind: 'control', number: '2.3.1' },
      { linkId: 22, pointId: 2, kind: 'milestone', number: '2.3.1' },
    ])
    expect(graph.nodes.flatMap((n) => n.points.map((p) => p.linkId))).toEqual([23, 22])
  })

  it('порядок входных данных на граф не влияет; без связей — узлов нет, все в «Не связаны»', () => {
    const graph = buildModelGraph(tree(), flows())
    const reversed = buildModelGraph([...tree()].reverse(), [...flows()].reverse())
    expect(reversed).toEqual(graph)
    const empty = buildModelGraph(tree(), [])
    expect(empty.nodes).toEqual([])
    expect(empty.edges).toEqual([])
    expect(empty.unlinked.map((p) => p.number)).toEqual([
      '1.1',
      '1.2',
      '2.3',
      '2.3.1',
      '2.4',
      '2.4.2',
      '2.5',
      '3.1',
    ])
  })

  it('300 процессов и 1000 связей — граф и ранжирование быстро', () => {
    const flat: ProcessNode[] = [modelNode('1', 'Процессы управления и развития')]
    flat.push(
      modelNode('2', 'Основные бизнес-процессы'),
      modelNode('3', 'Обеспечивающие бизнес-процессы'),
    )
    const numbers: string[] = []
    for (let t = 1; t <= 3; t++) {
      for (let i = 1; i <= 20; i++) {
        const top = `${t}.${i}`
        flat.push(modelNode(top, `Синт-процесс ${top}`))
        numbers.push(top)
        for (let j = 1; j <= 4; j++) {
          const sub = `${top}.${j}`
          flat.push(modelNode(sub, `Синт-процесс ${sub}`))
          numbers.push(sub)
        }
      }
    }
    expect(numbers).toHaveLength(300)
    const random = prng(42)
    const many: Flow[] = []
    for (let id = 1; many.length < 1000; id++) {
      const s = numbers[Math.floor(random() * numbers.length)]
      const t = numbers[Math.floor(random() * numbers.length)]
      if (s !== t) many.push(flow(id, `Синт-выход ${id}`, { source_number: s, target_number: t }))
    }
    const big = toTree(flat)
    const started = performance.now()
    const graph = buildModelGraph(big, many)
    rankGraph(
      graph.nodes.map((n) => n.number),
      graph.edges,
    )
    const elapsed = performance.now() - started
    expect(graph.nodes.length).toBeGreaterThan(250)
    // цель — меньше 200 мс; граница с запасом на медленный CI
    expect(elapsed).toBeLessThan(500)
  })
})
