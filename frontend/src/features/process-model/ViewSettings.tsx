import { useId } from 'react'
import { Button } from '../../components'
import styles from './ProcessModel.module.css'
import { VIEW_TOGGLES, type ViewFieldKey } from './viewFields'

const VIEWS = [
  { label: 'Сжатый', value: false, hint: 'Код, название и владелец' },
  { label: 'Расширенный', value: true, hint: 'Код, название и отмеченное ниже' },
]

/**
 * Окно «Вид» — «Показывать на схеме» (спринты 44 и 55): вид узла «Сжатый» / «Расширенный» и
 * галочки сведений. В сжатом виде из галочек действует только «Контрольные точки» — остальных нет:
 * узел — код, название и владелец. Выбор хранится в учётной записи — только коды полей.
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
  const toggles = expanded ? VIEW_TOGGLES : VIEW_TOGGLES.filter((f) => f.key === 'points')
  return (
    <fieldset className={styles.settings}>
      <legend className="visually-hidden">Показывать на схеме</legend>
      <div className={styles.fields} role="radiogroup" aria-labelledby={`${group}-view`}>
        <span id={`${group}-view`} className="label">
          Вид процесса на схеме
        </span>
        {VIEWS.map((item) => (
          <label key={item.label} className={styles.option}>
            <input
              type="radio"
              name={`${group}-view`}
              aria-label={item.label}
              aria-describedby={`${group}-${item.value}`}
              checked={expanded === item.value}
              onChange={() => onField('expanded', item.value)}
            />
            <span className={styles.optionText}>
              {item.label}
              <span id={`${group}-${item.value}`} className={styles.ioSide}>
                {item.hint}
              </span>
            </span>
          </label>
        ))}
      </div>
      <div className={styles.fields}>
        <span className={styles.fieldsHead}>
          <span className="label">Показывать на схеме</span>
          {expanded ? (
            <Button variant="text" className={styles.pointButton} onClick={onAll}>
              Все
            </Button>
          ) : null}
        </span>
        {toggles.map((field) => (
          <label key={field.key} className={styles.option}>
            <input
              type="checkbox"
              aria-label={field.header}
              aria-describedby={field.key === 'external' ? `${group}-external` : undefined}
              checked={fields.has(field.key)}
              // «Внешние стороны» — строки разделов «Входы» и «Выходы»: без них не действует
              disabled={field.key === 'external' && !fields.has('io')}
              onChange={(event) => onField(field.key, event.target.checked)}
            />
            <span className={styles.optionText}>
              {field.header}
              {field.key === 'external' ? (
                <span id={`${group}-external`} className={styles.ioSide}>
                  Вместе с «Входы и выходы»
                </span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
