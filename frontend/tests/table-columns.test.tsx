import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal, ResponsiveTable, ToastProvider } from '../src/components'
import type { Column } from '../src/components/Table'
import type { TablePrefsValue, UiPreference } from '../src/api/uiPreferences'
import { ME_QUERY_KEY } from '../src/api/auth'
import { visibleColumns } from '../src/components/columnPrefs'
import { clearTablePrefs, prefsStore } from '../src/components/prefsStore'
import { json, mockApi, problem } from './helpers'

/** Настройка столбцов таблиц (спринт 25): видимость, ширина, сохранение в учётной записи. */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.removeAttribute('style')
})

interface Row {
  code: string
  name: string
  status: string
  owner: string
}

const ROWS: Row[] = [
  { code: 'R-01', name: 'Срыв сроков ввода объекта', status: 'Активен', owner: 'Отдел ТН' },
  { code: 'R-02', name: 'Рост стоимости материалов', status: 'Закрыт', owner: 'Снабжение' },
]

const COLUMNS: Column<Row>[] = [
  { key: 'code', header: 'Код', render: (row) => row.code, required: true },
  { key: 'name', header: 'Название', render: (row) => row.name, required: true },
  { key: 'status', header: 'Статус', render: (row) => row.status },
  { key: 'owner', header: 'Владелец', render: (row) => row.owner },
  { key: 'actions', header: '', render: () => <button type="button">Открыть</button> },
]

const KEY = 'table:test.risks'
const LIST = 'GET /me/ui-preferences?prefix=table:'

function stored(value: TablePrefsValue): UiPreference[] {
  return [{ key: KEY, value, updated_at: '2026-10-20T10:00:00Z' }]
}

function api(saved: UiPreference[] = [], { failPut = false } = {}) {
  const puts: TablePrefsValue[] = []
  const deletes: string[] = []
  const fetchMock = mockApi({
    [LIST]: () => json(saved),
    [`PUT /me/ui-preferences/${KEY}`]: (init) => {
      const body = JSON.parse(String(init?.body)) as TablePrefsValue
      puts.push(body)
      return failPut
        ? problem(500, 'Ошибка сервера')
        : json({ key: KEY, value: body, updated_at: '' })
    },
    [`DELETE /me/ui-preferences/${KEY}`]: () => {
      deletes.push(KEY)
      return new Response(null, { status: 204 })
    },
  })
  return { puts, deletes, fetchMock }
}

function renderTable(inModal?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const table = (
    <ResponsiveTable<Row>
      id="test.risks"
      columns={COLUMNS}
      rows={ROWS}
      rowKey={(row) => row.code}
      card={{ title: ['code', 'name'], summary: 'all' }}
    />
  )
  if (inModal)
    return render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Modal open title="Окно" onClose={inModal}>
            {table}
          </Modal>
        </ToastProvider>
      </QueryClientProvider>,
    )
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ResponsiveTable<Row>
          id="test.risks"
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(row) => row.code}
          card={{ title: ['code', 'name'], summary: 'all' }}
        />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const headers = () => screen.getAllByRole('columnheader').map((th) => th.textContent)
const listLoaded = (fetchMock: ReturnType<typeof api>['fetchMock']) =>
  waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('prefix=table:'))).toBe(true),
  )

async function openPanel() {
  await userEvent.click(screen.getByRole('button', { name: /^Столбцы/ }))
  return screen.getByRole('dialog', { name: 'Столбцы' })
}

function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

