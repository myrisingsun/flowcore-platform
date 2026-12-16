import { FS } from '../../orgchart/text'
import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import { TABLE, type TableColumn, type TablePage, type TablePlan } from './tables'

/** Базовая линия строки текста от верха ячейки. */
const baseline = (i: number) => TABLE.padY + TABLE.lh * i + 12

/**
 * Лист таблицы приложения (спринт 40, ADR-30): название (на следующих листах — «(продолжение)»),
 * шапка — на каждом листе, строки с переносом в ячейке. Только `rect`, `line` и `text` в цветах
 * темы: без `var()`, кнопок и `foreignObject`.
 */
export function TableSvg({
  title,
  continued,
  columns,
  plan,
  page,
  muted,
  empty,
  width,
  theme,
}: {
  title: string
  /** лист продолжения таблицы */
  continued: boolean
  columns: readonly TableColumn[]
  plan: TablePlan
  page: TablePage
  /** номера приглушённых строк (неактивны при выбранных условиях) */
  muted: ReadonlySet<number>
  /** текст таблицы без строк */
  empty: string
  width: number
  theme: ChartTheme
}) {
  const c = theme.color
  const top = TABLE.titleH
  const xs = columns.reduce<number[]>((acc, col) => [...acc, acc[acc.length - 1] + col.width], [0])
  const last = page.rows[page.rows.length - 1]
  const bottom = top + (last ? last.y + last.h : plan.headerH)
  return (
    <g data-table={title}>
      <Text x={0} y={20} size={FS.body} fill={c('ink-900')} theme={theme} bold>
        {continued ? `${title} (продолжение)` : title}
      </Text>
      <rect x={0} y={top} width={width} height={plan.headerH} fill={c('grey-200')} />
      {plan.header.map((lines, ci) =>
        lines.map((line, li) => (
          <Text
            key={`h${ci}-${li}`}
            x={xs[ci] + TABLE.padX}
            y={top + baseline(li)}
            size={TABLE.size}
            fill={c('ink-900')}
            theme={theme}
            bold
          >
            {line}
          </Text>
        )),
      )}
      {page.rows.map((row) => (
        <g
          key={`${row.index}-${row.part?.n ?? 0}`}
          data-row={row.index}
          data-part={row.part ? `${row.part.n}/${row.part.of}` : undefined}
          data-muted={muted.has(row.index) ? '' : undefined}
        >
          {row.cells.map((lines, ci) =>
            lines.map((line, li) => (
              <Text
                key={`${ci}-${li}`}
                x={xs[ci] + TABLE.padX}
                y={top + row.y + baseline(li)}
                size={TABLE.size}
                fill={c(muted.has(row.index) ? 'grey-500' : 'graphite-700')}
                theme={theme}
              >
                {line}
              </Text>
            )),
          )}
          <line
            x1={0}
            x2={width}
            y1={top + row.y + row.h}
            y2={top + row.y + row.h}
            stroke={c('grey-300')}
            strokeWidth={0.75}
          />
        </g>
      ))}
      {page.rows.length === 0 ? (
        <Text
          x={TABLE.padX}
          y={top + plan.headerH + baseline(0)}
          size={TABLE.size}
          fill={c('grey-500')}
          theme={theme}
        >
          {empty}
        </Text>
      ) : null}
      {/* рамка и столбцы */}
      <rect
        x={0}
        y={top}
        width={width}
        height={(page.rows.length === 0 ? bottom + TABLE.lh + TABLE.padY * 2 : bottom) - top}
        fill="none"
        stroke={c('grey-400')}
        strokeWidth={0.75}
      />
      {xs.slice(1, -1).map((x) => (
        <line
          key={x}
          x1={x}
          x2={x}
          y1={top}
          y2={bottom}
          stroke={c('grey-300')}
          strokeWidth={0.75}
        />
      ))}
    </g>
  )
}
