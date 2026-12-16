import type { Assessment, MaturityOverview } from '../../src/api/maturity'
import type { ProcessNode } from '../../src/api/processes'

/** Обезличенные данные зрелости: оценщики — учётные записи, без ФИО из оргструктуры. */

export const LEVELS = [
  { level: 0, name: 'Не выполняется' },
  { level: 1, name: 'Начальный' },
  { level: 2, name: 'Повторяемый' },
  { level: 3, name: 'Определённый' },
  { level: 4, name: 'Управляемый' },
  { level: 5, name: 'Оптимизируемый' },
]

/** Верхний уровень: процессы 1-го уровня из processTreeFixture. */
export function topOverview(): MaturityOverview {
  return {
    parent: null,
    axes: [
      {
        number: '1.1',
        name: 'Стратегическое управление',
        map_code: 'А.1',
        own_level: 3,
        avg: 2.5,
        assessed: 2,
        total: 2,
      },
      {
        number: '2.1',
        name: 'Девелопмент',
        map_code: 'Д.1',
        own_level: null,
        avg: null,
        assessed: 0,
        total: 2,
      },
      {
        number: '2.2',
        name: 'Строительство',
        map_code: 'Д.2–Д.6',
        own_level: 4,
        avg: 4,
        assessed: 1,
        total: 1,
      },
      {
        number: '3.1',
        name: 'Управление персоналом',
        map_code: 'Ш / Щ',
        own_level: 1,
        avg: 2,
        assessed: 1,
        total: 1,
      },
    ],
    overall: { avg: 2.75, assessed: 4, total: 6 },
  }
}

/** Проваливание в 2.1: один подпроцесс — столбчатый вид вместо паутинки. */
export function devOverview(): MaturityOverview {
  return {
    parent: { number: '2.1', name: 'Девелопмент' },
    axes: [
      {
        number: '2.1.1',
        name: 'Поиск земельных участков',
        map_code: 'Д.1.1',
        own_level: null,
        avg: null,
        assessed: 0,
        total: 1,
      },
    ],
    overall: { avg: null, assessed: 0, total: 2 },
  }
}

export function historyFixture(number = '2.2.1'): Assessment[] {
  return [
    {
      number,
      level: 1,
      level_name: 'Начальный',
      comment: 'Первичная оценка',
      assessed_by: 'hr.specialist',
      assessed_at: '2026-09-01T10:00:00+03:00',
    },
    {
      number,
      level: 3,
      level_name: 'Определённый',
      comment: 'Регламент утверждён',
      assessed_by: 'hr.lead',
      assessed_at: '2026-09-20T15:30:00+03:00',
    },
  ]
}

/** Дерево с уровнями зрелости: поле maturity_level (0–5 или null) у каждого процесса. */
export function withLevels(tree: ProcessNode[], levels: Record<string, number>): ProcessNode[] {
  const walk = (nodes: ProcessNode[]): ProcessNode[] =>
    nodes.map((p) => ({
      ...p,
      maturity_level: levels[p.number] ?? null,
      children: walk(p.children),
    }))
  return walk(tree)
}
