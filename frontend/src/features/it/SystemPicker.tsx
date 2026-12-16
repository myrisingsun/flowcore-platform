import { useId, useState } from 'react'
import type { ItSystemRef } from '../../api/it'
import { Input } from '../../components'
import styles from './It.module.css'

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е')

export interface SystemPickerProps {
  /** активные системы контура */
  options: readonly ItSystemRef[]
  value: readonly number[]
  onChange: (ids: number[]) => void
  label?: string
}

/** Мультивыбор ИТ-систем с поиском: список флажков. */
export function SystemPicker({
  options,
  value,
  onChange,
  label = 'ИТ-системы',
}: SystemPickerProps) {
  const [query, setQuery] = useState('')
  const groupId = useId()
  const selected = new Set(value)
  const q = norm(query.trim())
  const shown = options.filter((s) => !q || norm(s.name).includes(q))
  const toggle = (id: number) =>
    onChange(selected.has(id) ? value.filter((v) => v !== id) : [...value, id])

  return (
    <div className={styles.picker}>
      <Input
        label="Поиск системы"
        type="search"
        placeholder="Название системы"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <span id={groupId} className={styles.pickerLabel}>
        {label}: выбрано {value.length}
      </span>
      <ul className={styles.pickerList} role="group" aria-labelledby={groupId}>
        {shown.length === 0 ? (
          <li className={styles.muted}>
            {options.length === 0 ? 'В справочнике нет активных систем' : 'Ничего не найдено'}
          </li>
        ) : null}
        {shown.map((s) => (
          <li key={s.id}>
            <label className={styles.check}>
              <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
              {s.name}
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