describe('видимость столбцов', () => {
  it('скрыть и вернуть столбец — PUT с hidden, счётчик на кнопке', async () => {
    const { puts, fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    const panel = await openPanel()
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    expect(headers()).not.toContain('Статус')
    expect(screen.getByRole('button', { name: /^Столбцы/ })).toHaveTextContent('Скрыто: 1')
    await waitFor(() => expect(puts).toEqual([{ hidden: ['status'], widths: {} }]))

    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    expect(headers()).toContain('Статус')
    await waitFor(() => expect(puts.at(-1)).toEqual({ hidden: [], widths: {} }))
  })

  it('обязательный столбец отмечен и неактивен, служебный в списке не показан', async () => {
    const { fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    const panel = await openPanel()
    const code = within(panel).getByRole('checkbox', { name: /Код/ })
    expect(code).toBeChecked()
    expect(code).toBeDisabled()
    expect(code).toHaveAccessibleDescription('Обязательные столбцы всегда видны.')
    expect(within(panel).getAllByRole('checkbox')).toHaveLength(4)
  })

  it('серия изменений сохраняется одним PUT после паузы (debounce)', async () => {
    const { puts, fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    const panel = await openPanel()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Владелец' }))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(puts).toHaveLength(0)
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(puts).toEqual([{ hidden: ['status', 'owner'], widths: {} }])
  })

  it('«Сбросить» — DELETE и вид по умолчанию', async () => {
    const { deletes, puts, fetchMock } = api(stored({ hidden: ['status'], widths: { name: 300 } }))
    renderTable()
    await listLoaded(fetchMock)
    await waitFor(() => expect(headers()).not.toContain('Статус'))
    const panel = await openPanel()
    await userEvent.click(within(panel).getByRole('button', { name: 'Сбросить' }))
    expect(deletes).toEqual([KEY])
    expect(headers()).toContain('Статус')
    expect(document.querySelector('colgroup')).toBeNull()
    expect(puts).toHaveLength(0)
  })

  it('Esc закрывает панель, фокус возвращается на кнопку', async () => {
    const { fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    await openPanel()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: /^Столбцы/ })).toHaveFocus()
  })

  it('скрытый по умолчанию столбец: ключ в hidden означает «показан»', () => {
    const columns = [
      { key: 'code', header: 'Код' },
      { key: 'status', header: 'Статус' },
      { key: 'term', header: 'Срок', defaultHidden: true },
      { key: 'actions', header: '' },
    ]
    const keys = (hidden: string[]) => visibleColumns(columns, hidden).map((c) => c.key)
    expect(keys([])).toEqual(['code', 'status', 'actions'])
    expect(keys(['term'])).toEqual(['code', 'status', 'term', 'actions'])
    expect(keys(['status', 'term'])).toEqual(['code', 'term', 'actions'])
    // обязательный столбец виден всегда, даже скрытый по умолчанию
    expect(keys(['code'])).toEqual(['code', 'status', 'actions'])
    expect(visibleColumns([{ ...columns[2], required: true }], []).map((c) => c.key)).toEqual([
      'term',
    ])
  })

  it('ошибка сохранения — уведомление, столбец остаётся скрытым', async () => {
    const { fetchMock } = api([], { failPut: true })
    renderTable()
    await listLoaded(fetchMock)
    const panel = await openPanel()
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    expect(
      await screen.findByText(/Не удалось сохранить настройки столбцов/, {}, { timeout: 2000 }),
    ).toBeInTheDocument()
    expect(headers()).not.toContain('Статус')
  })
})

describe('ширина столбцов', () => {
  const separator = (name: string) =>
    screen.getByRole('separator', { name: `Ширина столбца «${name}»` })

  it('перетаскивание мышью — PUT с widths, таблица в режиме заданных ширин', async () => {
    const { puts, fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    const handle = separator('Название')
    // в jsdom нет раскладки: естественная ширина — запасная (160 px)
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 160 })
    expect(handle).toHaveAttribute('aria-valuenow', '220')
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 160 })
    const table = screen.getByRole('table')
    await waitFor(() => expect(table.className).toMatch(/fixed/))
    expect(table.querySelectorAll('col')[1]).toHaveStyle({ width: '220px' })
    expect(table).toHaveStyle({ width: `${160 * 4 + 220}px` })
    await waitFor(() => expect(puts).toEqual([{ hidden: [], widths: { name: 220 } }]))
  })

  it('клавиатура: ← / → по 16 px, Shift — 64 px, Home — по умолчанию', async () => {
    const { puts, fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    const handle = separator('Статус')
    expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    handle.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(handle).toHaveAttribute('aria-valuenow', '176')
    await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    expect(handle).toHaveAttribute('aria-valuenow', '112')
    await waitFor(() => expect(puts.at(-1)).toEqual({ hidden: [], widths: { status: 112 } }))
    await userEvent.keyboard('{Home}')
    await waitFor(() => expect(puts.at(-1)).toEqual({ hidden: [], widths: {} }))
    expect(document.querySelector('colgroup')).toBeNull()
  })

  it('двойной щелчок — ширина по умолчанию', async () => {
    const { puts, fetchMock } = api(stored({ hidden: [], widths: { owner: 300 } }))
    renderTable()
    await listLoaded(fetchMock)
    const handle = separator('Статус')
    await waitFor(() =>
      expect(screen.getByRole('table').querySelectorAll('col')[3]).toHaveStyle({ width: '300px' }),
    )
    // у последнего настраиваемого столбца перед служебным — разделитель есть, у служебного — нет
    expect(screen.getAllByRole('separator')).toHaveLength(4)
    fireEvent.doubleClick(separator('Владелец'))
    await waitFor(() => expect(puts.at(-1)).toEqual({ hidden: [], widths: {} }))
    expect(handle).toHaveAttribute('aria-valuenow')
  })

  it('сохранённые настройки применяются при загрузке', async () => {
    const { fetchMock } = api(stored({ hidden: ['owner'], widths: { name: 320 } }))
    renderTable()
    await listLoaded(fetchMock)
    await waitFor(() => expect(headers()).not.toContain('Владелец'))
    const cols = screen.getByRole('table').querySelectorAll('col')
    expect(cols[1]).toHaveStyle({ width: '320px' })
    expect(separator('Название')).toHaveAttribute('aria-valuenow', '320')
    expect(screen.getByRole('button', { name: /^Столбцы/ })).toHaveTextContent('Скрыто: 1')
  })

  it('без сохранённых настроек — обычная таблица без colgroup', async () => {
    const { fetchMock } = api()
    renderTable()
    await listLoaded(fetchMock)
    expect(document.querySelector('colgroup')).toBeNull()
    expect(headers()).toEqual(['Код', 'Название', 'Статус', 'Владелец', ''])
  })
})

