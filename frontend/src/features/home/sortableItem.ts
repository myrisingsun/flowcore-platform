import { createContext, useContext, type CSSProperties, type ReactNode } from 'react'

/** Перестановка карточки блока: узел, сдвиг при перетаскивании и ручка в шапке. */
export interface SortableItem {
  /** Узел перестановки (ref элемента) */
  attach: (node: HTMLElement | null) => void
  style: CSSProperties
  /** Перетаскивается: на месте карточки — заглушка, под указателем — копия */
  dragging: boolean
  /** Копия карточки под указателем (`DragOverlay`) */
  overlay?: boolean
  handle: ReactNode
}

export const BlockContext = createContext<SortableItem | null>(null)

/** Перестановка карточки блока — читает `HomeCard`; вне `SortableBlock` — null. */
export const useSortableBlock = () => useContext(BlockContext)
