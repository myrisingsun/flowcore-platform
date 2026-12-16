import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Table, type Column } from '../src/components'
import { textLength } from '../src/components/cardLayout'

/**
 * Общие компоненты таблицы (спринт 50): строка-заголовок группы `groupHeader` и длина значения
 * поля карточки `textLength`. Данные — синтетика «Синт-…».
 */

describe('textLength — длина значения поля карточки', () => {
  it('строки, числа и элементы', () => {
    expect(textLength('Синт-текст')).toBe(10)
    expect(textLength(42)).toBe(2)
    expect(textLength(<b>Синт-текст</b>)).toBe(10)
    expect(textLength(null)).toBe(0)
  })

  it('списки: массив элементов с массивом детей — суммарная длина (поле во всю ширину)', () => {
    const list = (
      <ul>
        {['Синт-А', 'Синт-Б'].map((n) => (
          <li key={n}>
            {1} {n}
          </li>
        ))}
      </ul>
    )
    expect(textLength(list)).toBe(16)
  })
})

type Row = { kind: 'group'; title: string } | { kind: 'item'; name: string; value: string }

const ROWS: Row[] = [
  { kind: 'group', title: 'Синт-Группа' },
  { kind: 'item', name: 'Синт-Первый', value: '1' },
  { kind: 'item', name: 'Синт-Второй', value: '2' },
]

const COLUMNS: Column<Row>[] = [
  { key: 'name', header: 'Название', render: (r) => (r.kind === 'item' ? r.name : null) },
  { key: 'value', header: 'Значение', render: (r) => (r.kind === 'item' ? r.value : null) },
]

const rowKey = (r: Row) => (r.kind === 'group' ? `g:${r.title}` : r.name)

describe('Table · groupHeader', () => {
  it('группа — одна ячейка на все столбцы, остальные строки — по столбцам', () => {
    render(
      <Table<Row>
        label="Синт-таблица"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={rowKey}
        groupHeader={(r) => (r.kind === 'group' ? r.title : undefined)}
      />,
    )
    const rows = within(screen.getByRole('table', { name: 'Синт-таблица' })).getAllByRole('row')
    const group = rows[1].querySelectorAll('td')
    expect(group).toHaveLength(1)
    expect(group[0]).toHaveAttribute('colspan', '2')
    expect(group[0]).toHaveTextContent('Синт-Группа')
    expect(rows[2].querySelectorAll('td')).toHaveLength(2)
  })

  it('без groupHeader — все строки по столбцам', () => {
    render(<Table<Row> label="Синт-таблица" columns={COLUMNS} rows={ROWS} rowKey={rowKey} />)
    const rows = within(screen.getByRole('table', { name: 'Синт-таблица' })).getAllByRole('row')
    expect(rows.slice(1).map((r) => r.querySelectorAll('td').length)).toEqual([2, 2, 2])
  })
})
