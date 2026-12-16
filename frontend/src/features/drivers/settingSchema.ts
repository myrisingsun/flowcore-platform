import { z } from 'zod'
import { parseNumber } from '../structure/schemas'

/** G09 — доля, остальные параметры — числа не меньше 0. */
export function settingSchema(code: string) {
  const isShare = code === 'G09'
  const message = isShare ? 'Введите число от 0 до 1' : 'Введите число не меньше 0'
  return z.object({
    value: z.string().refine((raw) => {
      if (raw.trim() === '') return false
      const value = parseNumber(raw)
      return Number.isFinite(value) && value >= 0 && (!isShare || value <= 1)
    }, message),
  })
}
