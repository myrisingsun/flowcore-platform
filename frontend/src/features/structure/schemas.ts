import { z } from 'zod'
import type { PositionPatch } from '../../api/reference'

const INT_ERROR = 'Целое число не меньше 0'
const NORM_ERROR = 'Норматив должен быть больше 0'

/** Число из поля ввода: допускаем запятую как десятичный разделитель. */
export function parseNumber(raw: string): number {
  return Number(raw.trim().replace(',', '.'))
}

const isPositive = (raw: string) => {
  const value = parseNumber(raw)
  return raw.trim() !== '' && Number.isFinite(value) && value > 0
}
const isNonNegInt = (raw: string) => /^\d+$/.test(raw.trim())

export const positionFormSchema = z
  .object({
    calc_type: z.enum(['fixed', 'driver']),
    driver_code: z.string(),
    norm_input: z.string(),
    norm_source: z.string(),
    base_min: z.string(),
  })
  .superRefine((values, ctx) => {
    if (!isNonNegInt(values.base_min)) {
      ctx.addIssue({ code: 'custom', path: ['base_min'], message: INT_ERROR })
    }
    if (values.calc_type === 'driver') {
      if (!values.driver_code) {
        ctx.addIssue({ code: 'custom', path: ['driver_code'], message: 'Выберите драйвер' })
      }
      if (!isPositive(values.norm_input)) {
        ctx.addIssue({ code: 'custom', path: ['norm_input'], message: NORM_ERROR })
      }
    }
  })

export type PositionFormValues = z.infer<typeof positionFormSchema>

/** При типе «Фиксированная» драйвер и норматив сервер игнорирует — не отправляем. */
export function toPositionPatch(values: PositionFormValues): PositionPatch {
  const base_min = Number(values.base_min.trim())
  if (values.calc_type === 'fixed') return { calc_type: 'fixed', base_min }
  return {
    calc_type: 'driver',
    driver_code: values.driver_code,
    norm_input: parseNumber(values.norm_input),
    norm_source: values.norm_source.trim() || null,
    base_min,
  }
}

export const requirementsNoteSchema = z.object({ requirements_note: z.string() })

export type RequirementsNoteValues = z.infer<typeof requirementsNoteSchema>

export const bulkFormSchema = z
  .object({
    is_active: z.enum(['', 'yes', 'no']),
    calc_type: z.enum(['', 'fixed', 'driver']),
    driver_code: z.string(),
    norm_input: z.string(),
    norm_source: z.string(),
    base_min: z.string(),
  })
  .superRefine((values, ctx) => {
    if (values.norm_input.trim() !== '' && !isPositive(values.norm_input)) {
      ctx.addIssue({ code: 'custom', path: ['norm_input'], message: NORM_ERROR })
    }
    if (values.base_min.trim() !== '' && !isNonNegInt(values.base_min)) {
      ctx.addIssue({ code: 'custom', path: ['base_min'], message: INT_ERROR })
    }
    const empty = Object.values(values).every((value) => value.trim() === '')
    if (empty) {
      ctx.addIssue({ code: 'custom', path: ['calc_type'], message: 'Укажите хотя бы одно поле' })
    }
  })

export type BulkFormValues = z.infer<typeof bulkFormSchema>

/** Пустые поля — «не менять», в запрос не попадают. */
export function toBulkFields(values: BulkFormValues): PositionPatch {
  const fields: PositionPatch = {}
  if (values.is_active) fields.is_active = values.is_active === 'yes'
  if (values.calc_type) fields.calc_type = values.calc_type
  if (values.driver_code) fields.driver_code = values.driver_code
  if (values.norm_input.trim() !== '') fields.norm_input = parseNumber(values.norm_input)
  if (values.norm_source.trim() !== '') fields.norm_source = values.norm_source.trim()
  if (values.base_min.trim() !== '') fields.base_min = Number(values.base_min.trim())
  return fields
}
