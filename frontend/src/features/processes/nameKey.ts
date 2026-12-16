/** Ключ сравнения названий записей справочников: пробелы схлопнуты, без учёта регистра. */
export function nameKey(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru')
}
