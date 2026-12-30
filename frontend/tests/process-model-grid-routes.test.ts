import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProcessNode } from '../src/api/processes'
import { conditionLookup } from '../src/features/process-model/conditions'
import { gateState } from '../src/features/process-model/gates'
import { layoutGrid } from '../src/features/process-model/gridLayout'
import { nearestPair, routeCards } from '../src/features/process-model/gridLinks'
import { outputRows } from '../src/features/process-model/graph'
import { processNote } from '../src/features/process-model/gridNotes'
import {
  routeLinks,
  type Box,
  type Route,
  type RouteCard,
  type RouteGeometry,
  type RouteLink,
} from '../src/features/process-model/gridRoutes'
import { ownerRelation } from '../src/features/process-model/highlight'
import { scenarioActivity } from '../src/features/process-model/scenario'
import { cardBox, geometryOf, routeFixture, segmentsOf } from './fixtures/gridRoutes'
import { modelNode } from './fixtures/processModel'
import { condition, mulberry32, processConditionsRow, type Rng } from './fixtures/scenario'
import { demoConditions, developerGrid, gridOwner } from './fixtures/stageGrid'
import { gate, gateArtifact } from './fixtures/stages'

/**
 * Связи сетки «Этапы и гейты» (спринт 59, ADR-47): прокладка на демо-наборе и случайных данных,
 * цвет, метки, счётчик артефактов. Проверка пересечений не пользуется отчётом самой прокладки.
 */

const EPS = 0.01
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS

/** Свободен ли на линии карточек `line` хоть один промежуток между столбцами или ячейка на пути. */
function hasGap(line: number, s: RouteCard, t: RouteCard, cards: RouteCard[], columns: number) {
  const own = cards.filter((c) => c.line === line)
  /** путь: границы этапов `from`..`to` и столбцы между ними */
  let [from, to] = [s.to + 1, t.from]
  if (t.from <= s.to && s.from <= t.to)
    [from, to] = [Math.max(s.from, t.from), Math.min(s.to, t.to) + 1]
  else if (t.to < s.from) [from, to] = [t.to + 1, s.from]
  for (let x = Math.max(from, 1); x <= Math.min(to, columns - 1); x++)
    if (!own.some((c) => c.from < x && x <= c.to)) return true
  for (let c = from; c < to; c++) if (!own.some((k) => k.from <= c && c <= k.to)) return true
  return false
}

/** Нарушения правил прокладки словами; пусто — всё верно. */
function problems(
  routes: readonly Route[],
  links: readonly RouteLink[],
  cards: RouteCard[],
  g: RouteGeometry,
): string[] {
  const out: string[] = []
  const boxes = cards.map((card) => ({ card, box: cardBox(card, g) }))
  const byId = new Map(cards.map((c) => [c.id, c]))
  if (routes.map((r) => r.id).join() !== links.map((l) => l.id).join()) out.push('не все связи')
  routes.forEach((route, i) => {
    const [s, t] = [byId.get(links[i].source)!, byId.get(links[i].target)!]
    const onEdge = (p: { x: number; y: number }, card: RouteCard) => {
      const b = cardBox(card, g)
      const [inX, inY] = [
        p.x >= b.x - EPS && p.x <= b.x + b.w + EPS,
        p.y >= b.y - EPS && p.y <= b.y + b.h + EPS,
      ]
      const side = Math.min(Math.abs(p.x - b.x), Math.abs(p.x - b.x - b.w))
      const top = Math.min(Math.abs(p.y - b.y), Math.abs(p.y - b.y - b.h))
      return inX && inY && Math.min(side, top) <= EPS
    }
    if (!onEdge(route.points[0], s)) out.push(`${route.id}: начало не на источнике`)
    if (!onEdge(route.points[route.points.length - 1], t))
      out.push(`${route.id}: конец не на приёмнике`)
    for (const { a, b } of segmentsOf(route)) {
      if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) out.push(`${route.id}: наискосок`)
      const seg = {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        w: Math.abs(a.x - b.x),
        h: Math.abs(a.y - b.y),
      }
      for (const { card, box } of boxes) {
        if (seg.x + seg.w <= box.x + EPS || seg.x >= box.x + box.w - EPS) continue
        if (seg.y + seg.h <= box.y + EPS || seg.y >= box.y + box.h - EPS) continue
        const at = `${route.id} × ${card.id}`
        if (card === s || card === t) out.push(`${at}: через свою карточку`)
        else if (seg.w > EPS) out.push(`${at}: не вертикально`)
        else if (!g.bounds.some((x) => Math.abs(x - seg.x) < g.gutter))
          out.push(`${at}: не на границе этапов`)
        else if (seg.y > box.y || seg.y + seg.h < box.y + box.h) out.push(`${at}: не насквозь`)
        else if (hasGap(card.line, s, t, cards, g.bounds.length - 1))
          out.push(`${at}: есть промежуток`)
      }
    }
    if (route.points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
      out.push('не число')
    if (links[i].tag && !route.tag) out.push(`${route.id}: нет метки`)
    if (!route.tag) return
    for (const { card, box } of boxes) if (overlap(route.tag, box)) out.push(`метка × ${card.id}`)
    for (const other of routes.slice(i + 1))
      if (other.tag && overlap(route.tag, other.tag)) out.push(`метка × метка ${other.id}`)
    if (route.tag.x < g.bounds[0] - EPS || route.tag.x + route.tag.w > g.bounds.at(-1)! + EPS)
      out.push(`${route.id}: метка за сеткой`)
  })
  return out
}

