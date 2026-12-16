import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { usePhoneLayout } from '../hooks/usePhoneLayout'
import buttonStyles from './Button.module.css'
import type { ColumnMeta, TableColumns } from './columnPrefs'
import { cx } from './cx'
import { IconClose, IconColumns } from './icons'
import { Input } from './Input'
import { escapeLayer, useModalLayer } from './ModalLayer'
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
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const hidden = state.hidden.size
  if (state.configurable.length === 0) return null
  return (
    <>
      <button
        ref={button}
        type="button"
        className={cx(buttonStyles.button, buttonStyles.secondary, styles.button, className)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <IconColumns />
        {label}
        {hidden > 0 ? <span className={styles.count}>Скрыто: {hidden}</span> : null}
      </button>
      {open ? (
        <ColumnsPanel
          id={panelId}
          label={label}
          state={state}
          anchor={button}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

/** Положение выпадающей панели под кнопкой (над ней — если снизу мало места). */
function placement(anchor: HTMLElement | null | undefined): CSSProperties {
  if (!anchor) return {}
  const rect = anchor.getBoundingClientRect()
  const vw = document.documentElement.clientWidth
  const vh = window.innerHeight
  const gap = 4
  const edge = 16
  const below = vh - rect.bottom - gap - edge
  const above = rect.top - gap - edge
  const right = Math.max(edge, vw - rect.right)
  return below >= 320 || below >= above
    ? { top: rect.bottom + gap, right, maxHeight: Math.max(below, 200) }
    : { bottom: vh - rect.top + gap, right, maxHeight: Math.max(above, 200) }
}

function ColumnsPanel<C extends ColumnMeta>({
  id,
  label,
  state,
  anchor,
  onClose,
}: {
  id: string
  label: string
  state: TableColumns<C>
  anchor: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const phone = usePhoneLayout()
  const panel = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const hintId = useId()
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState<CSSProperties>({})
  useModalLayer(panel)

  useLayoutEffect(() => {
    if (phone) return
    const update = () => setPosition(placement(anchor.current))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [anchor, phone])

  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) =>
      escapeLayer(panel.current, event, () => closeRef.current())
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const search = state.configurable.length > SEARCH_FROM
  const needle = query.trim().toLocaleLowerCase('ru')
  const items = needle
    ? state.configurable.filter((c) => c.header.toLocaleLowerCase('ru').includes(needle))
    : state.configurable
  const hidden = state.hidden.size
  const hasRequired = state.configurable.some((c) => state.required.has(c.key))
  const columns = label === DEFAULT_LABEL

  return createPortal(
    <div className={cx(styles.scrim, phone && styles.sheetScrim)} onClick={onClose}>
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(styles.panel, phone ? styles.sheet : styles.popover)}
        style={phone ? undefined : position}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            {label}
          </h2>
          <span className={styles.meta} role="status">
            {hidden > 0 ? `Скрыто: ${hidden}` : 'Все видны'}
          </span>
          <button
            type="button"
            className={styles.close}
            aria-label={columns ? 'Закрыть настройку столбцов' : `Закрыть «${label}»`}
            onClick={onClose}
          >
            <IconClose />
          </button>
        </div>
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
      </div>
    </div>,
    document.body,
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
