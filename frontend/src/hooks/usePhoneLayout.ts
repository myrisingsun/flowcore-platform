import { atLeast } from '../styles/breakpoints'
import { useBreakpoint } from './useBreakpoint'

/**
 * Раскладка телефона: ширина < md (768 px) — xs и sm. Общий признак для экранов,
 * которые на телефоне меняют разметку (карточки, свёрнутые фильтры, компактные схемы).
 * Без matchMedia (jsdom в тестах) — false (десктоп).
 */
export function usePhoneLayout(): boolean {
  return !atLeast(useBreakpoint(), 'md')
}
