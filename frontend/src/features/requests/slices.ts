import type { PositionRow } from '../../api/requests'

export type SliceKind = 'bu' | 'subdivision' | 'position'

export interface Sums {
  fact: number
  units_s0: number
  units_s1: number
  delta_units: number
  fte_s0: number
  fte_s1: number
  delta_fte: number
}

export interface TreeNode extends Sums {
  key: string
  name: string
  /** Пояснение под названием (например, БЮ у подразделения) */
  hint?: string
  children: TreeNode[]
}

const SUM_KEYS: Array<keyof Sums> = [
  'fact',
  'units_s0',
  'units_s1',
  'delta_units',
  'fte_s0',
  'fte_s1',
  'delta_fte',
]

const zero = (): Sums => ({
  fact: 0,
  units_s0: 0,
  units_s1: 0,
  delta_units: 0,
  fte_s0: 0,
  fte_s1: 0,
  delta_fte: 0,
})

function add(target: Sums, row: Sums) {
  for (const key of SUM_KEYS) target[key] += Number(row[key])
}

const leaf = (row: PositionRow): TreeNode => ({
  key: `p:${row.position_key}`,
  name: row.position,
  children: [],
  ...pick(row),
})

function pick(row: Sums): Sums {
  return Object.fromEntries(SUM_KEYS.map((key) => [key, Number(row[key])])) as unknown as Sums
}

function group(
  rows: PositionRow[],
  keyOf: (row: PositionRow) => string,
  build: (key: string, items: PositionRow[]) => TreeNode,
): TreeNode[] {
  const groups = new Map<string, PositionRow[]>()
  for (const row of rows) {
    const key = keyOf(row)
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups].map(([key, items]) => build(key, items))
}

const sumOf = (rows: Sums[]): Sums => {
  const sums = zero()
  for (const row of rows) add(sums, row)
  return sums
}

/**
 * Дерево среза из одного ответа group_by=position: суммы считаются на клиенте.
 * bu: БЮ → подразделение → должность; subdivision: подразделение → должность.
 */
export function buildTree(rows: PositionRow[], kind: Exclude<SliceKind, 'position'>): TreeNode[] {
  const bySubdivision = (items: PositionRow[], prefix: string, showBu: boolean) =>
    group(
      items,
      (row) => `${row.business_unit}/${row.subdivision}`,
      (key, list) => ({
        key: `${prefix}s:${key}`,
        name: list[0].subdivision,
        hint: showBu ? list[0].business_unit : undefined,
        children: list.map(leaf),
        ...sumOf(list),
      }),
    )
  if (kind === 'subdivision') return bySubdivision(rows, '', true)
  return group(
    rows,
    (row) => row.business_unit,
    (key, list) => ({
      key: `b:${key}`,
      name: key,
      children: bySubdivision(list, `${key}/`, false),
      ...sumOf(list),
    }),
  )
}

/** Прирост по бизнес-юнитам для диаграммы. */
export function deltaByBusinessUnit(rows: PositionRow[]): Array<{ name: string; value: number }> {
  return buildTree(rows, 'bu').map((node) => ({ name: node.name, value: node.delta_units }))
}
