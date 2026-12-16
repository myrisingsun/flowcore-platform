import type { ReactNode } from 'react'
import type { RiskHeatmap } from '../../../api/riskAnalytics'
import { HEAT, heatAxes, heatSize, heatTop, wrapNotes } from './heatmap'
import type { ChartTheme } from '../../orgchart/theme'
import { isZone, ZONE_ORDER, zoneLabel } from '../methodology/model'

/**
 * Тепловая карта для выгрузки PNG и PDF (ADR-03): тот же порядок, цвета зон — токены
 * --risk-* (в PDF — разрешённые значения), в ячейке — код, число рисков и зона.
 */
export function HeatmapSvg({
  data,
  theme,
  caption,
  title = true,
  notes = [],
}: {
  data: RiskHeatmap
  theme: ChartTheme
  caption: string
  /** Заголовок и подпись внутри SVG (PNG); в PDF они — в колонтитуле страницы. */
  title?: boolean
  /** Пометки среза: фильтры, «на сегодня, не из снимка» */
  notes?: string[]
}) {
  const { columns, levels } = heatAxes(data)
  const cells = new Map(data.cells.map((cell) => [cell.code, cell]))
  const lines = wrapNotes(notes)
  const { width: outerW, height: outerH } = heatSize(title, lines.length)
  const width = outerW - 2 * HEAT.pad
  const top = heatTop(title, lines.length)
  const notesY = title ? HEAT.titleH : 0
  const gridBottom = top + HEAT.headH + levels.length * (HEAT.cellH + HEAT.gap)
  const label = (
    x: number,
    y: number,
    text: string,
    anchor: 'middle' | 'start' | 'end' = 'middle',
  ) => (
    <text
      x={x}
      y={y}
      fontSize={11}
      fontFamily={theme.font}
      fill={theme.color('grey-500')}
      textAnchor={anchor}
    >
      {text}
    </text>
  )
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={outerW}
      height={outerH}
      viewBox={`0 0 ${outerW} ${outerH}`}
    >
      <rect x={0} y={0} width={outerW} height={outerH} fill={theme.color('white')} />
      <g transform={`translate(${HEAT.pad} ${HEAT.pad})`}>
        {title ? (
          <>
            <text
              x={0}
              y={18}
              fontSize={14}
              fontWeight={theme.bold}
              fontFamily={theme.font}
              fill={theme.color('ink-900')}
            >
              Тепловая карта рисков
            </text>
            <text x={0} y={36} fontSize={12} fontFamily={theme.font} fill={theme.color('grey-500')}>
              {caption}
            </text>
          </>
        ) : null}
        {lines.map((line, i) => (
          <text
            key={i}
            x={0}
            y={notesY + 12 + i * HEAT.noteH}
            fontSize={11}
            fontFamily={theme.font}
            fill={theme.color('graphite-700')}
          >
            {line}
          </text>
        ))}
        <AxisCorner top={top} theme={theme} label={label} />
        {columns.map((code, i) => (
          <g key={code}>
            {label(HEAT.axisW + i * (HEAT.cell + HEAT.gap) + HEAT.cell / 2, top + 20, code)}
          </g>
        ))}
        {levels.map((level, row) => {
          const y = top + HEAT.headH + row * (HEAT.cellH + HEAT.gap)
          return (
            <g key={level}>
              {label(HEAT.axisW / 2, y + HEAT.cellH / 2 + 4, String(level))}
              {columns.map((p, col) => {
                const code = `${p}${level}`
                const cell = cells.get(code)
                const zone = isZone(cell?.zone_code) ? cell?.zone_code : null
                const x = HEAT.axisW + col * (HEAT.cell + HEAT.gap)
                return (
                  <g key={code}>
                    <rect
                      x={x + 0.75}
                      y={y + 0.75}
                      width={HEAT.cell - 1.5}
                      height={HEAT.cellH - 1.5}
                      rx={HEAT.radius}
                      fill={theme.color(zone ? `risk-${zone}-100` : 'white')}
                      stroke={theme.color(zone ? `risk-${zone}` : 'grey-300')}
                      strokeWidth={1.5}
                    />
                    <text
                      x={x + 10}
                      y={y + 20}
                      fontSize={12}
                      fontWeight={theme.bold}
                      fontFamily={theme.font}
                      fill={theme.color('ink-900')}
                    >
                      {code}
                    </text>
                    <text
                      x={x + HEAT.cell - 10}
                      y={y + 46}
                      fontSize={24}
                      fontFamily={theme.font}
                      textAnchor="end"
                      fill={theme.color(cell && cell.count > 0 ? 'ink-900' : 'grey-400')}
                    >
                      {String(cell?.count ?? 0)}
                    </text>
                    <text
                      x={x + 10}
                      y={y + HEAT.cellH - 10}
                      fontSize={10}
                      fontFamily={theme.font}
                      fill={theme.color(zone ? `risk-${zone}` : 'grey-500')}
                    >
                      {zoneLabel(zone)}
                    </text>
                  </g>
                )
              })}
            </g>
          )
        })}
        {ZONE_ORDER.map((zone, i) => {
          const x = i * 104
          return (
            <g key={zone}>
              <rect
                x={x}
                y={gridBottom + 12}
                width={14}
                height={14}
                rx={HEAT.radius / 2}
                fill={theme.color(`risk-${zone}-100`)}
                stroke={theme.color(`risk-${zone}`)}
                strokeWidth={1.5}
              />
              {label(x + 20, gridBottom + 23, zoneLabel(zone), 'start')}
            </g>
          )
        })}
        {label(
          width,
          gridBottom + 23,
          `Всего рисков: ${data.total}${data.outside ? `, вне карты: ${data.outside}` : ''}`,
          'end',
        )}
      </g>
    </svg>
  )
}

/**
 * Угловая шапка «Последствия ↓ / Вероятность →» (как в дизайн-коде): стрелки — линиями SVG,
 * чтобы не зависеть от глифов шрифта в PDF.
 */
export function AxisCorner({
  top,
  theme,
  label,
}: {
  top: number
  theme: ChartTheme
  label: (x: number, y: number, text: string, anchor: 'middle' | 'start' | 'end') => ReactNode
}) {
  const stroke = theme.color('grey-500')
  const x = HEAT.axisW - 12
  return (
    <g>
      {label(x - 6, top + 13, 'Последствия', 'end')}
      <path
        d={`M${x} ${top + 4}V${top + 14}M${x - 3} ${top + 11}L${x} ${top + 14}L${x + 3} ${top + 11}`}
        stroke={stroke}
        strokeWidth={1}
        fill="none"
      />
      {label(x - 14, top + 28, '/ Вероятность', 'end')}
      <path
        d={`M${x - 10} ${top + 24}H${x + 2}M${x - 1} ${top + 21}L${x + 2} ${top + 24}L${x - 1} ${top + 27}`}
        stroke={stroke}
        strokeWidth={1}
        fill="none"
      />
    </g>
  )
}
