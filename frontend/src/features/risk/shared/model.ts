import type { SelectOption } from '../../../components/Select'

/** Модель общих элементов реестров на телефоне: сортировка списком, счётчик фильтров. */

/** Варианты сортировки: поле по возрастанию и по убыванию (`field` / `-field`, как в адресе). */
export function sortOptions(fields: Array<[string, string]>): SelectOption[] {
  return fields.flatMap(([field, label]) => [
    { value: field, label: `${label} — по возрастанию` },
    { value: `-${field}`, label: `${label} — по убыванию` },
  ])
}

/** Число активных условий фильтра в адресе: ключи, кроме сортировки и страницы. */
export function activeFilters(params: URLSearchParams, extra = 0): number {
  const keys = new Set(
    [...params.entries()]
      .filter(([key, v]) => key !== 'sort' && key !== 'page' && v !== '')
      .map(([key]) => key),
  )
  return keys.size + extra
}
