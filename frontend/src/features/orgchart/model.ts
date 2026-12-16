import type {
  OrgChartBlock,
  OrgChartDepartment,
  OrgChartEmployee,
  OrgChartPosition,
  OrgChartRoot,
} from '../../api/orgchart'

export type Mode = 'fact' | 'calc'

/**
 * Численность узла: база → с объектом и прирост (в режиме «Факт» база = с объектом = факт);
 * штат и вакансии — всегда по факту оргструктуры, занято = штат − вакансии.
 */
export interface Counts {
  base: number
  withObject: number
  delta: number
  staff: number
  vacancies: number
}

/** Занятые ставки: штат − вакансии. */
export const occupied = (c: Counts) => c.staff - c.vacancies

export const deptId = (dept: OrgChartDepartment) => `d:${dept.name}`
/** id блока — по стабильному `block.id` из API: имя блока в департаменте может повторяться. */
export const blockId = (dept: OrgChartDepartment, block: OrgChartBlock) =>
  `b:${dept.name}/${block.id}`
/** id прямоугольника должности — по ключу первой строки: ключи должностей не повторяются. */
export const positionId = (p: OrgChartPosition) => `p:${p.key}`

/**
 * Режим «Расчёт»: блок без данных расчёта (units = null) остаётся на факте,
 * поэтому итог = сумма по блокам (факт 368 + прирост).
 */
export function blockCounts(block: OrgChartBlock, mode: Mode): Counts {
  const fact = { staff: block.headcount, vacancies: block.vacancies }
  if (mode === 'fact')
    return { base: block.headcount, withObject: block.headcount, delta: 0, ...fact }
  const base = block.units_s0 ?? block.headcount
  const withObject = block.units_s1 ?? base
  return { base, withObject, delta: block.delta_units ?? withObject - base, ...fact }
}

/** Численность должности — как у блока (`blockCounts`), по полям должности. */
export function positionCounts(p: OrgChartPosition, mode: Mode): Counts {
  const fact = { staff: p.fact, vacancies: p.vacancies }
  if (mode === 'fact') return { base: p.fact, withObject: p.fact, delta: 0, ...fact }
  const base = p.units_s0 ?? p.fact
  const withObject = p.units_s1 ?? base
  return { base, withObject, delta: p.delta_units ?? withObject - base, ...fact }
}

/** Одна должность по слитым ключам (ADR-15): есть общий ключ. */
export const sharesKey = (a: readonly string[], b: readonly string[]) =>
  a.some((key) => b.includes(key))

/** Должность руководителя блока — по ключам (слитые строки), а не по ФИО: верно и без ФИО. */
const isHeadPosition = (block: OrgChartBlock, p: OrgChartPosition) =>
  !!block.head?.keys.some((key) => p.keys.includes(key))

/**
 * Численность прямоугольника должности. Руководитель блока — в шапке карточки, поэтому у его
 * должности строка руководителя не считается: штат, база и «с объектом» — на одну меньше
 * (база и «с объектом» — не ниже 0: расчёт мог сократить должность), вакансий — на одну
 * меньше, если руководитель — вакансия; прирост — как у должности.
 * null — прямоугольник не показывается: в должности никого не осталось.
 */
export function boxCounts(block: OrgChartBlock, p: OrgChartPosition, mode: Mode): Counts | null {
  const c = positionCounts(p, mode)
  const counts =
    block.head && isHeadPosition(block, p)
      ? {
          ...c,
          staff: c.staff - 1,
          vacancies: c.vacancies - (block.head.vacant ? 1 : 0),
          base: Math.max(0, c.base - 1),
          withObject: Math.max(0, c.withObject - 1),
        }
      : c
  return counts.staff === 0 && counts.withObject <= 0 ? null : counts
}

/**
 * Сотрудники прямоугольника должности (при ФИО): у должности руководителя без его строки —
 * с тем же ФИО, иначе первой.
 */
export function boxEmployees(block: OrgChartBlock, p: OrgChartPosition): OrgChartEmployee[] {
  const employees = p.employees ?? []
  if (!isHeadPosition(block, p) || employees.length === 0) return employees
  const at = employees.findIndex((e) => (e.fio ?? '') === (block.head?.fio ?? ''))
  const skip = Math.max(at, 0)
  return employees.filter((_, i) => i !== skip)
}

export function sumCounts(items: Counts[]): Counts {
  return items.reduce(
    (acc, c) => ({
      base: acc.base + c.base,
      withObject: acc.withObject + c.withObject,
      delta: acc.delta + c.delta,
      staff: acc.staff + c.staff,
      vacancies: acc.vacancies + c.vacancies,
    }),
    { base: 0, withObject: 0, delta: 0, staff: 0, vacancies: 0 },
  )
}

export const deptCounts = (dept: OrgChartDepartment, mode: Mode): Counts =>
  sumCounts(dept.blocks.map((b) => blockCounts(b, mode)))

export const rootCounts = (root: OrgChartRoot, mode: Mode): Counts =>
  sumCounts(root.departments.map((d) => deptCounts(d, mode)))

export const normalize = (s: string) => s.toLowerCase().replaceAll('ё', 'е').trim()

export interface Matches {
  /** блок → найденное у руководителя блока (должность, ФИО) — «Найдено» в карточке */
  blocks: Map<string, string[]>
  /** id прямоугольников найденных должностей (по названию или ФИО сотрудника) */
  positions: Set<string>
  depts: Set<string>
}

/**
 * Поиск по названию должности, а если в данных есть ФИО (переключатель «ФИО сотрудников») —
 * и по ФИО. Руководитель блока (должность, ФИО) находится в карточке блока; должность —
 * в своём прямоугольнике (без строки руководителя), если прямоугольник показывается в режиме
 * `mode` (`boxCounts`).
 */
export function findMatches(root: OrgChartRoot, query: string, mode: Mode = 'fact'): Matches {
  const q = normalize(query)
  const result: Matches = { blocks: new Map(), positions: new Set(), depts: new Set() }
  if (!q) return result
  const hit = (text: string | null | undefined) => !!text && normalize(text).includes(q)
  for (const dept of root.departments) {
    for (const block of dept.blocks) {
      const head = block.head
      const found = [head?.position, head?.fio].filter((text): text is string => hit(text))
      if (found.length > 0) result.blocks.set(blockId(dept, block), found)
      for (const p of block.positions) {
        if (!boxCounts(block, p, mode)) continue
        if (hit(p.position) || boxEmployees(block, p).some((e) => hit(e.fio)))
          result.positions.add(positionId(p))
      }
      if (found.length > 0 || block.positions.some((p) => result.positions.has(positionId(p))))
        result.depts.add(deptId(dept))
    }
  }
  return result
}

/**
 * Число найденных должностей: прямоугольники и руководители блоков. Должность руководителя,
 * найденная и в карточке, и в своём прямоугольнике, считается один раз.
 */
export function matchCount(root: OrgChartRoot, matches: Matches): number {
  let count = matches.positions.size
  for (const dept of root.departments)
    for (const block of dept.blocks) {
      if (!matches.blocks.has(blockId(dept, block))) continue
      const own = block.positions.find((p) => isHeadPosition(block, p))
      if (!own || !matches.positions.has(positionId(own))) count += 1
    }
  return count
}
