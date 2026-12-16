import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  downloadHeatmapXlsx,
  fetchHeatmap,
  RAK,
  type RiskHeatmap,
} from '../../../api/riskAnalytics'
import { Button, Card, Chip, useToast } from '../../../components'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import { screenTheme } from '../../orgchart/theme'
import { useServiceNames } from '../../settings/useServiceNames'
import { resolveLogoSrc } from '../../branding/useBranding'
import { useContour } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { isZone, ZONE_ORDER, zoneLabel, zoneTone } from '../methodology/model'
import mapStyles from '../methodology/Methodology.module.css'
import { ErrorLine, Loading } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { HEAT, HEAT_SCREEN, heatAxes, heatScreenLayout } from './heatmap'
import { AxisCorner } from './HeatmapSvg'
import { currentFieldsNote, sliceCaption, type DrillTarget } from './model'
import { sliceFilterText, useFilterLookup } from './sliceNotes'
import type { TextFilters } from '../matrix/model'
import { CurrentFields } from './CurrentFields'
import styles from './Analytics.module.css'

/**
 * Тепловая карта 5×5 (FR-S-01): ориентация — как карта зон методологии (уровни 1→5 сверху
 * вниз, вероятность A→E слева направо), заливка — зона ячейки, в ячейке — число рисков.
 * Клик — переход (реестр или список ячейки). Выгрузки: Excel (сервер), PNG и PDF (браузер).
 */
export function HeatmapTab({
  slice,
  params,
  text,
  onDrill,
}: {
  slice: string
  params: URLSearchParams
  text: TextFilters
  onDrill: (target: DrillTarget) => void
}) {
  const lookup = useFilterLookup()
  const heatmap = useQuery({
    queryKey: RAK.heatmap(slice),
    queryFn: () => fetchHeatmap(slice),
    placeholderData: keepPreviousData,
  })
  const data = heatmap.data
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Тепловая карта">
        <div className={matrixStyles.sectionHead}>
          <div>
            <h3 className={matrixStyles.sectionTitle}>Тепловая карта</h3>
            {data ? <p className={matrixStyles.meta}>{sliceCaption(data)}</p> : null}
            {data ? <CurrentFields fields={data.current_fields} /> : null}
          </div>
          <HeatmapExports
            slice={slice}
            data={data}
            notes={() =>
              [
                sliceFilterText(params, text, lookup),
                data ? currentFieldsNote(data.current_fields) : null,
              ].filter((note): note is string => Boolean(note))
            }
          />
        </div>
        <ErrorLine error={heatmap.error} />
        {heatmap.isLoading ? <Loading text="Строим карту…" /> : null}
        {data ? <HeatGrid data={data} onDrill={onDrill} /> : null}
      </section>
    </Card>
  )
}

