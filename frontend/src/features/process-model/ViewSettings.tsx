import { useId } from 'react'
import { Button } from '../../components'
import page from '../processes/Processes.module.css'
import styles from './ProcessModel.module.css'
import { VIEW_TOGGLES, type ViewFieldKey } from './viewFields'

/**
 * «Показывать на схеме» (спринт 44): переключатель вида узла «Сжатый» / «Расширенный» и, в
 * расширенном виде, галочки сведений и кнопка «Все». В сжатом виде галочек нет: узел — код,
 * название и владелец. Выбор хранится в учётной записи — только коды полей.
 */
export function ViewSettings({
  fields,
  onField,
  onAll,
}: {
  fields: ReadonlySet<ViewFieldKey>
  onField: (key: ViewFieldKey, on: boolean) => void
  onAll: () => void
}) {
  const expanded = fields.has('expanded')
  const group = useId()
  return (
    <fieldset className={styles.fields}>
      <legend className="label">Показывать на схеме</legend>
      <div className={styles.viewKind} role="radiogroup" aria-labelledby={`${group}-label`}>
        <span id={`${group}-label`} className="label">
          Вид
        </span>
        {[
          { label: 'Сжатый', value: false },
          { label: 'Расширенный', value: true },
        ].map((item) => (
          <label key={item.label} className={page.check}>
            <input
              type="radio"
              name={`${group}-view`}
              checked={expanded === item.value}
              onChange={() => onField('expanded', item.value)}
            />
            {item.label}
          </label>
        ))}
      </div>
      {expanded ? (
        <>
          {VIEW_TOGGLES.map((field) => (
            <label key={field.key} className={page.check}>
              <input
                type="checkbox"
                checked={fields.has(field.key)}
                // «Внешние стороны» — строки разделов «Входы» и «Выходы»: без них не действует
                disabled={field.key === 'external' && !fields.has('io')}
                onChange={(event) => onField(field.key, event.target.checked)}
              />
              {field.header}
            </label>
          ))}
          <Button variant="text" onClick={onAll}>
            Все
          </Button>
        </>
      ) : null}
    </fieldset>
  )
}
