import { forwardRef, useId, useState, type CSSProperties } from 'react'
import { Input } from '../../components'
import { cx } from '../../components/cx'
import { norm, type ProcessChoice } from './model'
import styles from './Processes.module.css'

/** Совпадение с запросом (уже `norm`): номер, название или код по карте. */
const matches = (choice: ProcessChoice, q: string) =>
  norm(choice.label).includes(q) || norm(choice.code).includes(q)

const optionName = (choice: ProcessChoice) =>
  choice.code ? `${choice.label} · ${choice.code}` : choice.label

/**
 * Выбор процесса с поиском (спринт 41, ADR-31): ввод сужает список по номеру, коду по карте и
 * названию (без учёта регистра, «ё» = «е»); в поле — выбранный процесс «номер название».
 * Шаблон WAI-ARIA combobox, как `PersonPicker`: стрелки вверх / вниз — по списку (стрелка вниз
 * открывает весь список), Enter — выбрать (без выделения — первый найденный), Esc — закрыть
 * список (окно остаётся открытым). Стёртый текст — значение пустое; ушли из поля без выбора —
 * в поле снова выбранный процесс.
 */
export const ProcessPicker = forwardRef<
  HTMLInputElement,
  {
    label: string
    options: readonly ProcessChoice[]
    /** номер выбранного процесса; пусто — не выбран */
    value: string
    onChange: (value: string) => void
    onBlur?: () => void
    name?: string
    error?: string
  }
>(function ProcessPicker({ label, options, value, onChange, onBlur, name, error }, ref) {
  const baseId = useId()
  const listId = `${baseId}-list`
  const optionId = (index: number) => `${baseId}-option-${index}`
  // введённый текст; null — в поле выбранный процесс
  const [query, setQuery] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const selected = options.find((o) => o.value === value)
  const q = norm((query ?? '').trim())
  const found = open ? options.filter((o) => q === '' || matches(o, q)) : []
  const hasOptions = found.length > 0
  const empty = open && !hasOptions

  const close = () => {
    setOpen(false)
    setQuery(null)
    setActive(-1)
  }
  const choose = (choice: ProcessChoice) => {
    onChange(choice.value)
    close()
  }
  const move = (step: 1 | -1) => {
    const next =
      active < 0 ? (step > 0 ? 0 : found.length - 1) : (active + step + found.length) % found.length
    setActive(next)
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
  }

  return (
    <div className={styles.picker}>
      <Input
        ref={ref}
        name={name}
        label={label}
        value={query ?? selected?.label ?? value}
        maxLength={200}
        placeholder="Номер, код или название"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={hasOptions}
        aria-controls={hasOptions ? listId : undefined}
        aria-activedescendant={hasOptions && active >= 0 ? optionId(active) : undefined}
        error={error}
        onChange={(event) => {
          const text = event.target.value
          setQuery(text)
          setOpen(true)
          setActive(-1)
          if (text.trim() === '' && value !== '') onChange('')
        }}
        onFocus={() => setOpen(true)}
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
          } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && hasOptions) {
            event.preventDefault()
            move(event.key === 'ArrowDown' ? 1 : -1)
          } else if (event.key === 'Enter' && hasOptions) {
            // выбор, а не отправка формы
            event.preventDefault()
            choose(found[active >= 0 ? active : 0])
          }
        }}
      />
      {empty ? (
        <p className={styles.muted} role="status">
          Процесс не найден
        </p>
      ) : null}
      {hasOptions ? (
        <ul
          id={listId}
          role="listbox"
          className={styles.results}
          aria-label="Процессы"
          // фокус остаётся в поле ввода, в том числе при перетаскивании полосы прокрутки
          onMouseDown={(event) => event.preventDefault()}
        >
          {found.map((choice, index) => (
            <li
              key={choice.value}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              aria-label={optionName(choice)}
              className={cx(
                styles.result,
                styles.resultIndent,
                index === active && styles.resultActive,
              )}
              style={{ '--indent': choice.indent } as CSSProperties}
              onClick={() => choose(choice)}
            >
              <span>{choice.label}</span>
              {choice.code ? <span className={styles.muted}>{choice.code}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
})
