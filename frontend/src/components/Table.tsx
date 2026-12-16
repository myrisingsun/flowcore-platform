import { useMemo, type HTMLAttributes, type ReactNode } from 'react'
import { ColGroup, ColumnResizer } from './ColumnResizer'
import { ColumnsButton } from './ColumnsPanel'
import { useTableColumns, type ColumnMeta, type TableColumns } from './columnPrefs'
import styles from './Table.module.css'
import { cx } from './cx'
import { useColumnSizing } from './useColumnSizing'

export interface Column<T> extends ColumnMeta {
  key: string
  header: string
  render: (row: T) => ReactNode
  /** Числовые колонки — по правому краю, tabular-nums */
  numeric?: boolean
  /** Доп. класс ячеек колонки (например, выделение набора) */
  className?: string
}

export interface TableProps<T> {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  emptyText?: string
  /** Обёртка с горизонтальной прокруткой: таблица не вылезает за карточку на узком экране */
  scroll?: boolean
  /** Первая колонка «липкая» при горизонтальной прокрутке (вместе с `scroll`) */
  stickyFirst?: boolean
  /**
   * Идентификатор таблицы (`risk.register`, `audit.log`, …) — включает настройку столбцов:
   * кнопка «Столбцы» над таблицей и изменение ширины; хранится в учётной записи. Без `id` —
   * обычная таблица.
   */
  id?: string
  /** Содержимое строки над таблицей — слева от кнопки «Столбцы» */
  toolbar?: ReactNode
  /**
   * Состояние настройки снаружи (`useTableColumns`): экран ставит `ColumnsButton` в свой
   * тулбар, таблица своей кнопки не показывает.
   */
  columnsState?: TableColumns<Column<T>>
  /** Подпись таблицы для дикторов (aria-label) */
  label?: string
  /** Атрибуты строки (подсветка, data-*, обработчики наведения) */
  rowProps?: (row: T) => RowAttributes
  /**
   * Строка-заголовок группы во всю ширину таблицы (как тип в перечне процессов): содержимое —
   * одна ячейка на все столбцы; `undefined` — обычная строка. На телефоне — карточка `isGroup`.
   */
  groupHeader?: (row: T) => ReactNode | undefined
}

/** Атрибуты строки таблицы, в том числе data-*. */
export type RowAttributes = HTMLAttributes<HTMLTableRowElement> & {
  [key: `data-${string}`]: string | boolean | undefined
}

export interface TableScrollProps {
  children: ReactNode
  /** Первая колонка остаётся на месте при прокрутке */
  stickyFirst?: boolean
  className?: string
}

/** Горизонтальная прокрутка широкой таблицы внутри карточки (в том числе своей разметки). */
export function TableScroll({ children, stickyFirst, className }: TableScrollProps) {
  return (
    <div className={cx(styles.scroll, stickyFirst && styles.stickyFirst, className)}>
      {children}
    </div>
  )
}

/** Состояние настройки столбцов таблицы `id` для дочерней разметки (хук — только с `id`). */
export function WithTableColumns<C extends ColumnMeta>({
  id,
  columns,
  children,
}: {
  id: string
  columns: C[]
  children: (state: TableColumns<C>) => ReactNode
}) {
  const state = useTableColumns(id, columns)
  return <>{children(state)}</>
}

/** Строка над таблицей: слот экрана слева, кнопка «Столбцы» справа. */
export function TableToolbar<C extends ColumnMeta>({
  state,
  children,
}: {
  state?: TableColumns<C>
  children?: ReactNode
}) {
  const button = state && state.configurable.length > 0
  if (!button && !children) return null
  return (
    <div className={styles.toolbar}>
      {children ? <div className={styles.toolbarStart}>{children}</div> : null}
      {button ? <ColumnsButton state={state} /> : null}
    </div>
  )
}

export function Table<T>(props: TableProps<T>) {
  if (!props.columnsState && props.id)
    return (
      <WithTableColumns id={props.id} columns={props.columns}>
        {(state) => <TableView {...props} columnsState={state} button />}
      </WithTableColumns>
    )
  return <TableView {...props} button={false} />
}

const NO_WIDTHS: Record<string, number> = {}
const noop = () => {}

/** Подсказка обрезанной ячейки — текст значения. */
const textOf = (value: ReactNode) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined

/** Таблица дизайн-кода; `button` — своя кнопка «Столбцы» над таблицей. */
export function TableView<T>({
  columns,
  rows,
  rowKey,
  emptyText = 'Нет данных',
  scroll,
  stickyFirst,
  toolbar,
  columnsState: state,
  label,
  rowProps,
  groupHeader,
  button,
}: TableProps<T> & { button: boolean }) {
  const shown = state?.visible ?? columns
  const [tableRef, sizing] = useColumnSizing({
    columns: shown,
    widths: state?.widths ?? NO_WIDTHS,
    setWidth: state?.setWidth ?? noop,
    enabled: Boolean(state),
    contentKey: rows.length > 0,
  })
  const fixed = sizing.fixed
  // Перетаскивание разделителя перерисовывает только шапку и colgroup, не строки.
  const body = useMemo(
    () =>
      rows.length === 0 ? (
        <tr>
          <td colSpan={shown.length} className={styles.empty}>
            {emptyText}
          </td>
        </tr>
      ) : (
        rows.map((row) => {
          const group = groupHeader?.(row)
          if (group !== undefined)
            return (
              <tr key={rowKey(row)} className={styles.group} {...rowProps?.(row)}>
                <td colSpan={shown.length} className={styles.td}>
                  {group}
                </td>
              </tr>
            )
          return (
            <tr key={rowKey(row)} {...rowProps?.(row)}>
              {shown.map((column) => {
                const value = column.render(row)
                return (
                  <td
                    key={column.key}
                    className={cx(styles.td, column.numeric && styles.numeric, column.className)}
                    title={fixed ? textOf(value) : undefined}
                  >
                    {value}
                  </td>
                )
              })}
            </tr>
          )
        })
      ),
    [rows, shown, rowKey, emptyText, fixed, rowProps, groupHeader],
  )
  const table = (
    <table
      ref={tableRef}
      className={cx(styles.table, fixed && styles.fixed)}
      style={sizing.tableStyle}
      aria-label={label}
    >
      <ColGroup columns={shown} sizing={sizing} />
      <thead>
        <tr>
          {shown.map((column) => (
            <th
              key={column.key}
              data-col={state ? column.key : undefined}
              className={cx(styles.th, column.numeric && styles.numeric, column.className)}
              title={fixed && column.header ? column.header : undefined}
              aria-label={sizing.resizable(column) ? column.header : undefined}
            >
              {column.header}
              <ColumnResizer column={column} sizing={sizing} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  )
  return (
    <>
      <TableToolbar state={button ? state : undefined}>{toolbar}</TableToolbar>
      {scroll ? <TableScroll stickyFirst={stickyFirst}>{table}</TableScroll> : table}
    </>
  )
}