/** Линии разных сетей, которые лежат друг на друге. */
function merged(routes: readonly Route[], links: readonly RouteLink[]): string[] {
  const segs = routes.flatMap((r, i) =>
    segmentsOf(r).map((s) => ({ ...s, net: links[i].net, id: r.id })),
  )
  const out: string[] = []
  segs.forEach((p, i) =>
    segs.slice(i + 1).forEach((q) => {
      if (p.net === q.net) return
      for (const [u, v] of [
        ['x', 'y'],
        ['y', 'x'],
      ] as const) {
        if (
          Math.abs(p.a[u] - p.b[u]) > EPS ||
          Math.abs(q.a[u] - q.b[u]) > EPS ||
          Math.abs(p.a[u] - q.a[u]) > EPS
        )
          continue
        const from = Math.max(Math.min(p.a[v], p.b[v]), Math.min(q.a[v], q.b[v]))
        const to = Math.min(Math.max(p.a[v], p.b[v]), Math.max(q.a[v], q.b[v]))
        if (to - from > EPS) out.push(`${p.id} = ${q.id}`)
      }
    }),
  )
  return out
}

interface Lane {
  kind: 'channel' | 'corridor'
  /** канал или коридор */
  place: string
  /** сколько линий помещается рядом */
  room: number
  middle: number
  at: number
  lo: number
  hi: number
  net: string
}

/** Отрезки линий в каналах и коридорах — по координатам, без сведений самой прокладки. */
function lanesOf(routes: readonly Route[], links: readonly RouteLink[], g: RouteGeometry): Lane[] {
  return routes.flatMap((route, i) =>
    segmentsOf(route).flatMap(({ a, b }): Lane[] => {
      const net = links[i].net
      if (Math.abs(a.x - b.x) <= EPS) {
        const n = g.bounds.findIndex((x) => Math.abs(x - a.x) < g.gutter)
        if (n < 0 || Math.abs(a.y - b.y) <= EPS) return []
        const [lo, hi] = [Math.min(a.y, b.y), Math.max(a.y, b.y)]
        return [
          {
            kind: 'channel',
            place: `x${n}`,
            room: 6,
            middle: g.bounds[n],
            at: a.x,
            lo,
            hi,
            net,
          },
        ]
      }
      const k = g.lines.findIndex((line) => a.y < line.bottom + EPS)
      // у бокового края карточки — не коридор
      if (k >= 0 && a.y >= g.lines[k].top - EPS) return []
      const n = k < 0 ? g.lines.length : k
      const top = n === 0 ? 0 : g.lines[n - 1].bottom
      const low = n === g.lines.length ? g.bottom : g.lines[n].top
      const [lo, hi] = [Math.min(a.x, b.x), Math.max(a.x, b.x)]
      const room = Math.floor((low - top - 8) / 3) + 1
      return [
        { kind: 'corridor', place: `y${n}`, room, middle: (top + low) / 2, at: a.y, lo, hi, net },
      ]
    }),
  )
}