function HeatGrid({
  data,
  onDrill,
}: {
  data: RiskHeatmap
  onDrill: (target: DrillTarget) => void
}) {
  const { columns, levels } = heatAxes(data)
  const cells = new Map(data.cells.map((cell) => [cell.code, cell]))
  // телефон — компактная сетка (код и число), иначе — как выгрузка
  const compact = usePhoneLayout()
  const g = compact ? HEAT_SCREEN.compact : HEAT_SCREEN.wide
  const grid = heatScreenLayout(g, columns.length, levels.length)
  const theme = screenTheme
  // ячейка под курсором или в фокусе: кнопка лежит поверх SVG — подсвечивается рамка ячейки
  const [hot, setHot] = useState<string | null>(null)
  const pct = (v: number, of: number) => `${(v / of) * 100}%`
  const axisText = (x: number, y: number, text: string) => (
    <text
      x={x}
      y={y}
      textAnchor="middle"
      fontSize={g.code}
      fontFamily={theme.font}
      fill={theme.color('grey-500')}
    >
      {text}
    </text>
  )
  return (
    <>
      <div className={mapStyles.legend} role="group" aria-label="Зоны">
        {ZONE_ORDER.map((zone) => (
          <Chip key={zone} tone={zoneTone(zone)}>
            {zoneLabel(zone)}
          </Chip>
        ))}
      </div>
      {compact ? <p className={matrixStyles.meta}>Последствия ↓ / Вероятность →</p> : null}
      <div
        className={styles.heatStage}
        style={{ ['--heat-max' as string]: compact ? '100%' : `${grid.width}px` }}
        role="group"
        aria-label="Тепловая карта 5×5"
        data-compact={compact || undefined}
      >
        <svg
          className={styles.heatSvg}
          viewBox={grid.viewBox}
          aria-hidden="true"
          data-testid="heatmap-svg"
        >
          {compact ? null : (
            <AxisCorner
              top={0}
              theme={theme}
              label={(x, y, text, anchor) => (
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
              )}
            />
          )}
          {columns.map((code, col) => {
            const box = grid.cellAt(col, 0)
            return <g key={code}>{axisText(box.x + box.width / 2, g.headH - 10, code)}</g>
          })}
          {levels.map((level, row) => {
            const rowBox = grid.cellAt(0, row)
            return (
              <g key={level}>
                {axisText(
                  g.axisW / 2 - (compact ? 2 : 0),
                  rowBox.y + rowBox.height / 2 + 5,
                  String(level),
                )}
                {columns.map((p, col) => {
                  const code = `${p}${level}`
                  const cell = cells.get(code)
                  const zone = isZone(cell?.zone_code) ? cell?.zone_code : null
                  const count = cell?.count ?? 0
                  const { x, y, width, height } = grid.cellAt(col, row)
                  return (
                    <g key={code} data-cell={code}>
                      <rect
                        x={x + 0.75}
                        y={y + 0.75}
                        width={width - 1.5}
                        height={height - 1.5}
                        rx={HEAT.radius}
                        fill={theme.color(zone ? `risk-${zone}-100` : 'white')}
                        stroke={theme.color(
                          hot === code ? 'graphite-700' : zone ? `risk-${zone}` : 'grey-300',
                        )}
                        strokeWidth={hot === code ? 2.5 : 1.5}
                        data-hot={hot === code || undefined}
                      />
                      <text
                        x={x + (compact ? 6 : 10)}
                        y={y + (compact ? 17 : 20)}
                        fontSize={g.code}
                        fontWeight={theme.bold}
                        fontFamily={theme.font}
                        fill={theme.color('ink-900')}
                      >
                        {code}
                      </text>
                      <text
                        x={x + width - (compact ? 6 : 10)}
                        y={y + (compact ? height - 8 : 46)}
                        fontSize={g.count}
                        fontWeight={theme.bold}
                        fontFamily={theme.font}
                        textAnchor="end"
                        fill={theme.color(count > 0 ? 'ink-900' : 'grey-400')}
                      >
                        {String(count)}
                      </text>
                      {compact ? null : (
                        <text
                          x={x + 10}
                          y={y + height - 10}
                          fontSize={11}
                          fontFamily={theme.font}
                          fill={theme.color(zone ? `risk-${zone}` : 'grey-500')}
                        >
                          {zoneLabel(zone)}
                        </text>
                      )}
                    </g>
                  )
                })}
              </g>
            )
          })}
        </svg>
        {/* кнопки ячеек поверх SVG: доступные цели нажатия в тех же пропорциях */}
        {levels.map((level, row) =>
          columns.map((p, col) => {
            const code = `${p}${level}`
            const cell = cells.get(code)
            const count = cell?.count ?? 0
            const zone = isZone(cell?.zone_code) ? cell?.zone_code : undefined
            const box = grid.cellAt(col, row)
            return (
              <button
                key={code}
                type="button"
                className={styles.heatCell}
                data-zone={zone}
                style={{
                  left: pct(box.x, grid.width),
                  top: pct(box.y, grid.height),
                  width: pct(box.width, grid.width),
                  height: pct(box.height, grid.height),
                }}
                disabled={!cell || count === 0}
                onMouseEnter={() => setHot(code)}
                onMouseLeave={() => setHot((h) => (h === code ? null : h))}
                onFocus={() => setHot(code)}
                onBlur={() => setHot((h) => (h === code ? null : h))}
                aria-label={`${code}: рисков ${count}, зона: ${zoneLabel(zone)}`}
                title={cell?.risk_codes.join(', ') || undefined}
                onClick={() =>
                  cell &&
                  onDrill({ cell: cell.cell, registry: cell.registry, title: `Риски ${code}` })
                }
              />
            )
          }),
        )}
      </div>
      <p className={matrixStyles.meta} role="status">
        {`Всего рисков: ${data.total}. Вне карты (без оценки): ${data.outside}.`}
      </p>
    </>
  )
}

function HeatmapExports({
  slice,
  data,
  notes,
}: {
  slice: string
  data: RiskHeatmap | undefined
  notes: () => string[]
}) {
  const download = useDownload()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const contourCode = useContour().code
  const [exporting, setExporting] = useState<'pdf' | 'png' | null>(null)
  const exportImage = async (kind: 'pdf' | 'png') => {
    if (!data) return
    setExporting(kind)
    try {
      // Генератор PDF/PNG — отдельный чанк: не попадает в основной бандл.
      const { exportHeatmapPdf, exportHeatmapPng } = await import('./heatmapExport')
      const info = { caption: sliceCaption(data), notes: notes() }
      await (kind === 'pdf'
        ? exportHeatmapPdf(data, info, await resolveLogoSrc(queryClient, contourCode), serviceName)
        : exportHeatmapPng(data, info))
    } catch {
      toast.show(`Не удалось сформировать ${kind.toUpperCase()}. Попробуйте ещё раз.`)
    } finally {
      setExporting(null)
    }
  }
  return (
    <div className={matrixStyles.toolbar}>
      <Button
        variant="secondary"
        disabled={download.pending}
        onClick={() => void download.run(() => downloadHeatmapXlsx(slice))}
      >
        Выгрузить в Excel
      </Button>
      <Button
        variant="secondary"
        disabled={!data || exporting !== null}
        onClick={() => void exportImage('png')}
      >
        {exporting === 'png' ? 'Формируем PNG…' : 'Выгрузить PNG'}
      </Button>
      <Button
        variant="secondary"
        disabled={!data || exporting !== null}
        onClick={() => void exportImage('pdf')}
      >
        {exporting === 'pdf' ? 'Формируем PDF…' : 'Выгрузить PDF'}
      </Button>
    </div>
  )
}
