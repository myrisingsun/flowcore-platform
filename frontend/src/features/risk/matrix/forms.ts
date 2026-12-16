import { z } from 'zod'
import type { RiskAssessmentIn } from '../../../api/riskMatrix'

/** Поля оценки (FR-R-04) — одинаковые в создании риска и переоценке. */
export const assessmentShape = {
  consequence_types: z.array(z.string()).min(1, 'Отметьте хотя бы один тип последствий'),
  level: z.string().regex(/^[1-5]$/, 'Выберите уровень последствий'),
  probability_code: z.string().regex(/^[A-E]$/, 'Выберите вероятность'),
  justification: z
    .string()
    .trim()
    .min(1, 'Укажите обоснование оценки')
    .max(5000, 'Не длиннее 5 000 символов'),
}

export const assessmentSchema = z.object(assessmentShape)
export type AssessmentValues = z.infer<typeof assessmentSchema>

export const EMPTY_ASSESSMENT: AssessmentValues = {
  consequence_types: [],
  level: '',
  probability_code: '',
  justification: '',
}

export const toAssessmentIn = (values: AssessmentValues): RiskAssessmentIn => ({
  consequence_types: values.consequence_types,
  level: Number(values.level),
  probability_code: values.probability_code,
  justification: values.justification.trim(),
})

/** Заседание комитета: дата обязательна; участники — должности и органы, без ФИО. */
export const meetingSchema = z.object({
  meeting_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Укажите дату заседания'),
  protocol_ref: z.string().max(500, 'Не длиннее 500 символов'),
  participants: z.string().max(2000, 'Не длиннее 2 000 символов'),
})
export type MeetingValues = z.infer<typeof meetingSchema>

/** Сегодня в локальной зоне: YYYY-MM-DD. */
export const todayIso = () => {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Ручной снимок: дата не позже сегодняшней (снимок фиксирует уже наступившее состояние). */
export const snapshotSchema = z.object({
  snapshot_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Укажите дату снимка')
    .refine((raw) => raw <= todayIso(), 'Дата снимка — не позже сегодняшней'),
})
export type SnapshotValues = z.infer<typeof snapshotSchema>