/** Наибольшее число разных сетей рядом среди отрезков, связанных с `lane` перекрытием. */
function crowd(all: readonly Lane[], lane: Lane, g: RouteGeometry): number {
  /** место вдоль отрезка: чётное — промежуток, нечётное — столбец или линия карточек */
  const cellOf = (at: number) => {
    if (lane.kind === 'corridor') {
      const n = g.bounds.findIndex((x) => Math.abs(x - at) < g.gutter)
      return n >= 0 ? 2 * n : 2 * g.bounds.findIndex((x) => x > at) - 1
    }
    const k = g.lines.findIndex((line) => at <= line.bottom + EPS)
    if (k < 0) return 2 * g.lines.length
    return at < g.lines[k].top - EPS ? 2 * k : 2 * k + 1
  }
  const own = all
    .filter((s) => s.place === lane.place)
    .map((s) => ({ net: s.net, lo: cellOf(s.lo), hi: cellOf(s.hi), it: s }))
  const group = new Set(own.filter((s) => s.it === lane))
  for (const s of group) for (const t of own) if (t.lo <= s.hi && s.lo <= t.hi) group.add(t)
  return Math.max(
    ...[...group].map(
      (s) => new Set([...group].filter((t) => t.lo <= s.lo && s.lo <= t.hi).map((t) => t.net)).size,
    ),
  )
}

const int = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1))

/** Случайная сетка и связи между любыми карточками. */
function randomGrid(rng: Rng, columns: number, rows: number, perRow: number, count: number) {
  const placed = layoutGrid(
    Array.from({ length: rows }, (_, r) => ({
      key: `r${r}`,
      items: Array.from({ length: int(rng, 0, perRow) }, (_, i) => {
        const from = int(rng, 0, columns - 1)
        const to = rng() < 0.15 ? columns - 1 : Math.min(columns - 1, from + int(rng, 0, 3))
        return { id: `r${r}/${i}`, from: rng() < 0.1 ? 0 : from, to }
      }),
    })),
  ) as unknown as Parameters<typeof routeCards>[0]
  const cards = routeCards(placed)
  const links: RouteLink[] = []
  for (let i = 0; i < count && cards.length > 1; i++) {
    const s = cards[int(rng, 0, cards.length - 1)]
    const t = cards[int(rng, 0, cards.length - 1)]
    if (s === t) continue
    const tag = rng() < 0.2 ? { w: int(rng, 40, 110), h: 14 } : undefined
    links.push({ id: `l${i}`, source: s.id, target: t.id, net: `${s.id}|${rng() < 0.3}`, tag })
  }
  return { placed, cards, links }
}

