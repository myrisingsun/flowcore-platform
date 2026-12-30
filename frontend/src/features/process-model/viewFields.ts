import type { ColumnMeta } from '../../components'
import type { StructureLevel } from './structure'

/**
 * «Показывать на схеме» (спринт 37, ADR-27): какие сведения выводятся в узлах схемы процессной
 * модели — на экране и в PDF. Выбор хранится в учётной записи
 * (`/me/ui-preferences/table:process-model.view`, механизм настройки столбцов, как «Поля на
 * карте»): в `hidden` — только ключи полей (у скрытых по умолчанию — включённые).
 */

export const VIEW_FIELDS_ID = 'process-model.view'

/**
 * `owner` — строка «Владелец: …» в узле; `io` — разделы «Входы» и «Выходы»; `external` —
 * включать в них связи с внешней стороной (без `io` ничего не меняет); `points` — маркеры
 * контрольных точек (спринт 38, ADR-28); `expanded` — расширенный вид узла (спринт 44): «в составе …»
 * и выбранные галочками сведения, иначе — сжатый (код, название, владелец).
 */
export type ViewFieldKey = 'owner' | 'io' | 'external' | 'points' | 'expanded'

export interface ViewField extends ColumnMeta {
  key: ViewFieldKey
}

/**
 * Переключатели в порядке панели. Поля спринта 37 по умолчанию выключены (вид схемы спринта 36),
 * «Контрольные точки» — включены: в сохранённом `hidden` ключ `points` значит «выключены», и
 * сохранённая до спринта 38 настройка (без `points`) показывает точки.
 */
export const VIEW_FIELDS: readonly ViewField[] = [
  // обязательных полей нет: первое поле можно выключить
  { key: 'owner', header: 'Владелец', required: false, defaultHidden: true },
  { key: 'io', header: 'Входы и выходы', defaultHidden: true },
  { key: 'external', header: 'Внешние стороны', defaultHidden: true },
  { key: 'points', header: 'Контрольные точки' },
  { key: 'expanded', header: 'Расширенный вид', defaultHidden: true },
]

/** Галочки расширенного вида: все поля, кроме самого переключателя вида. */
export const VIEW_TOGGLES: readonly ViewField[] = VIEW_FIELDS.filter((f) => f.key !== 'expanded')

/** Что стоит в строках сетки «Этапы и гейты» (спринт 60, ADR-48). */
export type GridCut = 'owners' | 'structure'

/**
 * Разрез и уровень сетки — в той же настройке, только кодами: `structure` — «По структуре»,
 * `direction` / `position` — «Раскрыть до»; кода нет — «По владельцам» и «Блок». К рисунку графа не
 * относятся: среди `VIEW_FIELDS` и галочек их нет.
 */
export const GRID_FIELDS = [
  { key: 'structure', header: 'По структуре', defaultHidden: true },
  { key: 'direction', header: 'Раскрыть до направления', defaultHidden: true },
  { key: 'position', header: 'Раскрыть до должности', defaultHidden: true },
] as const satisfies readonly ColumnMeta[]

/** Всё, что хранит настройка `VIEW_FIELDS_ID`. */
export const SAVED_FIELDS: readonly ColumnMeta[] = [...VIEW_FIELDS, ...GRID_FIELDS]

/** Разрез и уровень по включённым кодам; пришли оба уровня — «Должность». */
export function savedGridView(codes: ReadonlySet<string>): {
  cut: GridCut
  level: StructureLevel
} {
  return {
    cut: codes.has('structure') ? 'structure' : 'owners',
    level: codes.has('position') ? 'position' : codes.has('direction') ? 'direction' : 'block',
  }
}

/** Без переключателей: ни одно поле не включено (по умолчанию `buildModelLayout`). */
export const NO_VIEW_FIELDS: ReadonlySet<ViewFieldKey> = new Set()
