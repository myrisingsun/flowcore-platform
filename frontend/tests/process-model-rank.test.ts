import { describe, expect, it } from 'vitest'
import { rankGraph, type RankEdge, type Ranking } from '../src/features/process-model/rank'

/**
 * Ранжирование схемы «по связям» (спринт 42, ADR-31): обратные рёбра, колонки, компоненты и
 * порядок в колонке. Графы — синтетические, случайные — с фиксированным зерном.
 */

const edge = (source: string, target: string): RankEdge => ({
  id: `${source}>${target}`,
  source,
  target,
})

/** Детерминированный генератор (mulberry32) — случайные графы с фиксированным зерном. */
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

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Случайный граф: номера процессов разной глубины, связи — без петель и повторов пары. */
function randomGraph(seed: number): { nodes: string[]; edges: RankEdge[] } {
  const random = prng(seed)
  const count = 3 + Math.floor(random() * 30)
  const nodes: string[] = []
  for (let i = 0; i < count; i++) {
    const depth = 2 + Math.floor(random() * 3)
    const parts = [
      '2',
      ...Array.from({ length: depth - 1 }, () => String(1 + Math.floor(random() * 12))),
    ]
    const number = parts.join('.')
    if (!nodes.includes(number)) nodes.push(number)
  }
  const edges = new Map<string, RankEdge>()
  const total = Math.floor(random() * nodes.length * 2)
  for (let i = 0; i < total; i++) {
    const s = nodes[Math.floor(random() * nodes.length)]
    const t = nodes[Math.floor(random() * nodes.length)]
    if (s !== t) edges.set(`${s}>${t}`, edge(s, t))
  }
  return { nodes, edges: [...edges.values()] }
}

const plain = (r: Ranking) => ({
  col: [...r.col].sort(),
  row: [...r.row].sort(),
  back: [...r.back].sort(),
  component: [...r.component].sort(),
})

describe('rankGraph', () => {
  it('цепочка: колонки по длине пути', () => {
    const r = rankGraph(['a', 'b', 'c'], [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')])
    expect([r.col.get('a'), r.col.get('b'), r.col.get('c')]).toEqual([0, 1, 2])
    expect(r.back.size).toBe(0)
  })

  it('цикл: одно обратное ребро, колонки конечны', () => {
    const r = rankGraph(['2.1', '2.2'], [edge('2.1', '2.2'), edge('2.2', '2.1')])
    expect([...r.back]).toEqual(['2.2>2.1'])
    expect(r.col.get('2.1')).toBe(0)
    expect(r.col.get('2.2')).toBe(1)
  })

  it('цикл за входом: обход начинается с узла без предшественников', () => {
    // 2.9 → 2.3 → 2.4 → 2.3: 2.9 — без предшественников, обратное ребро — 2.4 → 2.3
    const r = rankGraph(
      ['2.3', '2.4', '2.9'],
      [edge('2.9', '2.3'), edge('2.3', '2.4'), edge('2.4', '2.3')],
    )
    expect([...r.back]).toEqual(['2.4>2.3'])
    expect([r.col.get('2.9'), r.col.get('2.3'), r.col.get('2.4')]).toEqual([0, 1, 2])
  })

  it('компоненты: большая сверху, равные — по наименьшему номеру', () => {
    const r = rankGraph(
      ['1.1', '1.2', '2.1', '2.2', '2.3', '3.1', '3.2', '4.1'],
      [edge('1.1', '1.2'), edge('2.1', '2.2'), edge('2.2', '2.3'), edge('3.2', '3.1')],
    )
    expect(['2.1', '2.2', '2.3'].map((n) => r.component.get(n))).toEqual([0, 0, 0])
    expect(['1.1', '1.2'].map((n) => r.component.get(n))).toEqual([1, 1])
    expect(['3.1', '3.2'].map((n) => r.component.get(n))).toEqual([2, 2])
    expect(r.component.get('4.1')).toBe(3)
    // ряды компоненты 0 — выше рядов компоненты 1 и так далее
    const rows = (c: number) =>
      [...r.component].filter(([, k]) => k === c).map(([n]) => r.row.get(n) as number)
    for (let c = 0; c < 3; c++) {
      expect(Math.max(...rows(c))).toBeLessThan(Math.min(...rows(c + 1)))
    }
    expect(rows(0)).toEqual([0, 0, 0])
  })

  it('порядок в колонке — по медиане соседей: пары не перекрещиваются', () => {
    // 2.1 → 2.4, 2.2 → 2.3: по номерам 2.3 был бы выше 2.4, но его сосед 2.2 ниже 2.1
    const r = rankGraph(
      ['2.1', '2.2', '2.3', '2.4', '2.5'],
      [edge('2.5', '2.1'), edge('2.5', '2.2'), edge('2.1', '2.4'), edge('2.2', '2.3')],
    )
    expect(r.row.get('2.1')).toBeLessThan(r.row.get('2.2') as number)
    expect(r.row.get('2.4')).toBeLessThan(r.row.get('2.3') as number)
  })

  it('узлы колонки компоненты занимают ряды подряд; ряды разных узлов колонки не совпадают', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { nodes, edges } = randomGraph(seed)
      const r = rankGraph(nodes, edges)
      const cells = nodes.map((n) => `${r.col.get(n)}:${r.row.get(n)}`)
      expect(new Set(cells).size).toBe(nodes.length)
    }
  })

  it('случайные графы (зерно 1…50): для не обратного ребра col(source) < col(target); результат не зависит от перестановки входа', () => {
    let backs = 0
    for (let seed = 1; seed <= 50; seed++) {
      const { nodes, edges } = randomGraph(seed)
      const r = rankGraph(nodes, edges)
      backs += r.back.size
      expect([...r.col.keys()].sort()).toEqual([...nodes].sort())
      for (const e of edges) {
        if (r.back.has(e.id)) continue
        expect(r.col.get(e.source) as number).toBeLessThan(r.col.get(e.target) as number)
      }
      // колонка — длина самой длинной цепочки: у узла колонки k > 0 есть предшественник k − 1
      for (const n of nodes) {
        const col = r.col.get(n) as number
        if (col === 0) continue
        const preds = edges.filter((e) => e.target === n && !r.back.has(e.id))
        expect(preds.some((e) => r.col.get(e.source) === col - 1)).toBe(true)
      }
      const random = prng(seed * 7919)
      const again = rankGraph(shuffle(nodes, random), shuffle(edges, random))
      expect(plain(again)).toEqual(plain(r))
    }
    // среди случайных графов есть циклы — проверка обратных рёбер не пустая
    expect(backs).toBeGreaterThan(0)
  })

  it('пустой граф и узлы без рёбер', () => {
    expect(plain(rankGraph([], []))).toEqual({ col: [], row: [], back: [], component: [] })
    const r = rankGraph(['2.10', '2.9'], [])
    expect([r.col.get('2.9'), r.col.get('2.10')]).toEqual([0, 0])
    // «2.9» раньше «2.10»: отдельные компоненты одного размера — по номеру
    expect([r.component.get('2.9'), r.component.get('2.10')]).toEqual([0, 1])
    expect([r.row.get('2.9'), r.row.get('2.10')]).toEqual([0, 1])
  })
})
