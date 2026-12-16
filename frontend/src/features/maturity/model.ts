import type { MaturityAxis } from '../../api/maturity'

/** Значение оси на паутинке: среднее по оценённым подпроцессам, у листа — собственная оценка. */
export const axisValue = (axis: MaturityAxis): number | null => axis.avg ?? axis.own_level

/**
 * Предки процесса для хлебных крошек: `2.7.3` → [`2.7`]. Верхний уровень раздела — процессы
 * 1-го уровня (номер из двух сегментов), типы процессов (`2`) в путь не входят.
 */
export function ancestorsOf(parent: string): string[] {
  const parts = parent.split('.')
  const out: string[] = []
  for (let i = 2; i < parts.length; i += 1) out.push(parts.slice(0, i).join('.'))
  return out
}

export function maturityPdfFileName(parent: string | null): string {
  return `Зрелость_процессов${parent ? `_${parent}` : ''}.pdf`
}