describe('прокладка линий', () => {
  it('фикстура связей — та же, что в демо-наборе backend', () => {
    const src = readFileSync(resolve(__dirname, '../../backend/app/demo/processes.py'), 'utf-8')
    const own = [
      ...src.matchAll(/\("([\d.]+)", "[^"]+", "([\d.]+)", (?:True|False), (None|"[^"]+")\)/g),
    ].map((m) => `${m[1]}>${m[2]}${m[3] === 'None' ? '' : '?'}`)
    expect(own).toHaveLength(28)
    expect(
      developerGrid().flows.map(
        (f) =>
          `${f.source_number}>${f.target_number}${f.condition_value_ids.length > 0 ? '?' : ''}`,
      ),
    ).toEqual(own)
  })

  it.each([
    ['узкие столбцы', { column: 160 }],
    ['широкие столбцы', { column: 172.5 }],
  ])('демо-набор, %s: нарисованы все 28 связей, проходы — только разрешённые', (_, options) => {
    const f = routeFixture(developerGrid(), options)
    expect(f.routes).toHaveLength(28)
    expect(problems(f.routes, f.links, f.cards, f.geometry)).toEqual([])
    expect(merged(f.routes, f.links)).toEqual([])
    // проходы — под процессами на все восемь этапов и там, где промежутка на пути нет
    const under = new Set(f.routes.flatMap((r) => r.passes.map((p) => p.card.split('/')[1])))
    for (const card of ['5.3:1', '6.2:1', '7.1:1']) expect(under).toContain(card)
  })

  it('случайные сетки: 300 наборов, 1–12 столбцов', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rng = mulberry32(seed)
      const columns = int(rng, 1, 12)
      const { placed, cards, links } = randomGrid(rng, columns, int(rng, 1, 14), 4, int(rng, 1, 40))
      const geometry = geometryOf(placed, columns, { extra: () => int(rng, 0, 30) })
      const found = problems(routeLinks(cards, links, geometry), links, cards, geometry)
      expect(found, `зерно ${seed}`).toEqual([])
    }
  })

  it('чужие линии сходятся только при нехватке мест и не закрывают границу этапа', () => {
    let joined = 0
    for (let seed = 1; seed <= 300; seed++) {
      const rng = mulberry32(seed)
      const columns = int(rng, 2, 10)
      const count = seed % 3 === 0 ? int(rng, 80, 160) : int(rng, 1, 40)
      const { placed, cards, links } = randomGrid(rng, columns, int(rng, 2, 14), 4, count)
      const geometry = geometryOf(placed, columns)
      const routes = routeLinks(cards, links, geometry)
      const segs = lanesOf(routes, links, geometry)
      for (const s of segs)
        if (s.kind === 'channel') expect(Math.abs(s.at - s.middle)).toBeGreaterThanOrEqual(2 - EPS)
      for (const [i, p] of segs.entries())
        for (const q of segs.slice(i + 1)) {
          if (p.place !== q.place || p.net === q.net || Math.abs(p.at - q.at) > EPS) continue
          if (Math.min(p.hi, q.hi) - Math.max(p.lo, q.lo) <= EPS) continue
          joined += 1
          // больше сетей рядом, чем мест: 6 в канале, 4 в коридоре
          expect(crowd(segs, p, geometry), `зерно ${seed}, ${p.place}`).toBeGreaterThan(p.room)
        }
    }
    // проверка не пустая: тесные сетки в наборе есть
    expect(joined).toBeGreaterThan(0)
  })

  it('размеров ещё нет (все нули) — без ошибок и нечисел', () => {
    const f = routeFixture(developerGrid())
    const zero = { bounds: f.geometry.bounds.map(() => 0), gutter: 0, bottom: 0 }
    const lines = f.geometry.lines.map(() => ({ top: 0, bottom: 0 }))
    const routes = routeLinks(f.cards, f.links, { ...zero, lines })
    expect(routes).toHaveLength(28)
    expect(routes.flatMap((r) => r.points).every((p) => p.x === p.x && p.y === p.y)).toBe(true)
  })

  it('200 процессов × 8 этапов × 400 связей — быстрее 200 мс', () => {
    const rng = mulberry32(59)
    const { placed, cards, links } = randomGrid(rng, 8, 100, 4, 400)
    const geometry = geometryOf(placed, 8)
    expect(cards.length).toBeGreaterThan(150)
    expect(routeLinks(cards, links, geometry)).toHaveLength(links.length)
    // процессорное время, лучший из пяти: ожидание на загруженном раннере не считается. pool
    // не задан, у vitest 5 это `forks`: файл — в своём процессе, чужих тестов в `cpuUsage` нет
    const times = Array.from({ length: 5 }, () => {
      const start = process.cpuUsage()
      routeLinks(cards, links, geometry)
      const { user, system } = process.cpuUsage(start)
      return (user + system) / 1000
    })
    expect(Math.min(...times)).toBeLessThan(200)
  })
})

