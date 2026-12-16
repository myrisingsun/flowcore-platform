import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { PK, searchPeople, type OrgPerson } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Input } from '../../components'
import { personValue } from './model'
import styles from './Processes.module.css'

const place = (p: OrgPerson) => [p.department, p.block].filter(Boolean).join(' · ')

/**
 * Вкладка «Поиск по сотруднику» окна выбора роли процесса: сотрудники текущей оргструктуры
 * контура (GET /orgchart/people, debounce 300 мс). В роль записывается должность выбранного
 * сотрудника (ADR-15). Строка поиска — только в состоянии поля и в запросе к API: в адрес
 * страницы и localStorage не попадает, ответ с ФИО не остаётся в кэше запросов (gcTime: 0).
 *
 * Шаблон WAI-ARIA combobox (список подсказок): стрелки вверх / вниз — по подсказкам,
 * Enter — выбрать, Esc — закрыть подсказки (окно остаётся открытым).
 */
export function PersonPicker({
  label,
  onSelect,
}: {
  label: string
  onSelect: (person: OrgPerson) => void
}) {
  const baseId = useId()
  const listId = `${baseId}-list`
  const statusId = `${baseId}-status`
  const optionId = (index: number) => `${baseId}-option-${index}`
  // текст в поле; после выбора сотрудника поиск не повторяется
  const [text, setText] = useState('')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [active, setActive] = useState(-1)
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(typed.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [typed])
  const found = useQuery({
    queryKey: PK.people(q),
    queryFn: () => searchPeople(q),
    enabled: q.length > 0,
    gcTime: 0,
  })
  const people = q.length > 0 ? found.data : undefined
  const hasOptions = people !== undefined && people.length > 0
  const empty = people !== undefined && people.length === 0

  const closeList = () => {
    setTyped('')
    setQ('')
    setActive(-1)
  }
  const choose = (p: OrgPerson) => {
    setText(personValue(p))
    onSelect(p)
    closeList()
  }

  return (
    <div className={styles.picker}>
      <Input
        label={label}
        type="search"
        value={text}
        maxLength={200}
        placeholder="Фамилия или должность"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={hasOptions}
        aria-controls={hasOptions ? listId : undefined}
        aria-activedescendant={hasOptions && active >= 0 ? optionId(active) : undefined}
        aria-describedby={empty ? statusId : undefined}
        onChange={(event) => {
          setText(event.target.value)
          setTyped(event.target.value)
          setActive(-1)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && (hasOptions || empty)) {
            // закрыть подсказки, а не окно
            event.preventDefault()
            event.stopPropagation()
            closeList()
            return
          }
          if (!hasOptions) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            const next =
              active < 0
                ? step > 0
                  ? 0
                  : people.length - 1
                : (active + step + people.length) % people.length
            setActive(next)
            document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
          } else if (event.key === 'Enter' && active >= 0) {
            event.preventDefault()
            choose(people[active])
          }
        }}
      />
      {found.error ? <p className={styles.error}>{errorText(found.error)}</p> : null}
      {empty ? (
        <p id={statusId} className={styles.muted} role="status">
          В оргструктуре не найдено
        </p>
      ) : null}
      {hasOptions ? (
        <ul id={listId} role="listbox" className={styles.results} aria-label="Сотрудники">
          {people.map((p, index) => (
            <li
              key={p.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              aria-label={[personValue(p), place(p)].filter(Boolean).join(' — ')}
              className={
                index === active ? `${styles.result} ${styles.resultActive}` : styles.result
              }
              // фокус остаётся в поле ввода
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(p)}
            >
              <span>{personValue(p)}</span>
              <span className={styles.muted}>{place(p)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
