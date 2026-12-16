import type { ModelGraph } from './graph'

/**
 * Трассировка схемы процессной модели (спринт 37, ADR-27): какие узлы и стрелки входят в
 * цепочку от выбранного узла. Чистая функция; раскладку не меняет — результат идёт только в
 * стили (`ModelActive`).
 */

/** `to` — цепочка к узлу (кто ему передаёт), `from` — от узла, `both` — обе цепочки. */
export type TraceDirection = 'to' | 'from' | 'both'

/** `neighbours` — только соседи узла, `all` — вся цепочка. */
export type TraceDepth = 'neighbours' | 'all'

export interface TraceOptions {
  direction: TraceDirection
  depth: TraceDepth
}

/** Активные узлы (номера) и стрелки (id рёбер) схемы; остальное приглушается. */
export interface ModelActive {
  nodes: ReadonlySet<string>
  edges: ReadonlySet<string>
}

/**
 * Цепочка от узла `start` (номер узла схемы, см. `nodeOf`). «К узлу» — рёбра, по которым можно
 * дойти до него, и их источники; «от узла» — рёбра, достижимые из него, и их получатели;
 * `both` — объединение этих двух цепочек, а не всё связное с узлом: сосед источника, не ведущий
 * к `start`, в неё не входит. `neighbours` — один шаг. Узла `start` на схеме нет — пусто.
 */
export function traceFrom(
  graph: Pick<ModelGraph, 'nodes' | 'edges'>,
  start: string,
  { direction, depth }: TraceOptions,
): ModelActive {
  const nodes = new Set<string>()
  const edges = new Set<string>()
  if (!graph.nodes.some((n) => n.number === start)) return { nodes, edges }
  nodes.add(start)

  /** Обход рёбер в одну сторону: `near` — конец ребра у пройденного узла, `far` — следующий. */
  const walk = (near: 'source' | 'target', far: 'source' | 'target') => {
    const seen = new Set([start])
    let front = [start]
    while (front.length > 0) {
      const next: string[] = []
      for (const edge of graph.edges) {
        if (!front.includes(edge[near])) continue
        edges.add(edge.id)
        nodes.add(edge[far])
        if (!seen.has(edge[far])) {
          seen.add(edge[far])
          next.push(edge[far])
        }
      }
      front = depth === 'all' ? next : []
    }
  }
  if (direction !== 'from') walk('target', 'source')
  if (direction !== 'to') walk('source', 'target')
  return { nodes, edges }
}
