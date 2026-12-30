import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  downloadPivotXlsx,
  fetchPivot,
  RAK,
  type RiskPivot,
  type RiskPivotGrand,
} from '../../../api/riskAnalytics'
import { Button, Card, ControlPanel, Select } from '../../../components'
import tableStyles from '../../../components/Table.module.css'
import { cx } from '../../../components/cx'
import { useDownload } from '../../useDownload'
import { ErrorLine, Loading } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import {
  dimsFor,
  parseMode,
  dimLabel,
  numberRu,
  pivotParams,
  pivotSearch,
  sliceCaption,
  VALUES,
  withValues,
  type DrillTarget,
  type PivotValue,
} from './model'
import { CurrentFields } from './CurrentFields'
import styles from './Analytics.module.css'

/**
 * Сводная «строки × колонки» (FR-S-02): любые два измерения, значение ячейки на выбор
 * (число рисков показывается всегда), итоги строк, колонок и общий; клик — переход.
 */
export function PivotTab({
  slice,
  params,
  onParams,
  onDrill,
}: {
  slice: string
  params: URLSearchParams
  onParams: (next: URLSearchParams) => void
  onDrill: (target: DrillTarget) => void
}) {
  const download = useDownload()
  const { rows, cols, value } = pivotParams(params)
  const search = pivotSearch(slice, params)
  const pivot = useQuery({
    queryKey: RAK.pivot(search),
    queryFn: () => fetchPivot(search),
    placeholderData: keepPreviousData,
  })
  // «Снимок» — только в режиме «снимок»; колонки — без измерения строк.
  const dims = dimsFor(parseMode(params.get('mode'))).map((dim) => ({
    value: dim.id,
    label: dim.label,
  }))
  const setRows = (next: string) => {
    let out = withValues(params, 'rows', [next])
    // Строки = колонки → меняем местами.
    if (next === cols) out = withValues(out, 'cols', [rows])
    onParams(out)
  }
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Сводная">
        <div className={matrixStyles.sectionHead}>
          <div>
            <h3 className={matrixStyles.sectionTitle}>Сводная</h3>
            {pivot.data ? <p className={matrixStyles.meta}>{sliceCaption(pivot.data)}</p> : null}
            {pivot.data ? <CurrentFields fields={pivot.data.current_fields} /> : null}
          </div>
          <Button
            variant="secondary"
            disabled={download.pending}
            onClick={() => void download.run(() => downloadPivotXlsx(search))}
          >
            Выгрузить в Excel
          </Button>
        </div>
        <ControlPanel active={0}>
          <div className={styles.controls}>
            <Select
              label="Строки"
              options={dims}
              value={rows}
              onChange={(event) => setRows(event.target.value)}
            />
            <Select
              label="Колонки"
              options={[
                { value: '', label: 'Без колонок' },
                ...dims.filter((dim) => dim.value !== rows),
              ]}
              value={cols ?? ''}
              onChange={(event) => {
                const next = withValues(params, 'cols', [])
                next.set('cols', event.target.value)
                onParams(next)
              }}
            />
            <Select
              label="Значение"
              options={VALUES.map((v) => ({ value: v.id, label: v.label }))}
              value={value}
              onChange={(event) => onParams(withValues(params, 'value', [event.target.value]))}
            />
          </div>
        </ControlPanel>
        <ErrorLine error={pivot.error} />
        {pivot.isLoading ? <Loading text="Считаем сводную…" /> : null}
        {pivot.data ? <PivotTable data={pivot.data} value={value} onDrill={onDrill} /> : null}
      </section>
    </Card>
  )
}

type Measures = Omit<RiskPivotGrand, 'cell' | 'registry'>

function PivotTable({
  data,
  value,
  onDrill,
}: {
  data: RiskPivot
  value: PivotValue
  onDrill: (target: DrillTarget) => void
}) {
  const cells = new Map(data.cells.map((cell) => [`${cell.row}\u0000${cell.col}`, cell]))
  const rowTotals = new Map(data.row_totals.map((t) => [t.key, t]))
  const colTotals = new Map(data.col_totals.map((t) => [t.key, t]))
  const withCols = data.cols_dim !== null
  const valueLabel = VALUES.find((v) => v.id === value)?.label ?? ''

  const show = (
    item: (Measures & { cell: string[]; registry: Record<string, string[]> | null }) | undefined,
    title: string,
  ) => {
    if (!item || item.count === 0) return <span className={styles.secondary}>—</span>
    const main = value === 'count' ? null : numberRu(item[value])
    return (
      <button
        type="button"
        className={styles.valueButton}
        aria-label={`${title}: рисков ${item.count}${main !== null ? `, ${valueLabel.toLowerCase()}: ${main}` : ''}`}
        onClick={() => onDrill({ cell: item.cell, registry: item.registry, title })}
      >
        {main !== null ? <span>{main}</span> : null}
        <span className={main !== null ? styles.secondary : undefined}>
          {main !== null ? `рисков ${item.count}` : item.count}
        </span>
      </button>
    )
  }

  return (
    // прокрутка в обе стороны внутри обёртки: шапка колонок и колонка строк — липкие
    <div className={styles.pivotScroll} tabIndex={0} role="region" aria-label="Сводная: прокрутка">
      <table className={tableStyles.table} aria-label="Сводная таблица">
        <thead>
          <tr>
            <th className={tableStyles.th}>
              {dimLabel(data.rows_dim)}
              {withCols ? ` × ${dimLabel(data.cols_dim)}` : ''}
            </th>
            {data.cols.map((col) => (
              <th key={col.key} className={cx(tableStyles.th, tableStyles.numeric)}>
                {col.label}
              </th>
            ))}
            {withCols ? (
              <th className={cx(tableStyles.th, tableStyles.numeric, styles.total)}>Итого</th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr>
              <td colSpan={data.cols.length + 2} className={tableStyles.empty}>
                Рисков в срезе нет
              </td>
            </tr>
          ) : null}
          {data.rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className={cx(tableStyles.td, styles.rowHead)}>
                {row.label}
              </th>
              {data.cols.map((col) => (
                <td key={col.key} className={cx(tableStyles.td, tableStyles.numeric)}>
                  {show(
                    cells.get(`${row.key}\u0000${col.key}`),
                    withCols ? `${row.label} × ${col.label}` : row.label,
                  )}
                </td>
              ))}
              {withCols ? (
                <td className={cx(tableStyles.td, tableStyles.numeric, styles.total)}>
                  {show(rowTotals.get(row.key), `${row.label} · итого`)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className={cx(tableStyles.td, styles.total)}>
              Итого
            </th>
            {data.cols.map((col) => (
              <td key={col.key} className={cx(tableStyles.td, tableStyles.numeric, styles.total)}>
                {show(
                  withCols ? colTotals.get(col.key) : data.total,
                  withCols ? `Итого · ${col.label}` : 'Итого',
                )}
              </td>
            ))}
            {withCols ? (
              <td className={cx(tableStyles.td, tableStyles.numeric, styles.total)}>
                {show(data.total, 'Итого')}
              </td>
            ) : null}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
