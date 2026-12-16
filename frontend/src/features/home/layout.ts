import type { ContourCode } from '../../api/contour'

/**
 * Расположение главной: порядок секций и порядок блоков внутри секции (только id).
 * Блок между секциями не переносится — его секция задана смысловой группой.
 */
export interface HomeLayout {
  sections: string[]
  blocks: Record<string, string[]>
}

/** Секция в смысловом порядке: только блоки, которые есть у пользователя. */
export interface SectionSpec<T> {
  id: string
  title: string
  blocks: { id: string; item: T }[]
}

export const layoutKey = (contour: ContourCode) => `headcount.home.layout.${contour}`

const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string')

/** Сохранённое расположение; повреждённое или недоступное хранилище — null (смысловой порядок). */
export function readLayout(contour: ContourCode): HomeLayout | null {
  try {
    const raw = window.localStorage.getItem(layoutKey(contour))
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const { sections, blocks } = value as Record<string, unknown>
    if (
      !isIdList(sections) ||
      typeof blocks !== 'object' ||
      blocks === null ||
      Array.isArray(blocks)
    )
      return null
    const lists: Record<string, string[]> = {}
    for (const [id, list] of Object.entries(blocks)) if (isIdList(list)) lists[id] = list
    return { sections, blocks: lists }
  } catch {
    return null
  }
}

export function writeLayout(contour: ContourCode, layout: HomeLayout | null): void {
  try {
    if (layout) window.localStorage.setItem(layoutKey(contour), JSON.stringify(layout))
    else window.localStorage.removeItem(layoutKey(contour))
  } catch {
    // Хранилище недоступно (приватный режим, квота) — расположение живёт до перезагрузки.
  }
}

/** Порядок по сохранённому списку: известные id — как сохранены, новые — в конце по умолчанию. */
function ordered<T>(items: T[], idOf: (item: T) => string, saved: string[] | undefined): T[] {
  if (!saved) return items
  const rank = new Map(saved.map((id, index) => [id, index]))
  const known = items
    .filter((item) => rank.has(idOf(item)))
    .sort((a, b) => (rank.get(idOf(a)) ?? 0) - (rank.get(idOf(b)) ?? 0))
  return [...known, ...items.filter((item) => !rank.has(idOf(item)))]
}

/**
 * Применяет сохранённое расположение к смысловым секциям: сохранённые id, которых сейчас нет
 * (блоки другой роли, удалённые), пропускаются; новые блоки и секции встают в конец.
 */
export function arrange<T>(specs: SectionSpec<T>[], saved: HomeLayout | null): SectionSpec<T>[] {
  return ordered(specs, (spec) => spec.id, saved?.sections).map((spec) => ({
    ...spec,
    blocks: ordered(spec.blocks, (block) => block.id, saved?.blocks[spec.id]),
  }))
}

/** Расположение текущих секций (только id) — для сохранения. */
export function layoutOf<T>(specs: SectionSpec<T>[]): HomeLayout {
  return {
    sections: specs.map((spec) => spec.id),
    blocks: Object.fromEntries(specs.map((spec) => [spec.id, spec.blocks.map((b) => b.id)])),
  }
}

/** Перестановка элемента списка: from → to. */
export function move<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

/** «Вес» блока в сетке: 1 или 2 колонки, `full` — на всю ширину секции. */
export type BlockWeight = 1 | 2 | 'full'

/**
 * Раскладка строк секции: ширина каждого блока (в колонках) по порядку блоков, их весу и
 * числу колонок. Блоки идут строками слева направо; если следующий не помещается, строка
 * закрывается. Свободные колонки неполной строки раздаются по одной самому узкому блоку
 * строки (при равенстве — последнему), поэтому пустых ячеек нет ни в одной строке, а
 * одиночный блок последней строки растягивается на всю ширину.
 */
export function packRows(weights: BlockWeight[], columns: number): number[] {
  const spans: number[] = []
  let row: number[] = [] // индексы блоков текущей строки
  let used = 0
  const close = () => {
    for (let free = columns - used; free > 0 && row.length > 0; free -= 1) {
      let pick = row[0]
      for (const index of row) if (spans[index] <= spans[pick]) pick = index
      spans[pick] += 1
    }
    row = []
    used = 0
  }
  for (const weight of weights) {
    const want = weight === 'full' ? columns : Math.min(weight, columns)
    if (used + want > columns) close()
    row.push(spans.length)
    spans.push(want)
    used += want
    if (used === columns) {
      row = []
      used = 0
    }
  }
  close()
  return spans
}

/**
 * Слияние порядка: `next` — новый порядок id, которые сейчас на экране; id из `prev`, которых
 * на экране нет, остаются за тем же соседом, за которым стояли (в начале — в начале).
 */
export function mergeOrder(prev: string[], next: string[]): string[] {
  const result = [...next]
  const present = new Set(next)
  prev.forEach((id, index) => {
    if (present.has(id) || result.includes(id)) return
    const anchor = index > 0 ? result.indexOf(prev[index - 1]) : -1
    result.splice(anchor + 1, 0, id)
  })
  return result
}

/** Новое расположение экрана поверх прежнего: скрытые сейчас секции и блоки не теряются. */
export function mergeLayout(prev: HomeLayout, next: HomeLayout): HomeLayout {
  const blocks: Record<string, string[]> = { ...prev.blocks }
  for (const [id, list] of Object.entries(next.blocks))
    blocks[id] = mergeOrder(prev.blocks[id] ?? [], list)
  return { sections: mergeOrder(prev.sections, next.sections), blocks }
}

export const sameLayout = (a: HomeLayout, b: HomeLayout) => JSON.stringify(a) === JSON.stringify(b)