describe('телефон', () => {
  it('карточки без скрытых полей, кнопка «Столбцы» доступна, разделителей нет', async () => {
    viewport(375)
    const { fetchMock } = api(stored({ hidden: ['status'], widths: { name: 320 } }))
    renderTable()
    await listLoaded(fetchMock)
    await waitFor(() => expect(screen.queryByText('Статус')).toBeNull())
    const cards = screen.getAllByRole('listitem')
    expect(within(cards[0]).getByText('Владелец')).toBeInTheDocument()
    expect(within(cards[0]).queryByText('Активен')).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    const panel = await openPanel()
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    expect(within(screen.getAllByRole('listitem')[0]).getByText('Активен')).toBeInTheDocument()
  })
})

describe('таблица в модальном окне', () => {
  it('Esc закрывает сначала панель «Столбцы», затем окно; Tab — внутри панели', async () => {
    const { fetchMock } = api()
    const onClose = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <Modal open title="Риски ячейки" onClose={onClose}>
            <ResponsiveTable<Row>
              id="test.risks"
              columns={COLUMNS}
              rows={ROWS}
              rowKey={(row) => row.code}
            />
          </Modal>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await listLoaded(fetchMock)
    const panel = await openPanel()
    await userEvent.tab()
    expect(panel).toContainElement(document.activeElement as HTMLElement)
    await userEvent.tab({ shift: true })
    await userEvent.tab({ shift: true })
    expect(panel).toContainElement(document.activeElement as HTMLElement)

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Столбцы' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Риски ячейки' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Столбцы/ })).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

/** Ручной мок fetch: обработчики по «МЕТОД путь», журнал вызовов с init. */
function manual(handlers: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  const calls: Array<{ key: string; init?: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`
      calls.push({ key, init })
      const handler = handlers[key]
      if (!handler) throw new Error(`Нет обработчика для ${key}`)
      return handler(init)
    }),
  )
  const puts = () =>
    calls
      .filter((c) => c.key === `PUT /me/ui-preferences/${KEY}`)
      .map((c) => JSON.parse(String(c.init?.body)) as TablePrefsValue)
  return { calls, puts }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const SAVED = { key: KEY, value: { hidden: ['status'], widths: {} }, updated_at: '' }
const ok = (init?: RequestInit) => json({ key: KEY, value: JSON.parse(String(init?.body)) })

describe('сохранение без потери настроек', () => {
  it('предзагрузка 500 (с повтором) → GET по ключу → PUT содержит сохранённые hidden', async () => {
    const { calls, puts } = manual({
      [LIST]: () => problem(500, 'Ошибка'),
      [`GET /me/ui-preferences/${KEY}`]: () => json(SAVED),
      [`PUT /me/ui-preferences/${KEY}`]: ok,
    })
    renderTable()
    const handle = screen.getByRole('separator', { name: 'Ширина столбца «Название»' })
    handle.focus()
    await userEvent.keyboard('{ArrowRight}')
    await waitFor(() => expect(puts()).toEqual([{ hidden: ['status'], widths: { name: 176 } }]), {
      timeout: 4000,
    })
    expect(calls.filter((c) => c.key === LIST)).toHaveLength(3)
    expect(headers()).not.toContain('Статус')
  })

  it('медленная предзагрузка: два изменения подряд копятся и сливаются с сервером', async () => {
    const list = deferred<Response>()
    const { puts } = manual({
      [LIST]: () => list.promise,
      [`PUT /me/ui-preferences/${KEY}`]: ok,
    })
    renderTable()
    const handle = screen.getByRole('separator', { name: 'Ширина столбца «Название»' })
    handle.focus()
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')
    expect(handle).toHaveAttribute('aria-valuenow', '192')
    await act(async () => list.resolve(json([SAVED])))
    await waitFor(() => expect(puts()).toEqual([{ hidden: ['status'], widths: { name: 192 } }]))
    expect(headers()).not.toContain('Статус')
  })

  it('pagehide — несохранённое уходит сразу с keepalive', async () => {
    const { calls } = manual({ [LIST]: () => json([]), [`PUT /me/ui-preferences/${KEY}`]: ok })
    renderTable()
    await waitFor(() => expect(calls.some((c) => c.key === LIST)).toBe(true))
    await waitFor(() => expect(screen.getAllByRole('separator')).toHaveLength(4))
    await act(async () => {})
    screen.getByRole('separator', { name: 'Ширина столбца «Статус»' }).focus()
    await userEvent.keyboard('{ArrowRight}')
    window.dispatchEvent(new Event('pagehide'))
    const put = calls.find((c) => c.key === `PUT /me/ui-preferences/${KEY}`)
    expect(put?.init?.keepalive).toBe(true)
    expect(JSON.parse(String(put?.init?.body))).toEqual({ hidden: [], widths: { status: 176 } })
  })

  it('«Сбросить» — DELETE только после завершения ушедшего PUT', async () => {
    const put = deferred<Response>()
    const { calls } = manual({
      [LIST]: () => json([]),
      [`PUT /me/ui-preferences/${KEY}`]: () => put.promise,
      [`DELETE /me/ui-preferences/${KEY}`]: () => new Response(null, { status: 204 }),
    })
    renderTable()
    await waitFor(() => expect(calls.some((c) => c.key === LIST)).toBe(true))
    await act(async () => {})
    const panel = await openPanel()
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Статус' }))
    await waitFor(() => expect(calls.some((c) => c.key.startsWith('PUT'))).toBe(true))
    await userEvent.click(within(panel).getByRole('button', { name: 'Сбросить' }))
    expect(calls.some((c) => c.key.startsWith('DELETE'))).toBe(false)
    await act(async () => put.resolve(json({ key: KEY, value: {}, updated_at: '' })))
    await waitFor(() => expect(calls.some((c) => c.key.startsWith('DELETE'))).toBe(true))
    expect(headers()).toContain('Статус')
  })

  it('выход: отложенный PUT не отправляется', async () => {
    const { calls } = manual({ [`PUT /me/ui-preferences/${KEY}`]: ok })
    const client = new QueryClient()
    client.setQueryData(ME_QUERY_KEY, { id: 'u1', login: 'hr' })
    client.setQueryData(['me', 'ui-preferences', 'table'], [])
    const store = prefsStore(client)
    store.commit(KEY, (value) => ({ ...value, hidden: ['status'] }))
    clearTablePrefs(client)
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(calls).toHaveLength(0)
    expect(store.get(KEY)).toBeUndefined()
  })
})

describe('разделитель: границы и отмена', () => {
  it('Esc во время перетаскивания — исходная ширина, окно не закрывается, без PUT', async () => {
    const { puts } = manual({ [LIST]: () => json([]), [`PUT /me/ui-preferences/${KEY}`]: ok })
    const onClose = vi.fn()
    renderTable(onClose)
    const handle = screen.getByRole('separator', { name: 'Ширина столбца «Название»' })
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 180 })
    expect(handle).toHaveAttribute('aria-valuenow', '240')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(handle).toHaveAttribute('aria-valuenow', '160')
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 180 })
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(puts()).toEqual([])
  })

  it('aria-valuemin не больше aria-valuenow', async () => {
    manual({ [LIST]: () => json([]) })
    renderTable()
    for (const handle of screen.getAllByRole('separator'))
      expect(Number(handle.getAttribute('aria-valuemin'))).toBeLessThanOrEqual(
        Number(handle.getAttribute('aria-valuenow')),
      )
  })
})
