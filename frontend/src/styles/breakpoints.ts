/**
 * Брейкпоинты дизайн-кода (min-width, px). Те же значения — в комментарии `tokens.css`
 * и числами в `@media` CSS-модулей (переменные CSS в `@media` не работают).
 *
 * - xs < 480 — узкий телефон;
 * - sm 480–767 — телефон;
 * - md 768–1023 — планшет (меню иконками);
 * - lg 1024–1279 — ноутбук (полное меню);
 * - xl ≥ 1280 — десктоп.
 */
export const BREAKPOINTS = { sm: 480, md: 768, lg: 1024, xl: 1280 } as const

export type Breakpoint = 'xs' | keyof typeof BREAKPOINTS

/** Порядок брейкпоинтов от узкого к широкому — для сравнений `atLeast`. */
export const BREAKPOINT_ORDER: readonly Breakpoint[] = ['xs', 'sm', 'md', 'lg', 'xl']

export const minWidth = (bp: keyof typeof BREAKPOINTS) => `(min-width: ${BREAKPOINTS[bp]}px)`

export const atLeast = (current: Breakpoint, bp: Breakpoint): boolean =>
  BREAKPOINT_ORDER.indexOf(current) >= BREAKPOINT_ORDER.indexOf(bp)
