import type { Condition } from '../../api/processModel'
import styles from './Processes.module.css'

/**
 * Поле «Условия» (спринт 39, ADR-29): по каждому условию справочника — отметки значений, при
 * которых процесс или связь действует. Ничего не отмечено — действует всегда. Управляемое:
 * значение — id отмеченных значений.
 */
export function ConditionsField({
  label,
  conditions,
  value,
  onChange,
  disabled,
  hint = 'Отметьте значения, при которых действует; ничего не отмечено — действует всегда.',
}: {
  label: string
  /** условия в порядке справочника, значения — тоже */
  conditions: readonly Condition[]
  value: readonly number[]
  onChange: (next: number[]) => void
  disabled?: boolean
  /** пояснение над значениями */
  hint?: string
}) {
  const checked = new Set(value)
  const toggle = (id: number, on: boolean) => {
    const next = new Set(checked)
    if (on) next.add(id)
    else next.delete(id)
    onChange([...next])
  }
  return (
    <fieldset className={styles.conditionsField} disabled={disabled}>
      <legend className="label">{label}</legend>
      {conditions.length === 0 ? (
        <p className={styles.muted}>Условий в справочнике нет — добавьте их в окне «Условия».</p>
      ) : (
        <>
          <p className={styles.muted}>{hint}</p>
          {conditions.map((condition) => (
            <fieldset key={condition.id} className={styles.conditionGroup}>
              <legend>{condition.name}</legend>
              {condition.values.map((v) => (
                <label key={v.id} className={styles.check}>
                  <input
                    type="checkbox"
                    checked={checked.has(v.id)}
                    onChange={(event) => toggle(v.id, event.target.checked)}
                  />
                  {v.name}
                </label>
              ))}
            </fieldset>
          ))}
        </>
      )}
    </fieldset>
  )
}
