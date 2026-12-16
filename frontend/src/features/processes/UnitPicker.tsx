import { useId } from 'react'
import { Select } from '../../components'
import type { SelectOption, SelectOptionGroup } from '../../components/Select'
import type { TreeBusinessUnit } from '../../api/reference'
import styles from './Processes.module.css'

const TEXT = '__text__'
const NOT_IN_DIRECTORY = 'Нет в справочнике — выберите из списка'
const OTHER_BUSINESS_UNIT = 'Подразделение из другого бизнес-юнита — выберите из списка'

/** Значение пункта подразделения: id бизнес-юнита и подразделения — одноимённые не путаются. */
const unitValue = (bu: TreeBusinessUnit, sub: { id: number }) => `${bu.business_unit.id}:${sub.id}`

/** `aria-describedby` поля: подсказка и ошибка (id ошибки задаёт `Select`: `<id>-error`). */
const describedBy = (id: string, error: string | undefined, hint: boolean) => {
  const ids = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean)
  return ids.length > 0 ? ids.join(' ') : undefined
}

/**
 * Бизнес-юнит и ответственное подразделение процесса — выбор из справочника расчёта.
 * В процессе хранится текст; значение вне справочника (из Excel) остаётся выбранным
 * дополнительным пунктом с пояснением, пока пользователь не выберет другое.
 */
export function UnitPicker({
  tree,
  businessUnit,
  responsibleUnit,
  labels,
  errors,
  onChange,
}: {
  tree: TreeBusinessUnit[]
  businessUnit: string
  responsibleUnit: string
  labels: { businessUnit: string; responsibleUnit: string }
  errors: { businessUnit?: string; responsibleUnit?: string }
  onChange: (next: { business_unit?: string; responsible_unit?: string }) => void
}) {
  const buId = useId()
  const unitId = useId()
  const bu = businessUnit.trim()
  const unit = responsibleUnit.trim()
  const chosenBu = tree.find((b) => b.business_unit.name === bu)

  const buKnown = bu === '' || chosenBu !== undefined
  const buOptions: SelectOption[] = [
    { value: '', label: 'Не указан' },
    ...tree.map((b) => ({ value: b.business_unit.name, label: b.business_unit.name })),
    ...(buKnown ? [] : [{ value: TEXT, label: bu }]),
  ]

  // подразделение: при выбранном бизнес-юните — только его ветка
  const branches = chosenBu ? [chosenBu] : tree
  const selected = unit
    ? branches.flatMap((b) =>
        b.subdivisions.filter((s) => s.name === unit).map((s) => unitValue(b, s)),
      )[0]
    : ''
  const unitKnown = unit === '' || selected !== undefined
  // текст есть в справочнике, но в ветке другого бизнес-юнита — подсказка точнее «нет в справочнике»
  const unitElsewhere = !unitKnown && tree.some((b) => b.subdivisions.some((s) => s.name === unit))
  const groups: SelectOptionGroup[] = branches.map((b) => ({
    label: b.business_unit.name,
    options: b.subdivisions.map((s) => ({ value: unitValue(b, s), label: s.name })),
  }))

  const pickBu = (value: string) => {
    if (value === TEXT) return
    const next = tree.find((b) => b.business_unit.name === value)
    // сбрасывается только подразделение из справочника, но другой ветки; текст вне справочника
    // (из Excel) остаётся; «Отмена» вернёт черновик
    const keep = next?.subdivisions.some((s) => s.name === unit)
    const elsewhere = tree.some((b) => b.subdivisions.some((s) => s.name === unit))
    onChange({
      business_unit: value,
      ...(unit && elsewhere && !keep && value ? { responsible_unit: '' } : {}),
    })
  }
  const pickUnit = (value: string) => {
    if (value === TEXT) return
    if (value === '') return onChange({ responsible_unit: '' })
    for (const b of tree) {
      const sub = b.subdivisions.find((s) => unitValue(b, s) === value)
      if (sub) return onChange({ responsible_unit: sub.name, business_unit: b.business_unit.name })
    }
  }

  return (
    <>
      <div>
        <Select
          label={labels.businessUnit}
          options={buOptions}
          value={buKnown ? bu : TEXT}
          id={buId}
          error={errors.businessUnit}
          aria-describedby={describedBy(buId, errors.businessUnit, !buKnown)}
          onChange={(event) => pickBu(event.target.value)}
        />
        {buKnown ? null : (
          <span id={`${buId}-hint`} className={styles.roleNote}>
            {NOT_IN_DIRECTORY}
          </span>
        )}
      </div>
      <div>
        <Select
          label={labels.responsibleUnit}
          options={[
            { value: '', label: 'Не указано' },
            ...(unitKnown ? [] : [{ value: TEXT, label: unit }]),
          ]}
          groups={groups}
          value={unitKnown ? (selected ?? '') : TEXT}
          id={unitId}
          error={errors.responsibleUnit}
          aria-describedby={describedBy(unitId, errors.responsibleUnit, !unitKnown)}
          onChange={(event) => pickUnit(event.target.value)}
        />
        {unitKnown ? null : (
          <span id={`${unitId}-hint`} className={styles.roleNote}>
            {unitElsewhere ? OTHER_BUSINESS_UNIT : NOT_IN_DIRECTORY}
          </span>
        )}
      </div>
    </>
  )
}
