import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react'
import { isConfigurable, minWidthOf, WIDTH_MAX, WIDTH_MIN, type ColumnMeta } from './columnPrefs'

/**
 * Ширины столбцов таблицы (спринт 25). Пока ширины не заданы — обычная таблица (auto).
 * С заданными ширинами (сохранёнными или во время перетаскивания) — `table-layout: fixed` и
 * `<colgroup>`: у каждого столбца своя ширина — сохранённая, иначе `defaultWidth`, иначе
 * естественная (замер шапки в обычной раскладке), так что включение режима ничего не сдвигает.
 * Замер — в layout-эффекте до отрисовки: после загрузки сохранённых ширин таблица не «прыгает».
 * Размер обёртки меняется (окно, скрытая вкладка стала видна) — естественные ширины
 * замеряются заново; столбцы без заданной ширины растягиваются до ширины обёртки, так что
 * справа не остаётся пустого места.
 */

/** Ширина столбца, если замерить нельзя (скрытая вкладка, тесты без раскладки). */
export const FALLBACK_WIDTH = 160

export interface ColumnSizingOptions {
  /** Отрисованные столбцы в порядке таблицы, включая служебные (чекбокс, действия) */
  columns: readonly ColumnMeta[]
  /** Сохранённые ширины, px */
  widths: Record<string, number>
  setWidth: (key: string, width: number | null) => void
  /** Выключено (таблица без настройки, телефон) — обычная таблица */
  enabled: boolean
  /** Смена содержимого, после которой естественные ширины замеряются заново (пусто → данные) */
  contentKey?: string | number | boolean
}

export interface ColumnSizing {
  enabled: boolean
  /** Режим заданных ширин: table-layout fixed + colgroup */
  fixed: boolean
  tableStyle: CSSProperties | undefined
  /** Ширина столбца для <col> (undefined — без ширины) */
  colWidth: (key: string) => number | undefined
  /** Текущая ширина столбца (для разделителя), px */
  widthOf: (key: string) => number
  /** Наименьшая ширина столбца: minWidth, но не больше естественной (без рывка при ←) */
  minOf: (key: string) => number
  /** Ширина в границах столбца, целые px */
  clamp: (key: string, width: number) => number
  /** У столбца есть разделитель: с подписью и не последний */
  resizable: (column: ColumnMeta) => boolean
  /** Начало перетаскивания: замер раскладки; возвращает текущую ширину */
  start: (key: string) => number
  /** Ширина во время перетаскивания (без сохранения) */
  preview: (key: string, width: number) => void
  /** Окончание: сохранить ширину (`null` — по умолчанию) */
  commit: (key: string, width: number | null) => void
  /** Перетаскивание отменено (pointercancel, Esc) */
  cancel: () => void
  dragging: string | null
}

function measure(table: HTMLTableElement | null): Record<string, number> {
  const result: Record<string, number> = {}
  if (!table) return result
  for (const th of Array.from(table.querySelectorAll<HTMLElement>('thead th[data-col]'))) {
    // без округления: сумма долей пикселя = ширине таблицы, слова не переносятся заново
    const width = th.getBoundingClientRect().width
    if (width > 0) result[th.dataset.col as string] = width
  }
  return result
}

