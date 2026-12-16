import type { ProcessOwnerRow, ProcessOwners, ProcessOwnerUnmatched } from '../../api/processes'

/** Группа строк «Департамент › Блок» в порядке ответа сервера. */
export interface OwnerGroup {
  title: string
  rows: ProcessOwnerRow[]
}

const norm = (text: string) => text.toLowerCase().replaceAll('ё', 'е')

type Owned = { number: string; name: string }

const byProcess = (processes: Owned[], needle: string) =>
  processes.some((p) => norm(p.number).includes(needle) || norm(p.name).includes(needle))

function matchRow(row: ProcessOwnerRow, needle: string): boolean {
  return (
    (row.fio !== null && norm(row.fio).includes(needle)) ||
    norm(row.position).includes(needle) ||
    byProcess(row.processes, needle)
  )
}

/**
 * Группы по (департамент, блок) в порядке ответа; поиск — по ФИО, должности, номеру и названию
 * процесса без учёта регистра и «ё». Совпавшая строка показывается целиком. Пустые группы скрыты.
 */
export function filterOwners(data: ProcessOwners, query: string): OwnerGroup[] {
  const needle = norm(query.trim())
  const groups: OwnerGroup[] = []
  for (const row of data.rows) {
    if (needle && !matchRow(row, needle)) continue
    const title = `${row.department} › ${row.block}`
    const last = groups[groups.length - 1]
    if (last && last.title === title) last.rows.push(row)
    else groups.push({ title, rows: [row] })
  }
  return groups
}

/** «Не сопоставлены»: по тексту владельца и по процессу. */
export function filterUnmatched(
  items: ProcessOwnerUnmatched[],
  query: string,
): ProcessOwnerUnmatched[] {
  const needle = norm(query.trim())
  if (!needle) return items
  return items.filter(
    (item) => norm(item.owner).includes(needle) || byProcess(item.processes, needle),
  )
}

/** Сотрудники (разные ФИО, вакансии не в счёт) и процессы (разные номера в строках и в «Не сопоставлены»). */
export function ownerSummary(data: ProcessOwners): { people: number; processes: number } {
  const people = new Set<string>()
  const numbers = new Set<string>()
  for (const row of data.rows) {
    if (row.fio !== null) people.add(row.fio)
    for (const p of row.processes) numbers.add(p.number)
  }
  for (const item of data.unmatched) for (const p of item.processes) numbers.add(p.number)
  return { people: people.size, processes: numbers.size }
}
