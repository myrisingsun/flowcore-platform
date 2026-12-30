import { createContext, useContext } from 'react'

export interface PanelState {
  hidden: boolean
  /** на странице есть панель, которую можно скрыть */
  present: boolean
  setHidden: (hidden: boolean) => void
  /** панель появилась; возвращает отмену */
  register: () => () => void
}

/** Без каркаса сервиса (`AppLayout`) панели всегда показаны. */
export const PanelContext = createContext<PanelState>({
  hidden: false,
  present: false,
  setHidden: () => undefined,
  register: () => () => undefined,
})

export const usePanelState = () => useContext(PanelContext)

/** Фокус — на видимую кнопку «Скрыть панель» / «Показать панель» внутри `root`. */
export function focusPanelToggle(root: ParentNode | null) {
  Array.from(root?.querySelectorAll<HTMLElement>('[data-panel-toggle]') ?? [])
    .find((el) => !el.closest('[hidden]'))
    ?.focus()
}
