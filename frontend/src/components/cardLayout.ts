import { isValidElement, type ReactNode } from 'react'
import type { ColumnMeta } from './columnPrefs'

/**
 * Модель карточки строки таблицы на телефоне (`ResponsiveTable`, `CardList`): типы и чистые
 * функции разбора колонок.
 */

/** Колонка — та же форма, что у `Column` таблицы дизайн-кода. */
export interface CardColumn<T> extends ColumnMeta {
  key: string
  header: string
  render: (row: T) => ReactNode
  numeric?: boolean
  className?: string
}

/**
 * Раскладка карточки:
 * - `title` — ключи колонок заголовка (код, название; без подписей) или функция заголовка
 *   (тогда колонки заголовка убираются через `omit`); по умолчанию — первая колонка с подписью;
 * - `summary` — поля, видимые всегда; остальные колонки с подписью — под «Подробнее»;
 *   по умолчанию — три колонки после заголовка. `'all'` — все поля сразу, без «Подробнее»:
 *   компактная сетка, пустые значения и прочерки не показываются, длинный текст — во всю ширину;
 * - `lead` — колонка слева от заголовка (чекбокс); `omit` — колонки, которых в карточке нет.
 * Колонки без подписи (кнопки строки) — внизу карточки.
 */
export interface CardLayout<T> {
  title?: string[] | ((row: T) => ReactNode)
  summary?: string[] | 'all'
  lead?: string
  omit?: string[]
}

/** Выбор карточек для массовых операций — чекбокс на карточке. */
export interface CardSelection<T> {
  isSelected: (row: T) => boolean
  onToggle: (row: T) => void
  label: (row: T) => string
  isDisabled?: (row: T) => boolean
}

export interface CardParts<T> {
  lead: CardColumn<T> | undefined
  /** Заголовок: колонки или функция */
  title: CardColumn<T>[] | ((row: T) => ReactNode)
  summary: CardColumn<T>[]
  details: CardColumn<T>[]
  actions: CardColumn<T>[]
  /** Все поля сразу (`summary: 'all'`) */
  full: boolean
}

/** Разбор колонок по частям карточки. */
export function cardParts<T>(columns: CardColumn<T>[], layout: CardLayout<T> = {}): CardParts<T> {
  const omit = layout.omit ?? []
  const lead = layout.lead ? columns.find((c) => c.key === layout.lead) : undefined
  const rest = columns.filter((c) => c !== lead && !omit.includes(c.key))
  const labelled = rest.filter((c) => c.header)
  const titleFn = typeof layout.title === 'function' ? layout.title : null
  const titleKeys = titleFn
    ? []
    : ((layout.title as string[] | undefined) ?? labelled.slice(0, 1).map((c) => c.key))
  const pick = (keys: string[]) =>
    keys.flatMap((key) => rest.filter((c) => c.key === key).slice(0, 1))
  const actions = rest.filter((c) => !c.header && !titleKeys.includes(c.key))
  const afterTitle = labelled.filter((c) => !titleKeys.includes(c.key))
  if (layout.summary === 'all')
    return {
      lead,
      title: titleFn ?? pick(titleKeys),
      summary: afterTitle,
      details: [],
      actions,
      full: true,
    }
  const summaryKeys = layout.summary ?? afterTitle.slice(0, 3).map((c) => c.key)
  return {
    lead,
    title: titleFn ?? pick(titleKeys),
    summary: pick(summaryKeys),
    details: afterTitle.filter((c) => !summaryKeys.includes(c.key)),
    actions: actions.filter((c) => !summaryKeys.includes(c.key)),
    full: false,
  }
}

/** Пустое значение (в том числе прочерк «—») — в полной карточке не показывается. */
export const blankValue = (value: ReactNode) =>
  value === null || value === undefined || value === false || value === '' || value === '—'

/** Длина текста значения (для полей во всю ширину карточки). */
export const textLength = (value: ReactNode): number =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).length
    : Array.isArray(value)
      ? value.reduce((sum: number, item: ReactNode) => sum + textLength(item), 0)
      : isValidElement<{ children?: ReactNode }>(value)
        ? textLength(value.props.children)
        : 0
