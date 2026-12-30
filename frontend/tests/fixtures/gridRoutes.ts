import type { ProcessNode } from '../../src/api/processes'
import { conditionLookup } from '../../src/features/process-model/conditions'
import { buildModelGraph } from '../../src/features/process-model/graph'
import {
  buildStageGrid,
  layoutGrid,
  type PlacedRow,
  type StageCard,
} from '../../src/features/process-model/gridLayout'
import { gridLinks, routeCards } from '../../src/features/process-model/gridLinks'
import {
  routeLinks,
  type Route,
  type RouteCard,
  type RouteGeometry,
} from '../../src/features/process-model/gridRoutes'
import { toTree } from './processes'
import { demoConditions, type GridFixture } from './stageGrid'

/** Размеры сетки, как в `StageGrid.module.css`; высоту строки может задавать длинная должность. */
export function geometryOf(
  rows: readonly PlacedRow<StageCard>[],
  columns: number,
  {
    column = 160,
    left = 220,
    extra = () => 0,
  }: { column?: number; left?: number; extra?: () => number } = {},
): RouteGeometry {
  const lines: { top: number; bottom: number }[] = []
  let y = 0
  for (const row of rows) {
    const more = extra() / 2
    y += 10 + more
    for (let i = 0; i < row.lines; i++) {
      lines.push({ top: y, bottom: y + 58 })
      y += 58 + (i < row.lines - 1 ? 18 : 0)
    }
    y += 10 + more
  }
  return {
    bounds: Array.from({ length: columns + 1 }, (_, i) => left + i * column),
    gutter: 14,
    lines,
    bottom: y,
  }
}

/** Прокладка связей набора в сетке владельцев. */
export function routeFixture(fixture: GridFixture, options?: Parameters<typeof geometryOf>[2]) {
  const lookup = conditionLookup(demoConditions())
  const model = buildStageGrid({ ...fixture, conditions: new Map(), lookup })
  const placed = layoutGrid(model.rows)
  const graph = buildModelGraph(toTree(fixture.processes), fixture.flows)
  const links = gridLinks(placed, graph.edges, fixture.flows, lookup)
  const cards = routeCards(placed)
  const geometry = geometryOf(placed, model.columns.length, options)
  return {
    model,
    placed,
    graph,
    links,
    cards,
    geometry,
    routes: routeLinks(cards, links, geometry),
  }
}

export const cardBox = (c: RouteCard, g: RouteGeometry) => ({
  x: g.bounds[c.from] + g.gutter,
  y: g.lines[c.line].top,
  w: g.bounds[c.to + 1] - g.bounds[c.from] - 2 * g.gutter,
  h: g.lines[c.line].bottom - g.lines[c.line].top,
})

export const segmentsOf = (route: Route) =>
  route.points.slice(1).map((b, i) => ({ a: route.points[i], b }))

export type { ProcessNode }
