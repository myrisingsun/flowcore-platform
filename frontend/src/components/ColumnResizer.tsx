import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { WIDTH_MAX, type ColumnMeta } from './columnPrefs'
import { cx } from './cx'
import type { ColumnSizing } from './useColumnSizing'
import styles from './Table.module.css'

/** Шаг клавиатуры: стрелка — 16 px, Shift + стрелка — 64 px. */
const STEP = 16
const STEP_LARGE = 64

/**
 * Разделитель ширины на правом краю заголовка столбца: перетаскивание мышью и пальцем
 * (pointer events с захватом указателя), клавиатура (←/→, Shift — крупный шаг, Home — по
 * умолчанию), двойной щелчок — ширина по умолчанию. Esc во время перетаскивания — отмена
 * (исходная ширина), окно `Modal` при этом не закрывается.
 */
export function ColumnResizer({ column, sizing }: { column: ColumnMeta; sizing: ColumnSizing }) {
  const drag = useRef<{
    pointer: number
    x: number
    start: number
    width: number
    moved: boolean
    target: HTMLSpanElement
  } | null>(null)
  const escape = useRef<((event: globalThis.KeyboardEvent) => void) | null>(null)
  const sizingRef = useRef(sizing)
  useEffect(() => {
    sizingRef.current = sizing
  })
  // Снятие слушателя Esc при размонтировании во время перетаскивания.
  useEffect(
    () => () => {
      if (escape.current) window.removeEventListener('keydown', escape.current, true)
    },
    [],
  )
  if (!sizing.resizable(column)) return null
  const key = column.key
  const width = Math.round(sizing.widthOf(key))

  const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const start = sizing.start(key)
    const target = event.currentTarget
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      start,
      width: start,
      moved: false,
      target,
    }
    target.setPointerCapture?.(event.pointerId)
    // Esc — в фазе перехвата на window: раньше слоёв (Modal), отмена без закрытия окна.
    const onEscape = (key: globalThis.KeyboardEvent) => {
      if (key.key !== 'Escape' || !drag.current) return
      key.preventDefault()
      key.stopPropagation()
      const current = drag.current
      drag.current = null
      stopEscape()
      if (current.target.hasPointerCapture?.(current.pointer))
        current.target.releasePointerCapture(current.pointer)
      sizingRef.current.cancel()
    }
    escape.current = onEscape
    window.addEventListener('keydown', onEscape, true)
  }
  const stopEscape = () => {
    if (escape.current) window.removeEventListener('keydown', escape.current, true)
    escape.current = null
  }
  const onPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    const current = drag.current
    if (!current || event.pointerId !== current.pointer) return
    const next = sizing.clamp(key, current.start + event.clientX - current.x)
    if (next === current.width) return
    current.width = next
    current.moved = true
    sizing.preview(key, next)
  }
  const finish = (event: PointerEvent<HTMLSpanElement>, save: boolean) => {
    const current = drag.current
    if (!current || event.pointerId !== current.pointer) return
    drag.current = null
    stopEscape()
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    // Нажатие без сдвига (в том числе первое из двойного щелчка) ширину не сохраняет.
    if (save && current.moved) sizing.commit(key, current.width)
    else sizing.cancel()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Home') {
      event.preventDefault()
      sizing.commit(key, null)
      return
    }
    const sign = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!sign) return
    event.preventDefault()
    const step = event.shiftKey ? STEP_LARGE : STEP
    sizing.commit(key, sizing.start(key) + sign * step)
  }

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Ширина столбца «${column.header}»`}
      aria-valuenow={width}
      aria-valuemin={Math.min(sizing.minOf(key), width)}
      aria-valuemax={WIDTH_MAX}
      aria-valuetext={`${width} пикселей`}
      tabIndex={0}
      title="Перетащите или нажимайте ← и →; двойной щелчок — ширина по умолчанию"
      className={cx(styles.resizer, sizing.dragging === key && styles.resizing)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, true)}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        event.preventDefault()
        sizing.commit(key, null)
      }}
      onClick={(event) => event.stopPropagation()}
    />
  )
}

/** Ширины столбцов таблицы (`<colgroup>`), когда они заданы. */
export function ColGroup({
  columns,
  sizing,
}: {
  columns: readonly ColumnMeta[]
  sizing: ColumnSizing
}) {
  if (!sizing.enabled) return null
  const widths = columns.map((column) => sizing.colWidth(column.key))
  if (widths.every((width) => width === undefined)) return null
  return (
    <colgroup>
      {columns.map((column, index) => (
        <col
          key={column.key}
          style={widths[index] === undefined ? undefined : { width: widths[index] }}
        />
      ))}
    </colgroup>
  )
}
