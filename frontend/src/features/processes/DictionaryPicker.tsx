import { forwardRef, useId, useState } from 'react'
import { Input } from '../../components'
import { cx } from '../../components/cx'
import { nameKey } from './nameKey'
import styles from './Processes.module.css'

export interface PickerOption {
  id: number
  name: string
  /** подпись справа от названия (вид записи) */
  hint?: string
}

export interface DictionaryPickerProps {
  label: string
  value: string
  onChange: (text: string) => void
  options: readonly PickerOption[]
  error?: string
  disabled?: boolean
  /** подпись последней строки; по умолчанию «Добавить «<текст>» в справочник» */
  addLabel?: (text: string) => string
  /** false — только выбор существующей записи, строки «Добавить…» нет */
  allowAdd?: boolean
  id?: string
  /** предел длины текста в поле */
  maxLength?: number
  onBlur?: () => void
}

/** Не больше совпадений в списке. */
const LIMIT = 20

const defaultAddLabel = (text: string) => `Добавить «${text}» в справочник`

/**
 * Текст из справочника (спринт 45): значение поля — всегда текст; ввод сужает список записей по
 * подстроке `nameKey`, выбор подставляет написание записи, последняя строка «Добавить…» оставляет
 * введённый текст — сервер сам создаст запись. Шаблон WAI-ARIA combobox, как `ProcessPicker`:
 * стрелки — по списку (стрелка вниз открывает его), Enter — выбрать строку (без выделения —
 * закрыть список, а не отправить форму), Esc — закрыть список, окно остаётся открытым.
 */
export const DictionaryPicker = forwardRef<HTMLInputElement, DictionaryPickerProps>(
  function DictionaryPicker(
    {
      label,
      value,
      onChange,
      options,
      error,
      disabled,
      addLabel = defaultAddLabel,
      allowAdd = true,
      id,
      maxLength,
      onBlur,
    },
    ref,
  ) {
    const baseId = useId()
    const listId = `${baseId}-list`
    const optionId = (index: number) => `${baseId}-option-${index}`
    const [open, setOpen] = useState(false)
    const [active, setActive] = useState(-1)
    const q = nameKey(value)
    const found = open
      ? options.filter((o) => q === '' || nameKey(o.name).includes(q)).slice(0, LIMIT)
      : []
    const canAdd = open && allowAdd && q !== '' && !options.some((o) => nameKey(o.name) === q)
    const rows = found.length + (canAdd ? 1 : 0)
    const expanded = rows > 0

    const close = () => {
      setOpen(false)
      setActive(-1)
    }
    const choose = (index: number) => {
      onChange(index < found.length ? found[index].name : value.trim())
      close()
    }
    const move = (step: 1 | -1) => {
      const next = active < 0 ? (step > 0 ? 0 : rows - 1) : (active + step + rows) % rows
      setActive(next)
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
    }

    return (
      <div className={styles.dictionaryPicker}>
        <Input
          ref={ref}
          id={id}
          maxLength={maxLength}
          label={label}
          value={value}
          disabled={disabled}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          error={error}
          onChange={(event) => {
            onChange(event.target.value)
            setOpen(true)
            setActive(-1)
          }}
          onClick={() => setOpen(true)}
          onBlur={() => {
            close()
            onBlur?.()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              // закрыть список, а не окно
              event.preventDefault()
              event.stopPropagation()
              close()
            } else if (event.key === 'ArrowDown' && !open) {
              event.preventDefault()
              setOpen(true)
            } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && expanded) {
              event.preventDefault()
              move(event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'Enter' && open) {
              // выбор или закрытие списка, а не отправка формы
              event.preventDefault()
              if (active >= 0) choose(active)
              else close()
            }
          }}
        />
        {expanded ? (
          <ul
            id={listId}
            role="listbox"
            className={cx(styles.results, styles.dictionaryResults)}
            aria-label={`${label}: варианты`}
            // фокус остаётся в поле ввода, в том числе при перетаскивании полосы прокрутки
            onMouseDown={(event) => event.preventDefault()}
          >
            {found.map((option, index) => (
              <li
                key={option.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === active}
                className={cx(styles.result, index === active && styles.resultActive)}
                onClick={() => choose(index)}
              >
                <span>{option.name}</span>
                {option.hint ? <span className={styles.muted}>{option.hint}</span> : null}
              </li>
            ))}
            {canAdd ? (
              <li
                id={optionId(found.length)}
                role="option"
                aria-selected={found.length === active}
                className={cx(styles.result, found.length === active && styles.resultActive)}
                onClick={() => choose(found.length)}
              >
                {addLabel(value.trim())}
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    )
  },
)
