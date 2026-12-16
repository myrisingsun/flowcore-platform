const int = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const fte = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const plain = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 })

/** Шт. ед. — целые. */
export const fmtUnits = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : int.format(Number(value))

/** Прирост шт. ед. со знаком: +10, −2, 0. */
export function fmtDelta(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  const n = Number(value)
  return n > 0 ? `+${int.format(n)}` : int.format(n)
}

/** FTE — два знака, запятая. */
export const fmtFte = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : fte.format(Number(value))

export function fmtFteDelta(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  const n = Number(value)
  return n > 0 ? `+${fte.format(n)}` : fte.format(n)
}

/** Драйверы и нормативы — до трёх знаков. */
export const fmtNumber = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : plain.format(Number(value))

/** ISO-дата или дата-время → ДД.ММ.ГГГГ. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : iso
}
