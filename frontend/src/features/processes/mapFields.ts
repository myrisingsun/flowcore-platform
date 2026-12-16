import type { ColumnMeta } from '../../components'

/**
 * «Поля на карте» (спринт 33): какие строки подробностей показывают карточки карты — на экране
 * и в PDF. Выбор хранится в учётной записи (`/me/ui-preferences/table:processes.map`, механизм
 * настройки столбцов): в `hidden` — только ключи полей.
 */

export const MAP_FIELDS_ID = 'processes.map'

export type MapFieldKey =
  | 'maturity'
  | 'it'
  | 'owner'
  | 'manager'
  | 'methodologist'
  | 'responsible_unit'
  | 'business_unit'
  | 'it_systems'
  | 'duration'
  | 'trigger'
  | 'risks'

export interface MapField extends ColumnMeta {
  key: MapFieldKey
}

/**
 * Поля в порядке строк карточки; по умолчанию видны все (пустые значения не выводятся).
 * Подпись текстового поля — она же подпись строки на карте («Владелец: …»).
 */
export const MAP_FIELDS: readonly MapField[] = [
  // обязательных полей нет: первое поле можно скрыть
  { key: 'maturity', header: 'Зрелость', required: false },
  { key: 'it', header: 'ИТ-зрелость' },
  { key: 'owner', header: 'Владелец' },
  { key: 'manager', header: 'Менеджер' },
  { key: 'methodologist', header: 'Методолог' },
  { key: 'responsible_unit', header: 'Подразделение' },
  { key: 'business_unit', header: 'Бизнес-юнит' },
  { key: 'it_systems', header: 'ИТ-системы' },
  { key: 'duration', header: 'Срок' },
  { key: 'trigger', header: 'Триггер' },
  { key: 'risks', header: 'Риски' },
]

/** Без модуля рисков (контур Застройщика) поля «Риски» в списке нет. */
const WITHOUT_RISKS: readonly MapField[] = MAP_FIELDS.filter((f) => f.key !== 'risks')

export const mapFieldsOf = (riskEnabled: boolean): readonly MapField[] =>
  riskEnabled ? MAP_FIELDS : WITHOUT_RISKS

export const ALL_MAP_FIELDS: ReadonlySet<MapFieldKey> = new Set(MAP_FIELDS.map((f) => f.key))

export const MAP_FIELD_LABELS = Object.fromEntries(
  MAP_FIELDS.map((f) => [f.key, f.header]),
) as Record<MapFieldKey, string>
