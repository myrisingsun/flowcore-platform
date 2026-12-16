import { FS } from '../../orgchart/text'
import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import { LegendSample, TypeSample } from '../ModelLegend'
import type { LegendLayout } from './sheet'

/** Легенда листа PDF: те же образцы, что в легенде на экране, в раскладке `legendLayout`. */
export function LegendSvg({ legend, theme }: { legend: LegendLayout; theme: ChartTheme }) {
  const c = theme.color
  return (
    <>
      {legend.items.map((item) => (
        <g key={item.label} data-legend="" transform={`translate(${item.x} ${item.y})`}>
          <g transform={`translate(0 ${(legend.rowH - item.h) / 2})`}>
            {item.band ? (
              <TypeSample tone={item.band} theme={theme} />
            ) : item.sample ? (
              <LegendSample kind={item.sample} theme={theme} />
            ) : null}
          </g>
          <Text
            x={item.w > 0 ? item.w + legend.gap : 0}
            y={legend.rowH / 2 + 4}
            size={FS.caption}
            fill={c('graphite-700')}
            theme={theme}
          >
            {item.label}
          </Text>
        </g>
      ))}
    </>
  )
}