describe('связи сетки', () => {
  it('ближайшие повторы: одновременно, затем вперёд, назад — если иначе нельзя', () => {
    const [a, b, c] = [
      { from: 0, to: 1 },
      { from: 3, to: 3 },
      { from: 6, to: 7 },
    ]
    expect(nearestPair([a, c], [b])).toEqual([a, b])
    expect(nearestPair([b], [a, c])).toEqual([b, c])
    expect(nearestPair([a, b], [{ from: 3, to: 5 }])).toEqual([b, { from: 3, to: 5 }])
    expect(nearestPair([c], [a, b])).toEqual([c, b])
    expect(nearestPair([], [a])).toBeNull()
  })

  it('цвет — по владельцам: передача, один владелец, слитые должности, владелец не указан', () => {
    const f = routeFixture(developerGrid())
    const at = new Map(f.links.map((l) => [l.id, l]))
    const owner = new Map(developerGrid().processes.map((p) => [p.number, p.owner]))
    for (const l of f.links) expect(l.transfer).toBe(owner.get(l.from) !== owner.get(l.to))
    expect(at.get('3.1>3.2.1')!.transfer).toBe(true)

    const plain = modelNode('1.1', 'Синт-А', gridOwner(1))
    expect(ownerRelation(plain, modelNode('1.2', 'Синт-Б', gridOwner(1)))).toBe('same')
    expect(ownerRelation(plain, modelNode('1.3', 'Синт-В', gridOwner(2)))).toBe('transfer')
    expect(ownerRelation(plain, modelNode('1.4', 'Синт-Г', { owner: null }))).toBe('unknown')
    // слитые должности: у второй — ключ первой среди своих
    const [meta] = plain.roles_meta
    const second = {
      ...meta,
      key: 'Синт|Синт|Синт-слитая',
      keys: ['Синт|Синт|Синт-слитая', meta.key!],
    }
    const joined = modelNode('1.5', 'Синт-Д', { ...gridOwner(1), roles_meta: [second] })
    expect(ownerRelation(plain, joined)).toBe('same')
  })

  it('метка — только у условной связи: коротко на линии, целиком в подсказке', () => {
    const f = routeFixture(developerGrid())
    expect(f.links.filter((l) => l.condition).map((l) => l.id)).toEqual(['5.2.1>5.2.2'])
    const own = f.links.find((l) => l.condition)!
    expect(own.condition!.short).toBe('если Синт-Проектное')
    expect(own.condition!.full).toContain('Синт-Финансирование: Синт-Проектное')
    expect(f.routes.filter((r) => r.tag).map((r) => r.id)).toEqual([own.id])
  })

  it('строка пояснения считает связи и передачи; без ФИО', () => {
    const { graph } = routeFixture(developerGrid())
    const index = new Map(developerGrid().processes.map((p) => [p.number, p]))
    const node = graph.nodes.find((n) => n.number === '2.1')!
    const text = processNote(node, index, new Set(index.keys()))
    expect(text).toBe('Выбран процесс 2.1: входов 1, выходов 2, передач другому владельцу 3')
    expect(processNote(node, index, new Set(['2.1', '2.2']))).toMatch(/Без линии: 2 — /)
    // одно название у двух получателей — один выход, как в списке панели
    const [a, b] = node.outgoing
    const same = { ...node, outgoing: [a, { ...b, name: a.name }] }
    expect(outputRows(same)).toHaveLength(1)
    expect(processNote(same, index, new Set(index.keys()))).toContain(
      'входов 1, выходов 1 (получателей 2), передач другому владельцу 3',
    )
    // этапов нет у самого процесса: вторая сторона ни при чём
    const unplaced = processNote(node, index, new Set(['2.2']))
    expect(unplaced).toContain('У процесса не указаны этапы')
    expect(unplaced).not.toContain('Без линии')
  })
})

