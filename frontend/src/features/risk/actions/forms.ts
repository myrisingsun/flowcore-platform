import { z } from 'zod'
import type { RiskActionEffect } from '../../../api/riskActions'
import { parseRiskCodes } from '../matrix/model'
import { EFFECT_LABELS } from './model'

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Пустая строка или дата YYYY-MM-DD (поле type="date"). */
export const optionalDate = z.string().refine((raw) => raw === '' || DATE.test(raw), 'Укажите дату')
export const requiredDate = (message: string) => z.string().regex(DATE, message)

/** Бюджет в рублях: пусто или неотрицательное число с копейками («1 250 000,50»). */
export const budgetField = z
  .string()
  .refine(
    (raw) => raw.trim() === '' || /^\d+([.,]\d{1,2})?$/.test(raw.replace(/\s/g, '')),
    'Бюджет — число рублей, до двух знаков после запятой',
  )

/** «1 250 000,50» → '1250000.50'; пусто → null. */
export const budgetOut = (raw: string) => {
  const text = raw.replace(/\s/g, '').replace(',', '.')
  return text === '' ? null : text
}

/** Коды рисков текстом «R-01, R-02»: хотя бы один, все — в формате R-NN. */
export const riskCodesField = z.string().superRefine((raw, ctx) => {
  const { codes, invalid } = parseRiskCodes(raw)
  if (invalid.length > 0)
    ctx.addIssue({ code: 'custom', message: `Неверные коды: ${invalid.join(', ')} (нужно R-NN)` })
  else if (codes.length === 0)
    ctx.addIssue({ code: 'custom', message: 'Укажите хотя бы один риск' })
})

export const EFFECTS = ['', 'probability', 'consequence', 'both'] as const
export const effectOptions = EFFECTS.map((value) => ({
  value,
  label: value === '' ? 'Не указан' : EFFECT_LABELS[value],
}))

export const effectOut = (raw: string): RiskActionEffect | null =>
  raw === '' ? null : (raw as RiskActionEffect)

const name = z.string().trim().min(1, 'Укажите название').max(2000, 'Не длиннее 2 000 символов')
const text5000 = z.string().max(5000, 'Не длиннее 5 000 символов')

export const createSchema = z.object({
  name,
  risk_codes: riskCodesField,
  action_type_id: z.string(),
  effect: z.enum(EFFECTS),
  due_plan: optionalDate,
  budget: budgetField,
  escalation: z.boolean(),
  purpose: text5000,
})
export type CreateValues = z.infer<typeof createSchema>

/** Поля карточки мероприятия (ответственный, соисполнители и юрлица — отдельными окнами). */
export const cardSchema = z.object({
  name,
  risk_codes: riskCodesField,
  action_type_id: z.string(),
  effect: z.enum(EFFECTS),
  due_plan: optionalDate,
  due_fact: optionalDate,
  budget: budgetField,
  escalation: z.boolean(),
  purpose: text5000,
  result_comment: text5000,
})
export type CardValues = z.infer<typeof cardSchema>

export const reasonField = z
  .string()
  .trim()
  .min(1, 'Укажите причину')
  .max(2000, 'Не длиннее 2 000 символов')
