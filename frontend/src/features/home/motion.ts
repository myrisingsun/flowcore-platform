import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useMediaQuery } from '../../hooks/useBreakpoint'

/** = --motion-base (tokens.css): перестановка блоков и секций (dnd-kit принимает мс числом). */
export const MOTION_BASE_MS = 200

/** Длительность роста числа (count-up), мс — не больше 600 по дизайн-коду. */
const COUNT_UP_MS = 560

/**
 * Анимации главной включены: есть matchMedia (браузер) и пользователь не просил меньше движения.
 * Без matchMedia (jsdom) и при `prefers-reduced-motion: reduce` — сразу итоговое состояние.
 */
export function useHomeMotion(): boolean {
  const reduce = useMediaQuery('(prefers-reduced-motion: reduce)')
  const supported = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  return supported && !reduce && typeof window.requestAnimationFrame === 'function'
}

export const MotionContext = createContext(false)

const easeOut = (t: number) => 1 - (1 - t) ** 3

/**
 * Плавный рост числа от 0 до target при первом показе (requestAnimationFrame). Повторные
 * значения (обновление данных) показываются сразу.
 */
export function useCountUp(target: number, enabled = true): number {
  const animate = useContext(MotionContext) && enabled
  const finished = useRef(!animate)
  const [value, setValue] = useState(animate ? 0 : target)

  useEffect(() => {
    if (finished.current) {
      setValue(target)
      return
    }
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / COUNT_UP_MS)
      setValue(target * easeOut(t))
      if (t < 1) frame = window.requestAnimationFrame(tick)
      else finished.current = true
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [target])

  return value
}
