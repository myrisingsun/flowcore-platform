import { z } from 'zod'

/** Лимиты API методологии (RiskMethodology*In): размер тела PUT, длины строк, диапазоны. */
export const MAX_ITEMS = 100
export const NAME_MAX = 300
export const TEXT_MAX = 5000
export const NOTE_MAX = 2000
export const SORT_MAX = 10000
export const NORM_MAX = 100000

const tooLong = (max: number) => `Не длиннее ${max.toLocaleString('ru-RU')} символов`

/** Необязательный текст до max символов. */
export const text = (max = TEXT_MAX) => z.string().max(max, tooLong(max))

/** Обязательный текст до max символов. */
export const required = (message: string, max = NAME_MAX) =>
  z.string().trim().min(1, message).max(max, tooLong(max))

/** Список строк тела PUT — не больше MAX_ITEMS. */
export const list = <T extends z.ZodType>(item: T) =>
  z.array(item).max(MAX_ITEMS, `Не больше ${MAX_ITEMS} строк`)

const SORT_MESSAGE = `Порядок — целое число от 0 до ${SORT_MAX.toLocaleString('ru-RU')}`

/** Порядок 0…SORT_MAX; optional — пустое значение допустимо. */
export const sortField = (optional = false) =>
  z
    .string()
    .refine(
      (raw) =>
        (optional && raw.trim() === '') || (/^\s*\d+\s*$/.test(raw) && Number(raw) <= SORT_MAX),
      SORT_MESSAGE,
    )
