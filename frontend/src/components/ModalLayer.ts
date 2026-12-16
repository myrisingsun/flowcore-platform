import { useEffect, type RefObject } from 'react'

/**
 * Модальный слой (окно `Modal`, выдвижная панель фильтров): фокус переходит внутрь и ходит
 * по кругу (Tab / Shift+Tab), прокрутка фона заблокирована — в том числе в iOS Safari, где
 * `overflow: hidden` на body не останавливает прокрутку касанием: body фиксируется
 * (`position: fixed` со сдвигом на текущую прокрутку), при закрытии позиция восстанавливается.
 * При закрытии фокус возвращается на элемент, с которого слой открыли.
 */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Элемент HTML или SVG (узлы схемы процессной модели — `<g tabindex="0">`) с методом `focus()`. */
type Focusable = HTMLElement | SVGElement

const isFocusable = (el: Element | null): el is Focusable =>
  el instanceof HTMLElement || el instanceof SVGElement

export function focusableIn(root: HTMLElement): Focusable[] {
  return Array.from(root.querySelectorAll(FOCUSABLE))
    .filter(isFocusable)
    .filter((el) => !el.closest('[hidden], [aria-hidden="true"], [inert]'))
}

/** Tab на последнем — к первому, Shift+Tab на первом (или на самом слое) — к последнему. */
export function trapTab(root: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return
  const items = focusableIn(root)
  if (items.length === 0) {
    event.preventDefault()
    root.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  // активным может быть и элемент SVG: иначе Tab с узла схемы уводил бы фокус к первому элементу
  const inside = isFocusable(active) && root.contains(active)
  if (event.shiftKey && (!inside || active === first || active === root)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || active === last)) {
    event.preventDefault()
    first.focus()
  }
}

/**
 * Стек открытых слоёв: ловушка Tab и Esc действуют только у верхнего (панель «Столбцы» поверх
 * окна `Modal`: Esc закрывает сначала панель, затем окно).
 */
const layers: HTMLElement[] = []

/** Слой — верхний из открытых. */
export const isTopLayer = (root: HTMLElement | null): boolean =>
  root !== null && layers.at(-1) === root

/**
 * Esc для слоя: закрывает только верхний слой и только один раз на нажатие (обработанное
 * нажатие помечается preventDefault — нижний слой его пропускает при любом порядке слушателей).
 */
export function escapeLayer(root: HTMLElement | null, event: KeyboardEvent, close: () => void) {
  if (event.key !== 'Escape' || event.defaultPrevented || !isTopLayer(root)) return
  event.preventDefault()
  close()
}

let locks = 0
let saved: { y: number; style: string } | null = null

/** Блокировка прокрутки страницы (вложенные слои — счётчиком). */
export function lockScroll(): () => void {
  if (locks++ === 0) {
    const body = document.body
    const y = window.scrollY
    saved = { y, style: body.getAttribute('style') ?? '' }
    Object.assign(body.style, {
      position: 'fixed',
      top: `-${y}px`,
      left: '0',
      right: '0',
      width: '100%',
      overflow: 'hidden',
    })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--locks > 0 || !saved) return
    const { y, style } = saved
    saved = null
    if (style) document.body.setAttribute('style', style)
    else document.body.removeAttribute('style')
    if (y) window.scrollTo(0, y)
  }
}

/** Слой открыт: фокус внутрь, ловушка Tab, блокировка прокрутки; закрыт — всё назад. */
export function useModalLayer(ref: RefObject<HTMLElement | null>, open = true): void {
  useEffect(() => {
    const root = ref.current
    if (!open || !root) return
    // открыть могли и с элемента SVG (карточка на карте процессов)
    const active = document.activeElement
    const opener = isFocusable(active) ? active : null
    if (!root.contains(document.activeElement)) root.focus({ preventScroll: true })
    layers.push(root)
    const onKey = (event: KeyboardEvent) => {
      if (isTopLayer(root)) trapTab(root, event)
    }
    document.addEventListener('keydown', onKey)
    const unlock = lockScroll()
    return () => {
      document.removeEventListener('keydown', onKey)
      layers.splice(layers.lastIndexOf(root), 1)
      unlock()
      if (opener && opener.isConnected && !root.contains(opener))
        opener.focus({ preventScroll: true })
    }
  }, [ref, open])
}
