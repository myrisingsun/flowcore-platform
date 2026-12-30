import { useEffect, useLayoutEffect, type RefObject } from 'react'

function place(el: HTMLElement) {
  // под открытым окном страница закреплена со сдвигом (`lockScroll`), её прокрутка — 0
  const scrolled = window.scrollY || -parseFloat(document.body.style.top || '0')
  const top = Math.round(el.getBoundingClientRect().top + scrolled)
  el.style.setProperty('--board-top', `${top}px`)
  for (const part of ['head', 'foot']) {
    const height = el.querySelector<HTMLElement>(`[data-grid-${part}]`)?.offsetHeight
    if (height) el.style.setProperty(`--${part}-height`, `${height}px`)
  }
}

/**
 * Высота сетки — от её верхнего края до нижнего края окна (`--board-top`). Над сеткой появляются строка
 * состояния, подсказка и раскрытая «Без этапа», поэтому край измеряется, а не задан числом. Высоты
 * закреплённых шапки и итогов (`--head-height`, `--foot-height`) — для полей прокрутки.
 */
export function useBoardPlace(frame: RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    if (frame.current) place(frame.current)
  })
  useEffect(() => {
    const update = () => {
      if (frame.current) place(frame.current)
    }
    window.addEventListener('resize', update)
    // следующим кадром: новая высота меняет размер того, за чем наблюдаем
    let frameId = 0
    const observer =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            cancelAnimationFrame(frameId)
            frameId = requestAnimationFrame(update)
          })
        : null
    if (frame.current?.parentElement) observer?.observe(frame.current.parentElement)
    return () => {
      window.removeEventListener('resize', update)
      cancelAnimationFrame(frameId)
      observer?.disconnect()
    }
  }, [frame])
}
