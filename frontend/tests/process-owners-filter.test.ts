import { describe, expect, it } from 'vitest'
import type { ProcessOwnerRow, ProcessOwners } from '../src/api/processes'
import { filterOwners, filterUnmatched, ownerSummary } from '../src/features/process-owners/filter'

function row(
  department: string,
  block: string,
  position: string,
  fio: string | null,
  processes: [string, string][],
): ProcessOwnerRow {
  return {
    department,
    block,
    position,
    owner_key: `${department}|${block}|${position}`,
    keys: [`${department}|${block}|${position}`],
    fio,
    processes: processes.map(([number, name]) => ({ number, name })),
  }
}

const DATA: ProcessOwners = {
  import: null,
  rows: [
    row('Синт-Д1', 'Синт-Б1', 'Синт-Директор', 'Синт-Фёдоров А.А.', [
      ['1.2.3', 'Синт-Закупки'],
      ['2', 'Синт-Продажи'],
    ]),
    row('Синт-Д1', 'Синт-Б1', 'Синт-Менеджер', null, [['4', 'Синт-Учёт']]),
    row('Синт-Д2', 'Синт-Б2', 'Синт-Аналитик', 'Синт-Фёдоров А.А.', [['2', 'Синт-Продажи']]),
  ],
  unmatched: [
    { owner: 'Синт-Эксперт', owner_key: null, processes: [{ number: '2', name: 'Синт-Продажи' }] },
    {
      owner: 'Синт-Консультант',
      owner_key: null,
      processes: [{ number: '9', name: 'Синт-Архив' }],
    },
  ],
}

describe('filterOwners', () => {
  it('groups in response order', () => {
    const groups = filterOwners(DATA, '')
    expect(groups.map((g) => g.title)).toEqual(['Синт-Д1 › Синт-Б1', 'Синт-Д2 › Синт-Б2'])
    expect(groups[0].rows).toHaveLength(2)
  })

  it('matches fio, position, number, name', () => {
    const titles = (q: string) =>
      filterOwners(DATA, q).flatMap((g) => g.rows.map((r) => r.position))
    expect(titles('ФЕДОРОВ')).toEqual(['Синт-Директор', 'Синт-Аналитик'])
    expect(titles('менеджер')).toEqual(['Синт-Менеджер'])
    expect(titles('1.2')).toEqual(['Синт-Директор'])
    expect(titles('учёт')).toEqual(['Синт-Менеджер'])
    expect(titles('учет')).toEqual(['Синт-Менеджер'])
    // совпавшая строка остаётся целиком
    expect(filterOwners(DATA, 'закупки')[0].rows[0].processes).toHaveLength(2)
  })

  it('empty group hidden', () => {
    expect(filterOwners(DATA, 'аналитик').map((g) => g.title)).toEqual(['Синт-Д2 › Синт-Б2'])
    expect(filterOwners(DATA, 'нет такого')).toEqual([])
  })
})

describe('filterUnmatched', () => {
  it('unmatched filtered by owner text and process', () => {
    expect(filterUnmatched(DATA.unmatched, '')).toHaveLength(2)
    expect(filterUnmatched(DATA.unmatched, 'эксперт').map((i) => i.owner)).toEqual(['Синт-Эксперт'])
    expect(filterUnmatched(DATA.unmatched, 'архив').map((i) => i.owner)).toEqual([
      'Синт-Консультант',
    ])
    expect(filterUnmatched(DATA.unmatched, 'zzz')).toEqual([])
  })
})

describe('ownerSummary', () => {
  it('summary counts', () => {
    // ФИО на двух должностях — один человек; вакансия не в счёт;
    // процесс «2» есть в двух строках и в unmatched — один раз: 1.2.3, 2, 4, 9
    expect(ownerSummary(DATA)).toEqual({ people: 1, processes: 4 })
  })
})
