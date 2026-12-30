import { useEffect, useId, useRef, useState } from 'react'
import type { SelectOption } from '../../../components/Select'
import inputStyles from '../../../components/Input.module.css'
import { cx } from '../../../components/cx'
import { usePanelState } from '../../../components/panelContext'
import styles from './Risk.module.css'

/**
 * Мультивыбор фильтра: поле в облике Select дизайн-кода, по клику — панель с чекбоксами.
 * Значения — повторяющийся параметр адреса и запроса (source_id=1&source_id=2 = «или»).
 */
export function MultiFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: SelectOption[]
  value: string[]
  onChange: (next: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  // список открыт из панели: вместе с ней и закрывается
  const { hidden } = usePanelState()
  const [wasHidden, setWasHidden] = useState(hidden)
  if (hidden !== wasHidden) {
    setWasHidden(hidden)
    setOpen(false)
  }
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  const panelId = `${id}-panel`

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const chosen = options.filter((option) => value.includes(option.value))
  const summary =
    chosen.length === 0
      ? 'Все'
      : chosen.length === 1
        ? chosen[0].label
        : `Выбрано: ${chosen.length}`
  const toggle = (option: string) =>
    onChange(value.includes(option) ? value.filter((v) => v !== option) : [...value, option])

  return (
    <div ref={root} className={cx(inputStyles.field, styles.multi)}>
      <span id={`${id}-label`} className={inputStyles.label}>
        {label}
      </span>
      <button
        type="button"
        className={cx(inputStyles.control, styles.multiButton)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={panelId}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => setOpen((current) => !current)}
      >
        <span id={`${id}-value`} className={styles.multiValue}>
          {summary}
        </span>
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div id={panelId} role="group" aria-label={label} className={styles.multiPanel}>
          {options.length === 0 ? <span className={styles.meta}>Нет значений</span> : null}
          {options.map((option) => (
            <label key={option.value} className={styles.switch}>
              <input
                type="checkbox"
                checked={value.includes(option.value)}
                onChange={() => toggle(option.value)}
              />
              {option.label}
            </label>
          ))}
          {value.length > 0 ? (
            <button type="button" className={styles.multiClear} onClick={() => onChange([])}>
              Сбросить
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
