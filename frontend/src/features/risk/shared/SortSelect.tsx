import { Select } from '../../../components'
import type { SelectOption } from '../../../components/Select'

/** Сортировка списка карточек на телефоне — вместо клика по заголовку колонки. */
export function SortSelect({
  value,
  options,
  onChange,
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
}) {
  return (
    <Select
      label="Сортировка"
      options={options}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}
