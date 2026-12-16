import type { ControlPointKind } from '../../api/processModel'
import { screenTheme, type ChartTheme } from '../orgchart/theme'
import { KIND_LABELS, MARKER, markerPaths } from './points'

/**
 * Маркер вида контрольной точки (спринт 38, ADR-28) в квадрате `MARKER` с углом (`x`, `y`):
 * схема, легенда и PDF. Цвета — из темы (в PDF — значения, без `var()`).
 */
export function MarkerShape({
  kind,
  x,
  y,
  theme,
  dim = false,
}: {
  kind: ControlPointKind
  x: number
  y: number
  theme: ChartTheme
  /** узел приглушён подсветкой */
  dim?: boolean
}) {
  const c = theme.color
  const { shape, stem } = markerPaths(kind, x, y)
  const line = c(dim ? 'grey-400' : 'ink-900')
  return (
    <g data-marker={kind}>
      {stem ? <path d={stem} fill="none" stroke={line} strokeWidth={1.5} /> : null}
      <path d={shape} fill={c(dim ? 'grey-200' : 'sand-400')} stroke={line} strokeWidth={1} />
    </g>
  )
}

/** Маркер в тексте (панели, карточка процесса, окно должности): подпись вида — для чтения с экрана. */
export function PointMarkerIcon({ kind }: { kind: ControlPointKind }) {
  return (
    <svg
      width={MARKER}
      height={MARKER}
      viewBox={`0 0 ${MARKER} ${MARKER}`}
      role="img"
      aria-label={KIND_LABELS[kind]}
      style={{ flex: 'none', verticalAlign: 'middle' }}
    >
      <MarkerShape kind={kind} x={0} y={0} theme={screenTheme} />
    </svg>
  )
}