/** Ширины столбцов: `[ref таблицы, состояние]` — ref ставится на `<table>` (замер шапки). */
export function useColumnSizing({
  columns,
  widths,
  setWidth,
  enabled,
  contentKey,
}: ColumnSizingOptions): [RefObject<HTMLTableElement>, ColumnSizing] {
  const table = useRef<HTMLTableElement>(null)
  const [natural, setNatural] = useState<{ for: string; widths: Record<string, number> }>({
    for: '',
    widths: {},
  })
  const [drag, setDrag] = useState<{ key: string; width: number } | null>(null)
  const [container, setContainer] = useState(0)

  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns])
  const saved = enabled && columns.some((c) => widths[c.key] !== undefined)
  const signature = enabled ? `${columns.map((c) => c.key).join('|')}#${String(contentKey)}` : ''
  // Естественные ширины для этого набора столбцов ещё не замерены — одна отрисовка в обычной
  // раскладке (до отрисовки на экране), затем режим заданных ширин.
  const measuring = enabled && drag === null && natural.for !== signature
  const fixed = enabled && !measuring && (saved || drag !== null)

  const known = natural.widths
  useLayoutEffect(() => {
    const node = table.current
    if (!measuring || !node) return
    const measured = measure(node)
    // таблица не видна (скрытая вкладка) — замер позже, когда обёртка получит размер
    // (без ResizeObserver — например, в тестах без раскладки — запасные ширины сразу)
    if (Object.keys(measured).length === 0 && typeof ResizeObserver !== 'undefined') return
    setNatural({ for: signature, widths: { ...known, ...measured } })
  }, [measuring, signature, known, container])

  // Размер обёртки изменился — естественные ширины замеряются заново (не во время перетаскивания).
  const dragging = useRef(false)
  useLayoutEffect(() => {
    dragging.current = drag !== null
  })
  useLayoutEffect(() => {
    const wrapper = table.current?.parentElement
    if (!enabled || !wrapper || typeof ResizeObserver === 'undefined') return
    let last = -1
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      if (width === last) return
      const first = last === -1
      last = width
      setContainer(width)
      if (!first && !dragging.current)
        setNatural((current) => ({ for: '', widths: current.widths }))
    })
    observer.observe(wrapper)
    return () => observer.disconnect()
  }, [enabled])

  // Веб-шрифт догрузился после замера (кириллица Open Sans приходит позже латиницы) — ширины
  // заголовков изменились без изменения обёртки: естественные ширины замеряются заново, иначе
  // разделитель показывает и сдвигает от устаревшей ширины.
  useEffect(() => {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts
    if (!enabled || !fonts?.addEventListener) return
    const remeasure = () => {
      if (!dragging.current) setNatural((current) => ({ for: '', widths: current.widths }))
    }
    fonts.addEventListener('loadingdone', remeasure)
    return () => fonts.removeEventListener('loadingdone', remeasure)
  }, [enabled])

  /** Ширина столбца задана (сохранена, перетаскивается, defaultWidth) — не растягивается. */
  const pinned = (key: string) =>
    drag?.key === key || widths[key] !== undefined || byKey.get(key)?.defaultWidth !== undefined
  const raw = (key: string, from: Record<string, number> = known) =>
    drag?.key === key
      ? drag.width
      : (widths[key] ?? byKey.get(key)?.defaultWidth ?? from[key] ?? FALLBACK_WIDTH)
  // Свободное место обёртки делится между столбцами без заданной ширины.
  let scale = 1
  if (fixed && container > 0) {
    let pinnedSum = 0
    let flexSum = 0
    for (const column of columns)
      if (pinned(column.key)) pinnedSum += raw(column.key)
      else flexSum += raw(column.key)
    const free = container - pinnedSum
    if (flexSum > 0 && free > flexSum) scale = free / flexSum
  }
  const widthOf = (key: string) => (pinned(key) ? raw(key) : raw(key) * scale)
  const total = fixed ? columns.reduce((sum, c) => sum + widthOf(c.key), 0) : 0
  const last = columns.at(-1)?.key

  const minOf = (key: string) => {
    const column = byKey.get(key)
    const min = column ? minWidthOf(column) : WIDTH_MIN
    const own = known[key]
    return Math.max(WIDTH_MIN, own !== undefined ? Math.min(min, Math.floor(own)) : min)
  }
  const clamp = (key: string, width: number) =>
    Math.min(WIDTH_MAX, Math.max(minOf(key), Math.round(width)))

  const sizing: ColumnSizing = {
    enabled,
    fixed,
    tableStyle: fixed ? { width: total, minWidth: 0 } : undefined,
    colWidth: (key) => (fixed ? widthOf(key) : enabled ? byKey.get(key)?.defaultWidth : undefined),
    widthOf,
    minOf,
    clamp,
    resizable: (column) => enabled && isConfigurable(column) && column.key !== last,
    start: (key) => {
      if (fixed) return widthOf(key)
      const from = { ...known, ...measure(table.current) }
      setNatural({ for: signature, widths: from })
      return raw(key, from)
    },
    preview: (key, width) => {
      if (byKey.has(key)) setDrag({ key, width: clamp(key, width) })
    },
    commit: (key, width) => {
      setDrag(null)
      if (byKey.has(key)) setWidth(key, width === null ? null : clamp(key, width))
    },
    cancel: () => setDrag(null),
    dragging: drag?.key ?? null,
  }
  return [table, sizing]
}
