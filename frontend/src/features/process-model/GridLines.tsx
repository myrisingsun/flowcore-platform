import { memo } from 'react'
import { cx } from '../../components/cx'
import type { GridLink } from './gridLinks'
import { arrowOf, pathOf, type Route } from './gridRoutes'
import { INACTIVE_DASH } from './scenario'
import styles from './StageGrid.module.css'

/**
 * Линии связей сетки (спринт 59, ADR-47) — под карточками. Для экранного диктора скрыты: те же
 * связи названы в паспорте процесса.
 */

export type LineState = 'faint' | 'normal' | 'bright'

export interface GridLine {
  link: GridLink
  route: Route
}

/** Больше линий — в спокойном состоянии все они бледнее: иначе рисунок сливается в штриховку. */
export const MANY_LINES = 100

const ORDER: LineState[] = ['faint', 'normal', 'bright']

/** Порядок в группе: недействующие — ниже всех, тёмные — поверх серых. */
const KINDS = ['off', 'own', 'transfer'] as const
const kindOf = (link: GridLink, off: boolean): (typeof KINDS)[number] =>
  off ? 'off' : link.transfer ? 'transfer' : 'own'

export const GridLines = memo(function GridLines({
  lines,
  inactive,
  calm,
  stateOf,
}: {
  lines: readonly GridLine[]
  /** не действуют в выбранном сценарии */
  inactive: ReadonlySet<string> | null
  /** ничего не выбрано, не найдено и не подсвечено */
  calm: boolean
  stateOf: (link: GridLink) => LineState
}) {
  const pale = calm && lines.length > MANY_LINES
  const off = (link: GridLink) => inactive?.has(link.edge) ?? false
  return (
    <svg className={cx(styles.links, pale && styles.many)} aria-hidden="true" data-links="">
      {ORDER.map((state) => (
        <g key={state} className={styles[state]}>
          {KINDS.map((kind) => (
            <g key={kind} data-kind={kind}>
              {lines
                .filter(({ link }) => stateOf(link) === state && kindOf(link, off(link)) === kind)
                .map(({ link, route }) => (
                  <g
                    key={link.id}
                    className={cx(
                      link.transfer ? styles.transfer : styles.own,
                      off(link) && styles.offLine,
                    )}
                    data-link={link.edge}
                    data-state={state}
                    data-transfer={link.transfer}
                    data-off={off(link) || undefined}
                  >
                    <path
                      className={styles.wire}
                      d={pathOf(route.points)}
                      strokeDasharray={off(link) ? INACTIVE_DASH.edge : undefined}
                    />
                    <path className={styles.arrow} d={arrowOf(route.points)} />
                  </g>
                ))}
            </g>
          ))}
          {/* метки — поверх всех линий своей группы; у бледных линий их нет */}
          {lines
            .filter(
              ({ link, route }) =>
                state !== 'faint' &&
                !pale &&
                route.tag &&
                link.condition &&
                stateOf(link) === state,
            )
            .map(({ link, route }) => (
              <g key={link.id} className={styles.linkTag} data-link-tag={link.edge}>
                <title>{link.condition!.full}</title>
                <rect
                  x={route.tag!.x}
                  y={route.tag!.y}
                  width={route.tag!.w}
                  height={route.tag!.h}
                  rx={4}
                />
                <text
                  x={route.tag!.x + route.tag!.w / 2}
                  y={route.tag!.y + route.tag!.h / 2}
                  dy="0.35em"
                  textAnchor="middle"
                >
                  {link.condition!.short}
                </text>
              </g>
            ))}
        </g>
      ))}
    </svg>
  )
})
