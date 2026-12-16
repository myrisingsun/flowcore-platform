import { memo, useId, useMemo, useState, type ReactNode } from 'react'
import { usePhoneLayout } from '../hooks/usePhoneLayout'
import {
  blankValue,
  cardParts,
  textLength,
  type CardColumn,
  type CardLayout,
  type CardParts,
  type CardSelection,
} from './cardLayout'
import { cx } from './cx'
import { TableToolbar, TableView, WithTableColumns, type TableProps } from './Table'
import styles from './ResponsiveTable.module.css'

export interface CardListProps<T> {
  columns: CardColumn<T>[]
  rows: T[]
  rowKey: (row: T) => string
  card?: CardLayout<T>
  emptyText?: string
  /** Подпись списка карточек для дикторов */
  label?: string
  selection?: CardSelection<T>
  /** Строка-группа или итог — выделенная карточка */
  isGroup?: (row: T) => boolean
  /** Доп. класс карточки (удалённая запись, конфликт) */
  rowClassName?: (row: T) => string | false | undefined
}

export type ResponsiveTableProps<T> = TableProps<T> &
  Omit<CardListProps<T>, 'columns' | 'rows' | 'rowKey' | 'emptyText'>

/** Длинный текст — поле полной карточки во всю ширину. */
const LONG_TEXT = 40

/**
 * Таблица дизайн-кода; на телефоне (< 768) — список карточек (`CardList`, раскладка — `card`).
 * ≥ 768 — таблица с горизонтальной прокруткой внутри карточки (`scroll` по умолчанию).
 * С `id` — настройка столбцов: скрытые столбцы скрыты и в карточках, ширины — только в таблице.
 */
export function ResponsiveTable<T>(props: ResponsiveTableProps<T>) {
  if (!props.columnsState && props.id)
    return (
      <WithTableColumns id={props.id} columns={props.columns}>
        {(state) => <ResponsiveView {...props} columnsState={state} button />}
      </WithTableColumns>
    )
  return <ResponsiveView {...props} button={false} />
}

function ResponsiveView<T>({
  card,
  label,
  selection,
  isGroup,
  rowClassName,
  scroll = true,
  button,
  ...table
}: ResponsiveTableProps<T> & { button: boolean }) {
  const phone = usePhoneLayout()
  if (!phone) return <TableView {...table} label={label} scroll={scroll} button={button} />
  const state = table.columnsState
  return (
    <>
      <TableToolbar state={button ? state : undefined}>{table.toolbar}</TableToolbar>
      <CardList
        columns={state?.visible ?? table.columns}
        rows={table.rows}
        rowKey={table.rowKey}
        emptyText={table.emptyText}
        card={card}
        label={label}
        selection={selection}
        isGroup={isGroup}
        rowClassName={rowClassName}
      />
    </>
  )
}

/** Список карточек строк (телефонный вид таблицы; для своих таблиц экрана — напрямую). */
export function CardList<T>({
  columns,
  rows,
  rowKey,
  card,
  emptyText = 'Нет данных',
  label,
  selection,
  isGroup,
  rowClassName,
}: CardListProps<T>) {
  // Разбор колонок — по пропсам: при стабильных `columns` и `card` (константы, useMemo)
  // карточки (memo) не перерисовываются при выборе соседней.
  const replaceLead = Boolean(selection && card?.lead)
  const parts = useMemo(() => {
    // Колонка-чекбокс таблицы на карточке заменяется чекбоксом выбора.
    const layout =
      replaceLead && card?.lead ? { ...card, omit: [...(card.omit ?? []), card.lead] } : card
    return cardParts(columns, layout) as CardParts<unknown>
  }, [columns, card, replaceLead])
  if (rows.length === 0) return <p className={styles.empty}>{emptyText}</p>
  return (
    <ul className={styles.cards} aria-label={label}>
      {rows.map((row) => (
        <RowCard
          key={rowKey(row)}
          row={row}
          parts={parts}
          selected={selection?.isSelected(row) ?? false}
          selectable={Boolean(selection)}
          onToggle={selection?.onToggle as ((row: unknown) => void) | undefined}
          checkLabel={selection?.label(row)}
          disabled={selection?.isDisabled?.(row) ?? false}
          className={cx(isGroup?.(row) && styles.group, rowClassName?.(row)) || undefined}
        />
      ))}
    </ul>
  )
}

function Fields({
  row,
  columns,
  full,
  id,
}: {
  row: unknown
  columns: CardColumn<unknown>[]
  full: boolean
  id?: string
}) {
  const fields = columns
    .map((column) => ({ column, value: column.render(row) }))
    .filter(({ value }) => !full || !blankValue(value))
  if (fields.length === 0) return null
  return (
    <dl className={full ? styles.grid : styles.fields} id={id}>
      {fields.map(({ column, value }) => (
        <div
          key={column.key}
          className={cx(
            full ? styles.cell : styles.field,
            full && textLength(value) > LONG_TEXT && styles.wide,
          )}
        >
          <dt className={full ? styles.term : undefined}>{column.header}</dt>
          <dd className={cx(column.numeric && full && styles.numeric)}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Title({ row, parts }: { row: unknown; parts: CardParts<unknown> }): ReactNode {
  if (typeof parts.title === 'function')
    return <span className={styles.titlePart}>{parts.title(row)}</span>
  return parts.title.map((column) => (
    <span key={column.key} className={styles.titlePart}>
      {column.render(row)}
    </span>
  ))
}

/** Карточка строки: заголовок, поля, «Подробнее», действия строки. */
/**
 * Пропсы — строка, разбор колонок и примитивы выбора: при стабильном `onToggle` (useCallback)
 * отметка одной карточки перерисовывает только её.
 */
const RowCard = memo(function RowCard({
  row,
  parts,
  selected,
  selectable,
  onToggle,
  checkLabel,
  disabled,
  className,
}: {
  row: unknown
  parts: CardParts<unknown>
  selected: boolean
  selectable: boolean
  onToggle: ((row: unknown) => void) | undefined
  checkLabel: string | undefined
  disabled: boolean
  className: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const actions = parts.actions
    .map((column) => ({ column, value: column.render(row) }))
    .filter(({ value }) => !parts.full || !blankValue(value))
  const more = parts.details.length > 0
  return (
    <li className={cx(styles.card, selected && styles.selected, className)}>
      <div className={styles.head}>
        {selectable ? (
          // Зона касания чекбокса — вся подпись (≥ 44 px на сенсорном экране).
          <label className={styles.checkTarget}>
            <input
              type="checkbox"
              className={styles.check}
              aria-label={checkLabel}
              checked={selected}
              disabled={disabled}
              onChange={() => onToggle?.(row)}
            />
          </label>
        ) : parts.lead ? (
          <span className={styles.lead}>{parts.lead.render(row)}</span>
        ) : null}
        <div className={styles.title}>
          <Title row={row} parts={parts} />
        </div>
      </div>
      <Fields row={row} columns={parts.summary} full={parts.full} />
      {open ? <Fields row={row} columns={parts.details} full={false} id={detailsId} /> : null}
      {more || actions.length > 0 ? (
        <div className={cx(styles.foot, !more && styles.footEnd)}>
          {more ? (
            <button
              type="button"
              className={styles.more}
              aria-expanded={open}
              aria-controls={open ? detailsId : undefined}
              onClick={() => setOpen((current) => !current)}
            >
              {open ? 'Свернуть' : 'Подробнее'}
            </button>
          ) : null}
          {actions.map(({ column, value }) => (
            <span key={column.key} className={styles.action}>
              {value}
            </span>
          ))}
        </div>
      ) : null}
    </li>
  )
})
