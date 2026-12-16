import { FS } from '../orgchart/text'
import { screenTheme, type ChartTheme } from '../orgchart/theme'
import { BAND_COLORS, type BandTone } from '../processes/layout'
import {
  legendBands,
  legendSamples,
  TYPE_SAMPLE,
  type LegendSampleKind,
  type LegendScenario,
} from './captions'
import { EDGE } from './edges'
import type { ModelGraph } from './graph'
import { stripePath, type ModelLayout } from './layout'
import { MarkerShape } from './PointMarker'
import { INACTIVE_DASH } from './scenario'
import { UnusedShape } from './UnusedMarker'
import styles from './ProcessModel.module.css'

/** Радиус и ширина полосы образца цвета типа. */
const TYPE_R = 4
const TYPE_STRIPE = 4

/**
 * Образец цвета типа (размер — `TYPE_SAMPLE`): узел в миниатюре — белая заливка, рамка и полоса
 * слева цвета типа, как у узла схемы. Экран и PDF.
 */
export function TypeSample({ tone, theme }: { tone: BandTone; theme: ChartTheme }) {
  const color = theme.color(BAND_COLORS[tone].head)
  const { w, h } = TYPE_SAMPLE
  return (
    <g data-type-sample={tone}>
      <rect
        x={0.75}
        y={0.75}
        width={w - 1.5}
        height={h - 1.5}
        rx={TYPE_R}
        fill={theme.color('white')}
        stroke={color}
        strokeWidth={1.5}
      />
      <path d={stripePath(1.5, 1.5, h - 3, TYPE_R - 0.75, TYPE_STRIPE - 0.75)} fill={color} />
    </g>
  )
}

/** Рисунок образца легенды в системе координат образца (размер — `LEGEND_SAMPLES`); экран и PDF. */
export function LegendSample({ kind, theme }: { kind: LegendSampleKind; theme: ChartTheme }) {
  const c = theme.color
  const line = { stroke: c('graphite-700'), strokeWidth: 1.5, fill: 'none' }
  switch (kind) {
    case 'arrow':
      return (
        <>
          <path d="M1 6 H26" {...line} />
          <path d="M34 6 L26 2 L26 10 Z" fill={c('graphite-700')} />
        </>
      )
    case 'count':
      return (
        <>
          <path d="M1 7 H26" {...line} />
          <rect
            x="6"
            y="1"
            width="16"
            height={EDGE.badgeH}
            rx={EDGE.badgeH / 2}
            fill={c('white')}
            stroke={c('graphite-700')}
          />
          <text
            x="14"
            y="10.5"
            fontSize={FS.label}
            textAnchor="middle"
            fontFamily={theme.font}
            fill={c('ink-900')}
          >
            3
          </text>
          <path d="M34 7 L26 3 L26 11 Z" fill={c('graphite-700')} />
        </>
      )
    case 'junction':
      return (
        <>
          <path d="M1 9 H25 M13 9 V17" {...line} />
          <circle cx="13" cy="9" r={EDGE.dotR} fill={c('graphite-700')} />
        </>
      )
    case 'milestone':
    case 'control':
    case 'decision':
      return <MarkerShape kind={kind} x={0} y={0} theme={theme} />
    case 'unused':
      return <UnusedShape x={0} y={0} theme={theme} />
    case 'inactive':
      return (
        <>
          <rect
            x="1"
            y="1"
            width="16"
            height="12"
            rx="3"
            fill={c('grey-200')}
            stroke={c('grey-400')}
            strokeWidth={1.5}
            strokeDasharray={INACTIVE_DASH.edge}
          />
          <path
            d="M20 7 H38"
            fill="none"
            stroke={c('grey-400')}
            strokeWidth={1}
            strokeDasharray={INACTIVE_DASH.edge}
          />
          <path d="M46 7 L38 3 L38 11 Z" fill={c('grey-400')} />
        </>
      )
    case 'scenario-note':
      return null
  }
}

/**
 * Легенда: цвета типов (только типы с узлами на схеме) — узлом в миниатюре, стрелка, счётчик
 * связей, точка ветвления; маркеры контрольных точек и «⚠ N» — когда они есть на схеме; неактивное по
 * сценарию и пояснение «Условие не выбрано…» (спринт 39).
 */
export function ModelLegend({
  graph,
  layout,
  scenario,
}: {
  graph: ModelGraph
  layout: ModelLayout
  scenario?: LegendScenario
}) {
  return (
    <ul className={styles.legend} aria-label="Легенда схемы">
      {legendBands(graph).map(({ tone, label }, i) => (
        <li key={`${i}-${tone}`} className={styles.legendItem}>
          <svg width={TYPE_SAMPLE.w} height={TYPE_SAMPLE.h} aria-hidden="true">
            <TypeSample tone={tone} theme={screenTheme} />
          </svg>
          {label}
        </li>
      ))}
      {legendSamples(layout, scenario).map(({ kind, w, h, label }) => (
        <li key={kind} className={styles.legendItem}>
          {w > 0 ? (
            <svg width={w} height={h} aria-hidden="true">
              <LegendSample kind={kind} theme={screenTheme} />
            </svg>
          ) : null}
          {label}
        </li>
      ))}
    </ul>
  )
}
