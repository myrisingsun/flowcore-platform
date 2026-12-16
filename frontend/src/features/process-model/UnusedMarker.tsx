import { screenTheme, type ChartTheme } from '../orgchart/theme'
import { MARKER } from './points'
import { unusedLabel, unusedPaths } from './unused'

/**
 * Маркер «⚠ N» неиспользуемых выходов (спринт 43, ADR-33) в квадрате `MARKER` с углом (`x`, `y`):
 * схема, легенда, список «Не связаны» и PDF. Цвет — `error-600` (тонкая рамка), как метки «нет в
 * перечне» и «Не используется»; в PDF — значения темы, без `var()`.
 */
export function UnusedShape({
  x,
  y,
  theme,
  dim = false,
}: {
  x: number
  y: number
  theme: ChartTheme
  /** узел приглушён подсветкой или сценарием */
  dim?: boolean
}) {
  const c = theme.color
  const { frame, stem, dot } = unusedPaths(x, y)
  const line = c(dim ? 'grey-400' : 'error-600')
  return (
    <g data-marker="unused">
      <path d={frame} fill={c('white')} stroke={line} strokeWidth={1} strokeLinejoin="round" />
      <path d={stem} fill="none" stroke={line} strokeWidth={1.3} />
      <path d={dot} fill={line} />
    </g>
  )
}

/** Маркер в тексте (список «Не связаны»): подпись «Неиспользуемых выходов: N» — для чтения с экрана. */
export function UnusedMarkerIcon({ count }: { count: number }) {
  return (
    <svg
      width={MARKER}
      height={MARKER}
      viewBox={`0 0 ${MARKER} ${MARKER}`}
      role="img"
      aria-label={unusedLabel(count)}
      style={{ flex: 'none', verticalAlign: 'middle' }}
    >
      <UnusedShape x={0} y={0} theme={screenTheme} />
    </svg>
  )
}
