import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Flow, Output } from '../src/api/processModel'
import { processIo } from '../src/features/processes/outputs'
import { flow, output, processTreeFixture } from './fixtures/processes'
import { json, mockApi, problem, renderApp, testUser } from './helpers'

/**
 * Перечень процессов: столбцы «Входы» и «Выходы» (спринт 50) — из `GET /process-model`, до трёх
 * названий и «ещё N», связи без содержания — числом. Тексты — только синтетика «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

const PARTY = 'Синт-Подрядчик'

/** У 2.2.1 — пять входов (один без содержания), у 2.1.1 — выходы и передачи без выхода. */
function flowsFixture(): Flow[] {
  return [
    flow(1, 'Синт-план участка', { output_id: 11, source_number: '2.1.1', target_number: '2.2.1' }),
    flow(2, 'Синт-акт работ', { source_text: PARTY, target_number: '2.2.1' }),
    flow(3, '', { source_text: PARTY, target_number: '2.2.1' }),
    flow(4, 'Синт-журнал', { source_number: '4.7', source_missing: true, target_number: '2.2.1' }),
    flow(5, '', { source_number: '2.1', target_number: '2.2.1' }),
    flow(6, 'Синт-заключение', { output_id: 12, source_number: '2.1.1', target_number: '2.2' }),
    // передачи без выхода справочника: внешней стороне без названия и процессу без названия
    flow(7, '', { source_number: '2.1.1', target_text: 'Синт-Банк' }),
    flow(8, '', { source_number: '2.1.1', target_number: '2.2.1' }),
  ]
}

function outputsFixture(): Output[] {
  return [
    output(12, '2.1.1', 'Синт-заключение', 1),
    output(11, '2.1.1', 'Синт-план участка', 2),
    output(13, '2.1.1', 'Синт-отчёт без получателей', 3),
  ]
}

describe('processIo — входы и выходы процесса для перечня', () => {
  it('входы: названия по порядку, «от стороны» без названия, без содержания — числом', () => {
    const io = processIo(flowsFixture(), outputsFixture()).get('2.2.1')
    expect(io?.inputs).toEqual({
      names: ['Синт-план участка', 'Синт-акт работ', `от ${PARTY}`, 'Синт-журнал'],
      blank: 2,
    })
    expect(io?.outputs).toEqual({ names: [], blank: 0 })
  })

  it('выходы: справочник по sort (и неиспользуемые), затем передачи без выхода', () => {
    const io = processIo(flowsFixture(), outputsFixture()).get('2.1.1')
    expect(io?.outputs).toEqual({
      names: ['Синт-заключение', 'Синт-план участка', 'Синт-отчёт без получателей', 'Синт-Банк'],
      blank: 1,
    })
    // выход, переданный двум получателям, — одной строкой
    expect(io?.outputs.names.filter((n) => n === 'Синт-план участка')).toHaveLength(1)
  })

  it('процесса без связей в карте нет', () => {
    expect(processIo(flowsFixture(), outputsFixture()).has('1.1.1')).toBe(false)
  })
})

const LIST_PREFS = 'GET /me/ui-preferences?prefix=table:'

function handlers(model: () => Response) {
  return {
    'GET /auth/me': () => json(testUser('viewer')),
    'GET /processes/tree': () => json(processTreeFixture()),
    [LIST_PREFS]: () => json([]),
    'GET /process-model': model,
  }
}

const modelOk = () =>
  json({ flows: flowsFixture(), outputs: outputsFixture(), artifacts: [], parties: [] })

const table = () => screen.findByRole('table', { name: 'Перечень бизнес-процессов' })

/** Ячейка строки процесса по заголовку столбца. */
function cell(t: HTMLElement, name: string, header: string): HTMLElement {
  const headers = within(t)
    .getAllByRole('columnheader')
    .map((th) => th.textContent)
  const row = within(t).getAllByText(name)[0].closest('tr') as HTMLElement
  return row.querySelectorAll('td')[headers.indexOf(header)] as HTMLElement
}

describe('перечень: столбцы «Входы» и «Выходы»', () => {
  it('видны по умолчанию: до трёх названий, «ещё N», связи без содержания', async () => {
    mockApi(handlers(modelOk))
    renderApp('/developer/processes')
    const t = await table()
    const headers = within(t)
      .getAllByRole('columnheader')
      .map((th) => th.textContent)
    expect(headers).toHaveLength(15)
    expect(
      headers.slice(headers.indexOf('Методолог') + 1, headers.indexOf('Методолог') + 3),
    ).toEqual(['Входы', 'Выходы'])

    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    const inputs = cell(t, 'Технический надзор', 'Входы')
    await waitFor(() => expect(within(inputs).getByText('Синт-план участка')).toBeInTheDocument())
    expect(
      within(inputs)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Синт-план участка',
      'Синт-акт работ',
      `от ${PARTY}`,
      'ещё 1',
      'Связи без содержания: 2',
    ])
    expect(within(cell(t, 'Технический надзор', 'Выходы')).getByText('—')).toBeInTheDocument()

    const outputs = cell(t, 'Поиск земельных участков', 'Выходы')
    expect(
      within(outputs)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Синт-заключение',
      'Синт-план участка',
      'Синт-отчёт без получателей',
      'ещё 1',
      'Связи без содержания: 1',
    ])
    // тексты связей — только на странице: не в адресе и не в хранилищах браузера
    expect(window.location.href).not.toContain(encodeURIComponent(PARTY))
    const stored = Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`)
    expect(stored.join('|')).not.toContain('Синт-')
    expect(Object.keys(sessionStorage)).toHaveLength(0)
  })

  it('«Столбцы»: входы и выходы настраиваются; скрыты оба — модель не запрашивается', async () => {
    const fetchMock = mockApi({
      ...handlers(modelOk),
      [LIST_PREFS]: () =>
        json([
          {
            key: 'table:processes.list',
            value: { hidden: ['inputs', 'outputs'], widths: {} },
            updated_at: '2026-12-13T10:00:00Z',
          },
        ]),
      'PUT /me/ui-preferences/table:processes.list': (init?: RequestInit) =>
        json({
          key: 'table:processes.list',
          value: JSON.parse(String(init?.body)) as unknown,
          updated_at: '2026-12-13T10:00:00Z',
        }),
    })
    renderApp('/developer/processes')
    const t = await table()
    await waitFor(() => expect(within(t).queryByRole('columnheader', { name: 'Входы' })).toBeNull())
    const modelCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/process-model')).length
    expect(modelCalls()).toBe(0)

    await userEvent.click(screen.getByRole('button', { name: /^Столбцы/ }))
    const panel = screen.getByRole('dialog', { name: 'Столбцы' })
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Выходы' }))
    expect(within(t).getByRole('columnheader', { name: 'Выходы' })).toBeInTheDocument()
    await waitFor(() => expect(modelCalls()).toBe(1))
  })

  it('ошибка загрузки модели — сообщение над таблицей, перечень на месте', async () => {
    mockApi(handlers(() => problem(500, 'Сервис недоступен')))
    renderApp('/developer/processes')
    const t = await table()
    expect(await screen.findByText(/^Входы и выходы не загружены/)).toBeInTheDocument()
    expect(within(t).getByText('Девелопмент')).toBeInTheDocument()
  })
})
