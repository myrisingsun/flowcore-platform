import { describe, expect, it } from 'vitest'
import { highlightText, legendSamples } from '../src/features/process-model/captions'
import { buildModelGraph, pointItems, type ModelGraph } from '../src/features/process-model/graph'
import { highlightOf, unlinkedHighlight } from '../src/features/process-model/highlight'
import { buildModelLayout, MODEL, type ModelLayout } from '../src/features/process-model/layout'
import { MARKER, markerPaths, pointProcessNumbers } from '../src/features/process-model/points'
import type { ViewFieldKey } from '../src/features/process-model/viewFields'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  pointsFixture,
  processPointsFixture,
} from './fixtures/processModel'

/**
 * Контрольные точки на схеме процессной модели (спринт 38, ADR-28; схема по связям — спринт 42,
 * ADR-31): маркер — только на узле своего процесса, без подъёма к предку; точки процессов без
 * связей — у строк списка «Не связаны»; маркеры по видам со счётчиком; подсветка по точке меняет
 * только стили. Синтетика.
 */

const points = () => ({ dictionary: pointsFixture(), links: processPointsFixture() })
const graphOf = (withPoints = true): ModelGraph =>
  buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), {
    ...(withPoints ? { points: points() } : {}),
  })
const ON = new Set<ViewFieldKey>(['points'])
function nodeOf<N extends { number: string }>(owner: { nodes: N[] }, number: string): N {
  const node = owner.nodes.find((n) => n.number === number)
  if (!node) throw new Error(`нет узла ${number}`)
  return node
}
const geometry = (layout: ModelLayout) =>
  JSON.stringify({
    w: layout.width,
    h: layout.height,
    nodes: layout.nodes.map(({ number, x, y, w, h, lines }) => ({ number, x, y, w, h, lines })),
    edges: layout.edges,
  })

describe('контрольные точки: граф', () => {
  it('маркер — только на узле своего процесса: точки подпроцессов к предку не поднимаются', () => {
    const graph = graphOf()
    // 2.3, 2.3.1 и 2.3.1.1 — узлы схемы: у каждого — только свои точки
    expect(nodeOf(graph, '2.3').points).toEqual([
      { linkId: 11, pointId: 1, kind: 'decision', number: '2.3' },
    ])
    expect(nodeOf(graph, '2.3.1').points).toEqual([
      { linkId: 12, pointId: 2, kind: 'milestone', number: '2.3.1' },
    ])
    expect(nodeOf(graph, '2.3.1.1').points).toEqual([
      { linkId: 13, pointId: 1, kind: 'decision', number: '2.3.1.1' },
    ])
    expect(nodeOf(graph, '2.8').points.map((p) => p.linkId)).toEqual([14, 15])
    // «разрыв» (процесса 4.7 нет) и точки без привязок на схему не попадают
    const all = graph.nodes.flatMap((n) => n.points.map((p) => p.linkId)).sort((a, b) => a - b)
    expect(all).toEqual([11, 12, 13, 14, 15])
  })

  it('точка процесса без связей — не на схеме, а у строки списка «Не связаны»', () => {
    // точка у 2.10 (без связей): ни на одном узле её нет, процесс — в списке
    const links = [
      ...processPointsFixture(),
      {
        ...processPointsFixture()[1],
        id: 17,
        process_number: '2.10',
        control_point_id: 3,
      },
    ]
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), {
      points: { dictionary: pointsFixture(), links },
    })
    expect(graph.nodes.flatMap((n) => n.points.map((p) => p.linkId))).not.toContain(17)
    expect(graph.unlinked.map((p) => p.number)).toContain('2.10')
    // точки по процессам — один расчёт для узлов схемы и строк списка
    const byProcess = pointItems(pointsFixture(), links)
    expect(byProcess.get('2.10')).toEqual([
      { linkId: 17, pointId: 3, kind: 'control', number: '2.10' },
    ])
    for (const n of graph.nodes) expect(n.points).toEqual(byProcess.get(n.number) ?? [])
    expect(byProcess.has('4.7')).toBe(false)
    // порядок — по sort, затем по id привязки
    expect(byProcess.get('2.8')?.map((p) => p.linkId)).toEqual([14, 15])
  })

  it('порядок входных данных на точки узлов не влияет; без точек — пустые списки', () => {
    const shuffled = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), {
      points: {
        dictionary: [...pointsFixture()].reverse(),
        links: [...processPointsFixture()].reverse(),
      },
    })
    expect(shuffled.nodes.map((n) => n.points)).toEqual(graphOf().nodes.map((n) => n.points))
    expect(graphOf(false).nodes.every((n) => n.points.length === 0)).toBe(true)
    // привязка к точке, которой нет в справочнике, пропускается
    const orphan = buildModelGraph(analysisTreeFixture(), [], {
      points: { dictionary: [], links: processPointsFixture() },
    })
    expect(orphan.nodes.every((n) => n.points.length === 0)).toBe(true)
  })
})

