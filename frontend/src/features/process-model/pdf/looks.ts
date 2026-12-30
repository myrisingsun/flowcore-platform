import type { ChartTheme } from '../../orgchart/theme'
import type { ModelRole } from '../structure'

export const diamond = (x: number, y: number, size: number) =>
  `M${x} ${y - size / 2}L${x + size / 2} ${y}L${x} ${y + size / 2}L${x - size / 2} ${y}Z`

/** Вид карточки и буквы по роли — как на экране: тёмная, белая с рамкой, пунктир, серая. */
export function roleLook(role: ModelRole | null | undefined, theme: ChartTheme) {
  const c = theme.color
  switch (role) {
    case 'owner':
      return { fill: c('graphite-700'), stroke: c('graphite-700'), ink: c('white') }
    case 'executor':
      return { fill: c('white'), stroke: c('grey-500'), ink: c('ink-900') }
    case 'participant':
      return { fill: c('white'), stroke: c('graphite-700'), ink: c('ink-900'), dash: '3 2' }
    case 'informed':
      return { fill: c('grey-300'), stroke: c('grey-500'), ink: c('ink-900') }
    default:
      return { fill: c('white'), stroke: c('grey-400'), ink: c('ink-900') }
  }
}