describe('сценарий и артефакты гейтов', () => {
  const lookup = conditionLookup(demoConditions())
  const stateOf = (code: string, selection: Map<number, number>) => {
    const grid = developerGrid()
    const { inactiveProcesses } = scenarioActivity(
      {
        processes: grid.processes,
        flows: grid.flows,
        processConditions: grid.processConditions,
        lookup,
      },
      selection,
    )
    const index = new Map<string, ProcessNode>(grid.processes.map((p) => [p.number, p]))
    return gateState(
      grid.gates.find((g) => g.code === code)!,
      { selection, lookup, index, inactive: inactiveProcesses },
    )
  }

  it('в демо-наборе у G4 число обязательных артефактов зависит от финансирования', () => {
    expect(stateOf('G4', new Map()).required).toHaveLength(3)
    expect(stateOf('G4', new Map([[3, 31]])).required).toHaveLength(3)
    const own = stateOf('G4', new Map([[3, 32]]))
    expect(own.required).toHaveLength(2)
    expect(own.skipped.map((i) => i.artifact.source_number)).toEqual(['5.2.1'])
    expect([...own.sources]).toEqual(['3.1.1', '3.1'])
    expect(own.owners).toHaveLength(2)
  })

  it('артефакт без условия обязателен в любом сценарии', () => {
    const [byClass, byContract, byMoney] = demoConditions().map((c) => c.values.map((v) => v.id))
    for (const a of byClass)
      for (const b of byContract)
        for (const c of byMoney)
          for (const g of developerGrid().gates) {
            const { required } = stateOf(
              g.code,
              new Map([
                [1, a],
                [2, b],
                [3, c],
              ]),
            )
            for (const artifact of g.artifacts.filter((x) => x.condition_value_ids.length === 0))
              expect(required.map((i) => i.artifact.id)).toContain(artifact.id)
          }
  })

  it('нужен, но источник не действует — предупреждение, а не пропуск', () => {
    const p = modelNode('1.1', 'Синт-А', gridOwner(1))
    const own = gate(1, 71, 'G1', [
      gateArtifact(1, 'Синт-Акт', '1.1'),
      gateArtifact(2, 'Синт-План', null),
      gateArtifact(3, 'Синт-Смета', '9.9', { source_missing: true }),
    ])
    const context = {
      selection: new Map([[1, 11]]),
      lookup,
      index: new Map([['1.1', p]]),
      inactive: new Set(['1.1']),
    }
    const state = gateState(own, context)
    expect(state.required.map((i) => i.stopped)).toEqual([true, false, false])
    expect(state.required.map((i) => i.source?.number ?? null)).toEqual(['1.1', null, null])
  })

  it('условие заменяет один процесс другим: первый гаснет, второй включается', () => {
    const swap = conditionLookup([condition(1, 'Синт-Подряд', ['Синт-свой', 'Синт-внешний'])])
    const processes = ['1.1', '1.2', '1.3'].map((n) => ({ number: n }))
    const processConditions = [processConditionsRow('1.1', [11]), processConditionsRow('1.2', [12])]
    const off = (value: number) => [
      ...scenarioActivity(
        { processes, flows: [], processConditions, lookup: swap },
        new Map([[1, value]]),
      ).inactiveProcesses,
    ]
    expect(off(11)).toEqual(['1.2'])
    expect(off(12)).toEqual(['1.1'])
    const index = new Map(['1.1', '1.2'].map((n) => [n, modelNode(n, `Синт-${n}`, gridOwner(1))]))
    const own = gate(1, 71, 'G1', [
      gateArtifact(1, 'Синт-Акт', '1.1', { condition_value_ids: [11] }),
      gateArtifact(2, 'Синт-Акт приёмки', '1.2', { condition_value_ids: [12] }),
    ])
    for (const [value, source] of [
      [11, '1.1'],
      [12, '1.2'],
    ] as const) {
      const context = {
        selection: new Map([[1, value]]),
        lookup: swap,
        index,
        inactive: new Set(off(value)),
      }
      const state = gateState(own, context)
      expect([...state.sources]).toEqual([source])
      expect(state.required.some((i) => i.stopped)).toBe(false)
    }
  })
})