describe('контрольные точки: маркеры в узле', () => {
  it('по видам; число — когда точек вида больше одной; вправо в строке кода', () => {
    // две точки одного вида у 2.3: своя и ещё одна (привязка 18)
    const links = [...processPointsFixture(), { ...processPointsFixture()[0], id: 18, sort: 2 }]
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture(), {
      points: { dictionary: pointsFixture(), links },
    })
    const layout = buildModelLayout(graph, { fields: ON })
    const node = nodeOf(layout, '2.3')
    const counts = (n: ModelLayout['nodes'][number]) =>
      n.markers.map(({ kind, count, numbered }) => ({ kind, count, numbered }))
    expect(counts(node)).toEqual([{ kind: 'decision', count: 2, numbered: true }])
    // у 2.8 — точки по одной: без числа
    expect(counts(nodeOf(layout, '2.8'))).toEqual([
      { kind: 'control', count: 1, numbered: false },
      { kind: 'decision', count: 1, numbered: false },
    ])
    // веха подпроцесса 2.3.1 — на его узле, без числа
    expect(counts(nodeOf(layout, '2.3.1'))).toEqual([
      { kind: 'milestone', count: 1, numbered: false },
    ])
    // в строке кода: по высоте — внутри строки, справа — в поле узла, слева направо по видам
    const n = nodeOf(layout, '2.8')
    const code = n.lines.find((l) => l.kind === 'code')
    if (!code) throw new Error('нет строки кода')
    for (const m of n.markers) {
      expect(m.y).toBeGreaterThanOrEqual(code.y - 13)
      expect(m.y + MARKER).toBeLessThanOrEqual(code.y - 13 + MODEL.codeH)
    }
    const [first, last] = n.markers
    expect(first.x + MARKER).toBeLessThan(last.x)
    expect(last.x).toBeLessThanOrEqual(n.x + n.w - MODEL.padX)
    // узлы без точек — без маркеров
    expect(nodeOf(layout, '2.1').markers).toEqual([])
  })

  it('переключатель и точки не меняют координаты: узлы и рёбра те же', () => {
    const base = geometry(buildModelLayout(graphOf(false)))
    expect(geometry(buildModelLayout(graphOf(), { fields: ON }))).toBe(base)
    expect(geometry(buildModelLayout(graphOf()))).toBe(base)
    const off = buildModelLayout(graphOf())
    expect(off.nodes.every((n) => n.markers.length === 0)).toBe(true)
    // с остальными переключателями — то же
    const all = new Set<ViewFieldKey>(['owner', 'io', 'external'])
    expect(geometry(buildModelLayout(graphOf(), { fields: new Set([...all, 'points']) }))).toBe(
      geometry(buildModelLayout(graphOf(false), { fields: all })),
    )
  })

  it('фигуры — пути: флажок с древком, круг, ромб в квадрате маркера', () => {
    const flag = markerPaths('milestone', 10, 20)
    expect(flag.stem).toBe('M12 20.5 V32')
    expect(markerPaths('control', 0, 0).stem).toBeNull()
    expect(markerPaths('decision', 0, 0).shape).toBe('M6 0.5 L11.5 6 L6 11.5 L0.5 6 Z')
    for (const kind of ['milestone', 'control', 'decision'] as const)
      for (const n of markerPaths(kind, 0, 0).shape.match(/-?\d+(\.\d+)?/g) ?? [])
        expect(Math.abs(Number(n))).toBeLessThanOrEqual(MARKER)
  })

  it('легенда: маркеры — только когда они есть на схеме', () => {
    const labels = (layout: ModelLayout) => legendSamples(layout).map((s) => s.label)
    expect(labels(buildModelLayout(graphOf(), { fields: ON }))).toEqual(
      expect.arrayContaining(['Веха', 'Контроль', 'Решение']),
    )
    expect(labels(buildModelLayout(graphOf()))).not.toContain('Веха')
    expect(labels(buildModelLayout(graphOf(false), { fields: ON }))).not.toContain('Веха')
  })
})

describe('контрольные точки: подсветка', () => {
  const pointHighlight = (id: number) => ({
    kind: 'point' as const,
    id,
    numbers: pointProcessNumbers(processPointsFixture(), id),
  })

  it('процессы с точкой: «разрывы» не входят', () => {
    expect([...pointProcessNumbers(processPointsFixture(), 1)].sort()).toEqual([
      '2.3',
      '2.3.1.1',
      '2.8',
    ])
    expect([...pointProcessNumbers(processPointsFixture(), 2)]).toEqual(['2.3.1'])
    expect(pointProcessNumbers(processPointsFixture(), 4).size).toBe(0)
  })

  it('подсвечены узлы с точкой у своего процесса; стрелки между ними', () => {
    const graph = graphOf()
    const active = highlightOf(graph, pointHighlight(1))
    // решение — у 2.3, 2.3.1.1 и 2.8: подсвечены их узлы, родитель 2.3.1 — нет
    expect([...(active?.nodes ?? [])].sort()).toEqual(['2.3', '2.3.1.1', '2.8'])
    expect([...(active?.edges ?? [])]).toEqual(['2.3>2.8'])
    // веха подпроцесса 2.3.1 — подсвечен его узел, а не 2.3
    expect([...(highlightOf(graph, pointHighlight(2))?.nodes ?? [])]).toEqual(['2.3.1'])
    // точка без привязок — ничего не активно, всё приглушено
    expect(highlightOf(graph, pointHighlight(4))?.nodes.size).toBe(0)
  })

  it('строки списка «Не связаны» с точкой — подсвечены, остальные строки — приглушены', () => {
    const links = [
      ...processPointsFixture(),
      { ...processPointsFixture()[0], id: 17, process_number: '2.10' },
    ]
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
    const lit = unlinkedHighlight(graph.unlinked, {
      kind: 'point',
      id: 1,
      numbers: pointProcessNumbers(links, 1),
    })
    expect([...(lit ?? [])]).toEqual(['2.10'])
  })

  it('подсветка раскладку не меняет: раскладка от неё не зависит', () => {
    const graph = graphOf()
    const before = geometry(buildModelLayout(graph, { fields: ON }))
    highlightOf(graph, pointHighlight(1))
    expect(geometry(buildModelLayout(graph, { fields: ON }))).toBe(before)
  })

  it('подсветка словами — название точки', () => {
    expect(highlightText({ kind: 'point', label: 'Синт-Решение инвестиционного комитета' })).toBe(
      'Подсветка: контрольная точка — Синт-Решение инвестиционного комитета',
    )
  })
})
