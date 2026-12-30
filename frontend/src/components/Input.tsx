import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react'
import styles from './Input.module.css'
import { cx } from './cx'
import { IconClose } from './icons'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  /** Подписи над полем нет (строка кнопок): `label` — только для экранного диктора */
  labelHidden?: boolean
  /** Единица измерения справа (м², шт., …) */
  unit?: ReactNode
  error?: string
  /** Пояснение под полем (как у TextArea) */
  hint?: string
  fieldSize?: 'md' | 'lg'
  /**
   * Поле поиска: крестик у заполненного поля и Esc в нём очищают поле. Нажатие Esc при этом
   * обработано: окно, панель и полный экран закрывает только следующее.
   */
  onClear?: () => void
  /** Подпись крестика для экранного диктора */
  clearLabel?: string
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    labelHidden,
    unit,
    error,
    hint,
    fieldSize = 'md',
    onClear,
    clearLabel = 'Очистить поиск',
    id,
    className,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const autoId = useId()
  const inputId = id ?? autoId
  const errorId = `${inputId}-error`
  const hintId = `${inputId}-hint`
  return (
    <div className={cx(styles.field, className)}>
      {labelHidden ? null : (
        <label htmlFor={inputId} className={styles.label}>
          {label}
        </label>
      )}
      <div className={cx(styles.control, fieldSize === 'lg' && styles.lg, error && styles.invalid)}>
        <input
          ref={ref}
          id={inputId}
          className={cx(styles.input, onClear && styles.clearable)}
          aria-label={labelHidden ? label : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [error ? errorId : '', hint ? hintId : ''].join(' ').trim() || undefined
          }
          {...rest}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            if (event.key !== 'Escape' || event.defaultPrevented || !onClear || !rest.value) return
            event.preventDefault()
            onClear()
          }}
        />
        {onClear && rest.value ? (
          <button
            type="button"
            className={styles.clear}
            aria-label={clearLabel}
            onClick={(event) => {
              // крестик исчезнет вместе с текстом — фокус остаётся в поле
              event.currentTarget.parentElement?.querySelector('input')?.focus()
              onClear()
            }}
          >
            <IconClose />
          </button>
        ) : null}
        {unit ? <span className={styles.unit}>{unit}</span> : null}
      </div>
      {hint ? (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} role="alert" className={styles.error}>
          {error}
        </span>
      ) : null}
    </div>
  )
})
