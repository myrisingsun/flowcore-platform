import { z } from 'zod'
import type { LegalManagement, LegalPosition } from '../../api/legal'
import { ALL_LABEL, singleLabel, subdivisionLabel, type GenerateTarget } from '../jobs/model'

/** Юридические должности (спринт 29): подписи, форматы и общие правила полей. */

export const SOURCE_LABELS: Record<LegalPosition['source'], string> = {
  file: 'Файл связки',
  manual: 'Вручную',
}

/** Ставки: «1,5»; не заданы — прочерк. */
export const formatRate = (rate: number | null) =>
  rate === null ? '—' : rate.toLocaleString('ru-RU', { maximumFractionDigits: 2 })

/** «Департамент · блок» управленческой должности. */
export const placeOf = (m: Pick<LegalManagement, 'department' | 'block'>) =>
  [m.department, m.block].filter(Boolean).join(' · ')

/** Номера строк файла: «строка 7», «строки 5, 9». */
export const rowsText = (rows: number[]) =>
  `${rows.length === 1 ? 'строка' : 'строки'} ${rows.join(', ')}`

/** Собственная правка содержания ДИ (не «в ДИ есть содержание»: его может дать управленческая). */
export function contentEdits(p: Pick<LegalPosition, 'has_functions' | 'has_requirements'>) {
  const parts = [p.has_functions && 'функции', p.has_requirements && 'требования'].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : '—'
}

/** Отбор, выбранный в интерфейсе: юрлицо и подразделение (null — все; '' — без подразделения). */
export interface LegalFilter {
  legalEntity: string | null
  subdivision: string | null
}

/**
 * Отбор, применённый к штатному расписанию — один на страницу (из него же строится область
 * формирования ДИ). Значения точные, как в API; значения, которых в данных уже нет, — «все»;
 * подразделение действует только вместе с юрлицом.
 */
export interface LegalSelection {
  legalEntity: string | null
  /** Только при выбранном юрлице; '' — без подразделения */
  subdivision: string | null
  /** Варианты отбора: юрлица и подразделения выбранного юрлица (без юрлица — пусто) */
  entities: string[]
  subdivisions: string[]
  /** Отобранные должности */
  rows: LegalPosition[]
}

const byRu = (a: string, b: string) => a.localeCompare(b, 'ru')
const unique = (values: string[]) => [...new Set(values)].sort(byRu)

export function selectPositions(rows: LegalPosition[], filter: LegalFilter): LegalSelection {
  const entities = unique(rows.map((p) => p.legal_entity))
  const legalEntity =
    filter.legalEntity !== null && entities.includes(filter.legalEntity) ? filter.legalEntity : null
  if (legalEntity === null)
    return { legalEntity, subdivision: null, entities, subdivisions: [], rows }
  const inEntity = rows.filter((p) => p.legal_entity === legalEntity)
  const subdivisions = unique(inEntity.map((p) => p.subdivision))
  const subdivision =
    filter.subdivision !== null && subdivisions.includes(filter.subdivision)
      ? filter.subdivision
      : null
  return {
    legalEntity,
    subdivision,
    entities,
    subdivisions,
    rows: subdivision === null ? inEntity : inEntity.filter((p) => p.subdivision === subdivision),
  }
}

const activeCount = (rows: LegalPosition[]) => rows.filter((p) => p.is_active).length

/** Формирование ДИ одной должности (строка таблицы, карточка). */
export const singleTarget = (
  p: Pick<LegalPosition, 'id' | 'legal_entity' | 'subdivision' | 'name'>,
): GenerateTarget => ({ scope: { kind: 'single', id: p.id }, label: singleLabel(p), count: 1 })

/** Кнопка формирования по отбору: подпись кнопки и область. */
export interface FilterTarget extends GenerateTarget {
  button: string
}

/**
 * Области формирования ДИ со страницы: «Все ДИ» — все должности контура; по отбору — юрлицо
 * или подразделение юрлица ('' — без подразделения); без отбора — только «Все ДИ». Число —
 * активных должностей (неактивные не формируются).
 */
export function generateTargets(
  rows: LegalPosition[],
  selection: LegalSelection,
): { all: GenerateTarget; filtered: FilterTarget | null } {
  const all: GenerateTarget = { scope: { kind: 'all' }, label: ALL_LABEL, count: activeCount(rows) }
  const entity = selection.legalEntity
  if (entity === null) return { all, filtered: null }
  const count = activeCount(selection.rows)
  if (selection.subdivision === null)
    return {
      all,
      filtered: {
        button: 'ДИ юрлица',
        scope: { kind: 'legal_entity', legal_entity: entity },
        label: entity,
        count,
      },
    }
  return {
    all,
    filtered: {
      button: 'ДИ подразделения',
      scope: { kind: 'subdivision', legal_entity: entity, subdivision: selection.subdivision },
      label: subdivisionLabel(entity, selection.subdivision),
      count,
    },
  }
}

const tooLong = (max: number) => `Не длиннее ${max.toLocaleString('ru-RU')} символов`

/** Текст до max символов (лимиты API: названия — 300, содержание ДИ и разделы формы — 20 000). */
export const text = (max: number) => z.string().max(max, tooLong(max))
export const requiredText = (max: number, message: string) =>
  z.string().trim().min(1, message).max(max, tooLong(max))

/** Ставки: 0…99 999,99, до двух знаков после запятой; пусто — не заданы. */
export const rateField = z
  .string()
  .trim()
  .regex(/^(\d{1,5}([.,]\d{1,2})?)?$/, 'Число от 0 до 99 999,99, до двух знаков после запятой')

/** Значение поля ставок для API: строка с точкой (Decimal) или null. */
export const toRate = (raw: string) => (raw.trim() ? raw.trim().replace(',', '.') : null)

/** Ставки в поле ввода: «1,5». */
export const rateInput = (rate: number | null) =>
  rate === null ? '' : String(rate).replace('.', ',')

/** Пустой текст — null (снять правку). */
export const orNull = (value: string) => value.trim() || null
