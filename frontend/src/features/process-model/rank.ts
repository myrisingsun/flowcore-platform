/**
 * Ранжирование схемы «по связям» (спринт 42, ADR-31): обратные рёбра, колонки, компоненты
 * связности и порядок узлов в колонке. Чистая функция: результат зависит только от множеств
 * узлов и рёбер, порядок входных данных на него не влияет — всё упорядочено по номерам.
 */

export interface RankEdge {
  id: string
  source: string
  target: string
}

export interface Ranking {
  /** номер узла → колонка (0 — без предшественников) */
  col: Map<string, number>
  /** номер узла → ряд в колонке (0 — верхний), сквозной по компонентам */
  row: Map<string, number>
  /** id обратных рёбер (не участвуют в расчёте колонок) */
  back: Set<string>
  /** номер узла → индекс компоненты связности (0 — самая большая) */
  component: Map<string, number>
}

/** Номера по сегментам: «2.9» раньше «2.10». */
export function compareNumbers(a: string, b: string): number {
  const x = a.split('.')
  const y = b.split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d) return d
  }
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0)
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Проходы упорядочивания в колонке: слева направо, справа налево, и ещё раз. */
const SWEEPS = 4

/** Медиана позиций; при чётном числе — середина двух средних. */
function median(values: number[]): number {
  values.sort((a, b) => a - b)
  const mid = values.length >> 1
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

export function rankGraph(nodes: readonly string[], edges: readonly RankEdge[]): Ranking {
  const order = [...new Set(nodes)].sort(compareNumbers)
  const known = new Set(order)
  const list = edges
    .filter((e) => known.has(e.source) && known.has(e.target))
    .sort(
      (a, b) =>
        compareNumbers(a.source, b.source) ||
        compareNumbers(a.target, b.target) ||
        compareIds(a.id, b.id),
    )
  /** исходящие рёбра узла — по номеру получателя */
  const out = new Map<string, RankEdge[]>(order.map((n) => [n, []]))
  const hasInput = new Set<string>()
  for (const e of list) {
    out.get(e.source)?.push(e)
    hasInput.add(e.target)
  }

  // 1. обратные рёбра: обход в глубину от узлов без предшественников, затем от оставшихся;
  // ребро в узел, который ещё в стеке обхода, — обратное
  const back = new Set<string>()
  const state = new Map<string, 'open' | 'done'>()
  const visit = (start: string) => {
    if (state.has(start)) return
    state.set(start, 'open')
    const stack: Array<{ node: string; next: number }> = [{ node: start, next: 0 }]
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const outgoing = out.get(top.node) ?? []
      if (top.next >= outgoing.length) {
        state.set(top.node, 'done')
        stack.pop()
        continue
      }
      const e = outgoing[top.next++]
      const seen = state.get(e.target)
      if (seen === 'open') back.add(e.id)
      else if (seen === undefined) {
        state.set(e.target, 'open')
        stack.push({ node: e.target, next: 0 })
      }
    }
  }
  for (const n of order) if (!hasInput.has(n)) visit(n)
  for (const n of order) visit(n)

  // 2. колонка — длина самой длинной цепочки предшественников по прямым рёбрам
  // (топологический порядок по Кану; без обратных рёбер граф ацикличен)
  const forward = list.filter((e) => !back.has(e.id))
  const pending = new Map<string, number>(order.map((n) => [n, 0]))
  const next = new Map<string, string[]>(order.map((n) => [n, []]))
  for (const e of forward) {
    pending.set(e.target, (pending.get(e.target) ?? 0) + 1)
    next.get(e.source)?.push(e.target)
  }
  const col = new Map<string, number>(order.map((n) => [n, 0]))
  const queue = order.filter((n) => pending.get(n) === 0)
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i]
    const c = (col.get(n) ?? 0) + 1
    for (const t of next.get(n) ?? []) {
      if (c > (col.get(t) ?? 0)) col.set(t, c)
      const left = (pending.get(t) ?? 0) - 1
      pending.set(t, left)
      if (left === 0) queue.push(t)
    }
  }

  // 3. компоненты связности по неориентированным рёбрам: большая — первой, равные — по
  // наименьшему номеру. Сосед — по паре без направления, один раз: встречные рёбра пары (2.1 → 2.2
  // и 2.2 → 2.1) не удваивают вес соседа в медиане
  const neighbours = new Map<string, string[]>(order.map((n) => [n, []]))
  const pairs = new Set<string>()
  for (const e of list) {
    if (e.source === e.target) continue
    const [a, b] =
      compareNumbers(e.source, e.target) < 0 ? [e.source, e.target] : [e.target, e.source]
    const pair = `${a}\n${b}`
    if (pairs.has(pair)) continue
    pairs.add(pair)
    neighbours.get(a)?.push(b)
    neighbours.get(b)?.push(a)
  }
  const groups: string[][] = []
  const seen = new Set<string>()
  for (const n of order) {
    if (seen.has(n)) continue
    seen.add(n)
    const group = [n]
    for (let i = 0; i < group.length; i++) {
      for (const m of neighbours.get(group[i]) ?? []) {
        if (!seen.has(m)) {
          seen.add(m)
          group.push(m)
        }
      }
    }
    group.sort(compareNumbers)
    groups.push(group)
  }
  // обход идёт по возрастанию номеров, поэтому при равном размере порядок групп уже по номеру
  groups.sort((a, b) => b.length - a.length || compareNumbers(a[0], b[0]))
  const component = new Map<string, number>()
  groups.forEach((group, index) => group.forEach((n) => component.set(n, index)))

  // 4. порядок в колонке внутри компоненты: проходы по медиане позиций соседей в колонках слева
  // (проход слева направо) или справа (справа налево); равенство — по номеру
  const row = new Map<string, number>()
  let offset = 0
  for (const group of groups) {
    const width = Math.max(...group.map((n) => col.get(n) ?? 0)) + 1
    const columns: string[][] = Array.from({ length: width }, () => [])
    for (const n of group) columns[col.get(n) ?? 0].push(n)
    const pos = new Map<string, number>()
    const place = (c: number) => columns[c].forEach((n, i) => pos.set(n, i))
    columns.forEach((_, c) => place(c))
    for (let sweep = 0; sweep < SWEEPS; sweep++) {
      const ltr = sweep % 2 === 0
      for (let step = 1; step < width; step++) {
        const c = ltr ? step : width - 1 - step
        const key = new Map<string, number>()
        for (const n of columns[c]) {
          const near = (neighbours.get(n) ?? [])
            .filter((m) => {
              const mc = col.get(m) ?? 0
              return ltr ? mc < c : mc > c
            })
            .map((m) => pos.get(m) ?? 0)
          key.set(n, near.length > 0 ? median(near) : (pos.get(n) ?? 0))
        }
        columns[c].sort((a, b) => (key.get(a) ?? 0) - (key.get(b) ?? 0) || compareNumbers(a, b))
        place(c)
      }
    }
    for (const n of group) row.set(n, offset + (pos.get(n) ?? 0))
    offset += Math.max(...columns.map((c) => c.length))
  }

  return { col, row, back, component }
}
