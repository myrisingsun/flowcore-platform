import { useSyncExternalStore } from 'react'
import { BREAKPOINTS, minWidth, type Breakpoint } from '../styles/breakpoints'

const QUERIES = (Object.keys(BREAKPOINTS) as Array<keyof typeof BREAKPOINTS>).map((bp) => ({
  bp,
  query: minWidth(bp),
}))

const hasMatchMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'

function subscribeAll(queries: string[], onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {}
  const lists = queries.map((query) => window.matchMedia(query))
  lists.forEach((list) => list.addEventListener('change', onChange))
  return () => lists.forEach((list) => list.removeEventListener('change', onChange))
}

const subscribeBreakpoint = (onChange: () => void) =>
  subscribeAll(
    QUERIES.map((item) => item.query),
    onChange,
  )

/** Без matchMedia (SSR, jsdom в тестах) — десктоп. */
function breakpointSnapshot(): Breakpoint {
  if (!hasMatchMedia()) return 'xl'
  let current: Breakpoint = 'xs'
  for (const { bp, query } of QUERIES) if (window.matchMedia(query).matches) current = bp
  return current
}

/**
 * Текущий брейкпоинт (`xs` | `sm` | `md` | `lg` | `xl`). Снимок — строка, поэтому компонент
 * перерисовывается только при пересечении границы, а не на каждое изменение ширины.
 */
export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribeBreakpoint, breakpointSnapshot, () => 'xl')
}

/** Подписки по запросу — стабильные между рендерами (useSyncExternalStore не переподписывается). */
const querySubscribers = new Map<string, (onChange: () => void) => () => void>()

function subscribeQuery(query: string) {
  let subscribe = querySubscribers.get(query)
  if (!subscribe) {
    subscribe = (onChange) => subscribeAll([query], onChange)
    querySubscribers.set(query, subscribe)
  }
  return subscribe
}

/** Совпадение произвольного media-запроса (например, `(prefers-reduced-motion: reduce)`). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    subscribeQuery(query),
    () => hasMatchMedia() && window.matchMedia(query).matches,
    () => false,
  )
}
