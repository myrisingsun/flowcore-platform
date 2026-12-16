import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessOwners } from '../src/api/processes'
import { json, mockApi, problem, renderApp, testUser } from './helpers'

/** Страница «Владельцы процессов» (спринт 48). Данные синтетические: «Синт-…». */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const owned = (number: string, name: string) => ({ number, name })

function ownersFixture(): ProcessOwners {
  return {
    import: { id: 1, file_name: 'synt-org.xlsx', structure_date: null },
    rows: [
      {
        department: 'Синт-Департамент',
        block: 'Синт-Блок',
        position: 'Синт-Директор',
        owner_key: 'a',
        keys: ['a'],
        fio: 'Синт-Иванов И.И.',
        processes: [owned('1.2', 'Синт-Закупки'), owned('2', 'Синт-Продажи')],
      },
      {
        department: 'Синт-Департамент',
        block: 'Синт-Блок',
        position: 'Синт-Менеджер',
        owner_key: 'b',
        keys: ['b'],
        fio: null,
        processes: [owned('3', 'Синт-Учёт')],
      },
      {
        department: 'Синт-Департамент 2',
        block: 'Руководство департамента',
        position: 'Синт-Аналитик',
        owner_key: 'c',
        keys: ['c'],
        fio: 'Синт-Петров П.П.',
        processes: [owned('4', 'Синт-Анализ')],
      },
    ],
    unmatched: [{ owner: 'Синт-Эксперт', owner_key: null, processes: [owned('5', 'Синт-Архив')] }],
  }
}

function api(data: ProcessOwners | Response = ownersFixture()) {
  return mockApi({
    'GET /auth/me': () => json(testUser('viewer')),
    'GET /processes/owners': () => (data instanceof Response ? data.clone() : json(data)),
  })
}

const table = async () => (await screen.findAllByRole('table'))[0]
const unmatchedTable = async () => (await screen.findAllByRole('table'))[1]

describe('«Владельцы процессов»', () => {
  it('two employees on one position share an owner_key without key warnings', async () => {
    const data = ownersFixture()
    data.rows = [
      { ...data.rows[0], fio: 'Синт-Сидоров С.С.' },
      { ...data.rows[0], fio: 'Синт-Кузнецов К.К.', processes: [owned('7', 'Синт-Контроль')] },
    ]
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    api(data)
    renderApp('/developer/process-owners')
    const t = within(await table())
    expect(t.getByText('Синт-Сидоров С.С.')).toBeInTheDocument()
    expect(t.getByText('Синт-Кузнецов К.К.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Поиск по ФИО, должности или процессу'), 'кузнецов')
    expect(within(await table()).queryByText('Синт-Сидоров С.С.')).toBeNull()
    expect(error.mock.calls.flat().join(' ')).not.toContain('same key')
  })

  it('shows group titles and rows', async () => {
    api()
    renderApp('/developer/process-owners')
    const t = within(await table())
    expect(
      await screen.findByRole('heading', { name: 'Владельцы процессов', level: 2 }),
    ).toBeInTheDocument()
    // заголовок группы и столбец «Подразделение» строки
    expect(t.getAllByText('Синт-Департамент › Синт-Блок')).toHaveLength(3)
    expect(t.getAllByText('Синт-Департамент 2 › Руководство департамента')).toHaveLength(2)
    expect(t.getByText('Синт-Иванов И.И.')).toBeInTheDocument()
    expect(t.getByText('Синт-Директор')).toBeInTheDocument()
    expect(t.getByText('вакансия')).toBeInTheDocument()
  })

  it('group «department › block» is one header row across all columns', async () => {
    api()
    renderApp('/developer/process-owners')
    const t = await table()
    const headers = within(t).getAllByRole('columnheader')
    const group = within(t)
      .getAllByText('Синт-Департамент › Синт-Блок')
      .map((el) => el.closest('td') as HTMLTableCellElement)
      .find((td) => td.colSpan > 1)
    expect(group?.colSpan).toBe(headers.length)
    expect(group?.closest('tr')?.querySelectorAll('td')).toHaveLength(1)
    // строка сотрудника — обычные ячейки по столбцам
    const owner = within(t).getByText('Синт-Иванов И.И.').closest('tr') as HTMLElement
    expect(owner.querySelectorAll('td')).toHaveLength(headers.length)
  })

  it('unmatched section has its own heading', async () => {
    api()
    renderApp('/developer/process-owners')
    expect(
      await screen.findByRole('heading', { name: 'Не сопоставлены с оргструктурой', level: 3 }),
    ).toBeInTheDocument()
  })

  it('links a process to the map', async () => {
    api()
    renderApp('/developer/process-owners')
    const link = await screen.findByRole('link', { name: '1.2 Синт-Закупки' })
    expect(link).toHaveAttribute('href', '/developer/processes?process=1.2')
  })

  it('search narrows the table and keeps the address', async () => {
    api()
    renderApp('/developer/process-owners')
    const input = await screen.findByLabelText('Поиск по ФИО, должности или процессу')
    expect(input).toHaveAttribute('autocomplete', 'off')
    await userEvent.type(input, 'петров')
    const t = within(await table())
    expect(t.getByText('Синт-Петров П.П.')).toBeInTheDocument()
    expect(t.queryByText('Синт-Иванов И.И.')).toBeNull()
    expect(window.location.search).toBe('')
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('shows nothing found', async () => {
    api()
    renderApp('/developer/process-owners')
    await userEvent.type(
      await screen.findByLabelText('Поиск по ФИО, должности или процессу'),
      'яяя',
    )
    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument()
  })

  it('shows the unmatched group with its explanation', async () => {
    api()
    renderApp('/developer/process-owners')
    await table()
    expect(screen.getByText('Не сопоставлены с оргструктурой')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Владелец задан текстом или должности нет в последней загрузке оргструктуры. Назначьте должность в карточке процесса',
      ),
    ).toBeInTheDocument()
    const u = within(await unmatchedTable())
    expect(u.getByRole('columnheader', { name: 'Владелец' })).toBeInTheDocument()
    expect(u.getByRole('columnheader', { name: 'Процессы' })).toBeInTheDocument()
    expect(u.queryByRole('columnheader', { name: 'ФИО' })).toBeNull()
    expect(u.getByText('Синт-Эксперт')).toBeInTheDocument()
    expect(within(await table()).queryByText('Синт-Эксперт')).toBeNull()
  })

  it('shows the empty state without owners', async () => {
    api({ import: ownersFixture().import, rows: [], unmatched: [] })
    renderApp('/developer/process-owners')
    expect(
      await screen.findByText(
        'Владельцы процессов не назначены. Назначьте владельца в карточке процесса',
      ),
    ).toBeInTheDocument()
  })

  it('marks a missing org structure', async () => {
    api({ import: null, rows: [], unmatched: ownersFixture().unmatched })
    renderApp('/developer/process-owners')
    expect(
      await screen.findByText('Оргструктура не загружена — владельцы не сопоставлены'),
    ).toBeInTheDocument()
  })

  it('shows the summary with plurals', async () => {
    api()
    renderApp('/developer/process-owners')
    // 2 сотрудника (вакансия не в счёт), процессы 1.2, 2, 3, 4, 5
    expect(await screen.findByText('2 сотрудника · 5 процессов')).toBeInTheDocument()
  })

  it('offers a retry on error', async () => {
    api(problem(500, 'Сервер недоступен'))
    renderApp('/developer/process-owners')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  })
})
