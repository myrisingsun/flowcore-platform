import { useId, useState, type ReactNode } from 'react'
import buttonStyles from './Button.module.css'
import type { ColumnMeta, TableColumns } from './columnPrefs'
import { cx } from './cx'
import { IconColumns } from './icons'
import { Input } from './Input'
import { Popover } from './Popover'
import styles from './ColumnsPanel.module.css'

/** Поиск по названию — когда столбцов больше этого числа. */
const SEARCH_FROM = 12
const REQUIRED_HINT = 'Обязательный столбец — не скрывается'
const DEFAULT_LABEL = 'Столбцы'

/**
 * Кнопка «Столбцы» (иконка, текст, счётчик «Скрыто: N»): открывает панель выбора видимых
 * столбцов — на телефоне нижним листом, иначе выпадающей панелью под кнопкой. `label` — подпись
 * кнопки и заголовок панели для других списков полей (например, «Поля на карте»).
 */
export function ColumnsButton<C extends ColumnMeta>({
  state,
  className,
  label = DEFAULT_LABEL,
}: {
  state: TableColumns<C>
  className?: string
  label?: string
}) {
  const hidden = state.hidden.size
  if (state.configurable.length === 0) return null
  return (
    <Popover
      className={className}
      label={
        <>
          <IconColumns />
          {label}
          {hidden > 0 ? <span className={styles.count}>Скрыто: {hidden}</span> : null}
        </>
      }
      title={label}
      closeLabel={label === DEFAULT_LABEL ? 'Закрыть настройку столбцов' : undefined}
      meta={hidden > 0 ? `Скрыто: ${hidden}` : 'Все видны'}
    >
      {() => <ColumnsList label={label} state={state} />}
    </Popover>
  )
}

function ColumnsList<C extends ColumnMeta>({
  label,
  state,
}: {
  label: string
  state: TableColumns<C>
}) {
  const hintId = useId()
  const [query, setQuery] = useState('')
  const search = state.configurable.length > SEARCH_FROM
  const needle = query.trim().toLocaleLowerCase('ru')
  const items = needle
    ? state.configurable.filter((c) => c.header.toLocaleLowerCase('ru').includes(needle))
    : state.configurable
  const hidden = state.hidden.size
  const hasRequired = state.configurable.some((c) => state.required.has(c.key))
  const columns = label === DEFAULT_LABEL

  return (
    <>
      {search ? (
        <div className={styles.search}>
          <Input
            label="Найти столбец"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}
      <ul className={styles.list} aria-label={columns ? 'Видимые столбцы' : label}>
        {items.map((column) => {
          const required = state.required.has(column.key)
          return (
            <li key={column.key}>
              <label
                className={cx(styles.option, required && styles.required)}
                title={required ? REQUIRED_HINT : undefined}
              >
                <input
                  type="checkbox"
                  className={styles.check}
                  checked={required || !state.hidden.has(column.key)}
                  disabled={required}
                  aria-describedby={required ? hintId : undefined}
                  onChange={(event) => state.setVisible(column.key, event.target.checked)}
                />
                <span className={styles.label}>{column.header}</span>
                {required ? <span className={styles.tag}>обязательный</span> : null}
              </label>
            </li>
          )
        })}
      </ul>
      {items.length === 0 ? <p className={styles.empty}>Столбцы не найдены</p> : null}
      {hasRequired ? (
        <p id={hintId} className={styles.hint}>
          Обязательные столбцы всегда видны.
        </p>
      ) : null}
      <div className={styles.actions}>
        <Action variant="secondary" inactive={hidden === 0} onClick={state.showAll}>
          Показать все
        </Action>
        <Action variant="text" inactive={!state.customized} onClick={state.reset}>
          Сбросить
        </Action>
      </div>
    </>
  )
}

/** Кнопка панели: неактивная — `aria-disabled` (фокус на ней не теряется после нажатия). */
function Action({
  variant,
  inactive,
  onClick,
  children,
}: {
  variant: 'secondary' | 'text'
  inactive: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={cx(buttonStyles.button, buttonStyles[variant], inactive && styles.inactive)}
      aria-disabled={inactive || undefined}
      onClick={() => {
        if (!inactive) onClick()
      }}
    >
      {children}
    </button>
  )
}
