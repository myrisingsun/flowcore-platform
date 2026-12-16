import type { Driver } from '../../api/reference'

export function driverOptions(drivers: Driver[], emptyLabel: string) {
  return [
    { value: '', label: emptyLabel },
    ...drivers.map((d) => ({ value: d.code, label: `${d.code} — ${d.name}` })),
  ]
}
