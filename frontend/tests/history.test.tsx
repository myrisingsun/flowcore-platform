import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { ADMIN, file, json, mockApi, renderApp, stubDownloads } from './helpers'

/** Текущий адрес приложения (MemoryRouter) — для проверки, что попадает в URL. */
const location = { current: '' }
function LocationProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location.current = decodeURIComponent(pathname + search)
  }, [pathname, search])
  return null
}

function renderWithLocation(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

/** Нажимает «Выгрузить в Excel» и проверяет запрос файла с заголовком контура. */
async function expectXlsx(fetchMock: ReturnType<typeof mockApi>, path: string) {
  const downloads = stubDownloads()
  await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
  await waitFor(() => expect(downloads).toEqual(['Выгрузка.xlsx']))
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/v1${path}`,
    expect.objectContaining({ headers: expect.objectContaining({ 'X-Contour': 'developer' }) }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const YEAR = new Date().getFullYear()

const item = (n: number, extra: Record<string, unknown> = {}) => ({
  id: n,
  number: `ЧС-2026-${String(n).padStart(3, '0')}`,
  request_date: '2026-09-01',
  object_name: `ЖК Тестовый ${n}`,
  initiator: 'HR',
  versions_count: 2,
  latest_version_id: n * 10,
  version_no: 2,
  fact_total: 368,
  units_s0: 368,
  units_s1: 378,
  delta_units: 10,
  fte_s0: 367.5,
  fte_s1: 377.83,
  delta_fte: 10.33,
  ...extra,
})

const STATS = {
  year: YEAR,
  requests_in_year: 12,
  total_delta_units: 134,
  total_delta_fte: 130.5,
  positions_undefined_norm: 3,
}

const base = () => ({
  'GET /auth/me': () => json(ADMIN),
  [`GET /requests/stats?year=${YEAR}`]: () => json(STATS),
})

describe('реестр запросов', () => {
  it('показывает метрики, таблицу и ссылки', async () => {
    mockApi({
      ...base(),
      'GET /requests?limit=50&offset=0': () =>
        json({
          items: [item(7), item(8, { version_no: null, versions_count: 0, units_s1: null })],
          total: 2,
        }),
    })
    renderApp('/developer/requests')

    const link = await screen.findByRole('link', { name: 'ЧС-2026-007' })
    expect(link).toHaveAttribute('href', '/developer/requests/7/result')
    expect(screen.getByRole('link', { name: 'ЧС-2026-008' })).toHaveAttribute(
      'href',
      '/developer/requests/8/edit',
    )
    expect(screen.getAllByText('01.09.2026')).toHaveLength(2)
    expect(screen.getAllByText('+10,33')).toHaveLength(2)

    const metrics = screen.getByLabelText('Показатели')
    expect(await within(metrics).findByText('12')).toBeInTheDocument()
    expect(within(metrics).getByText('+134')).toBeInTheDocument()
    expect(within(metrics).getByText('+130,50 FTE')).toBeInTheDocument()
    expect(within(metrics).getByText('3')).toBeInTheDocument()
    expect(within(metrics).getByText(`Запросов за ${YEAR} год`)).toBeInTheDocument()
  })

  it('фильтры уходят в API совместно, в URL — только даты, экспорт учитывает фильтры', async () => {
    const fetchMock = mockApi({
      ...base(),
      'GET /requests?limit=50&offset=0': () => json({ items: [item(7)], total: 1 }),
      'GET /requests?date_from=2026-09-01&object=%D0%96%D0%9A&initiator=HR&q=007&limit=50&offset=0':
        () => json({ items: [item(7)], total: 1 }),
      'GET /requests/export/xlsx?date_from=2026-09-01&object=%D0%96%D0%9A&initiator=HR&q=007': () =>
        file('Выгрузка.xlsx'),
    })
    renderWithLocation('/developer/requests')
    const user = userEvent.setup()

    await screen.findByRole('link', { name: 'ЧС-2026-007' })
    fireDate(screen.getByLabelText('Дата с'), '2026-09-01')
    await user.type(screen.getByLabelText('Объект', { selector: 'input' }), 'ЖК')
    await user.type(screen.getByLabelText('Инициатор', { selector: 'input' }), 'HR')
    await user.type(screen.getByLabelText('Поиск'), '007')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/requests?date_from=2026-09-01&object=%D0%96%D0%9A&initiator=HR&q=007&limit=50&offset=0',
        expect.anything(),
      ),
    )
    // свободный текст (объект, инициатор, поиск) в адрес не пишется
    expect(location.current).toBe('/developer/requests?date_from=2026-09-01')
    await expectXlsx(
      fetchMock,
      '/requests/export/xlsx?date_from=2026-09-01&object=%D0%96%D0%9A&initiator=HR&q=007',
    )
  })

  it('старая ссылка с ?q=: поиск применяется, из адреса убирается; страница остаётся', async () => {
    const fetchMock = mockApi({
      ...base(),
      'GET /requests?q=%D0%B0&limit=50&offset=50': () => json({ items: [item(60)], total: 120 }),
    })
    renderWithLocation('/developer/requests?q=а&page=2')

    expect(await screen.findByRole('link', { name: 'ЧС-2026-060' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/requests?q=%D0%B0&limit=50&offset=50',
      expect.anything(),
    )
    expect(screen.getByLabelText('Поиск')).toHaveValue('а')
    expect(screen.getByText('Записи 51–100 из 120')).toBeInTheDocument()
    expect(screen.getByText('Страница 2 из 3')).toBeInTheDocument()
    await waitFor(() => expect(location.current).toBe('/developer/requests?page=2'))
  })

  it('пагинация запрашивает следующую страницу', async () => {
    const fetchMock = mockApi({
      ...base(),
      'GET /requests?limit=50&offset=0': () => json({ items: [item(1)], total: 75 }),
      'GET /requests?limit=50&offset=50': () => json({ items: [item(51)], total: 75 }),
    })
    renderApp('/developer/requests')
    const user = userEvent.setup()

    expect(await screen.findByText('Записи 1–50 из 75')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Назад' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Вперёд' }))

    expect(await screen.findByRole('link', { name: 'ЧС-2026-051' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/requests?limit=50&offset=50', expect.anything())
    expect(screen.getByRole('button', { name: 'Вперёд' })).toBeDisabled()
  })
})

function fireDate(input: HTMLElement, value: string) {
  // В jsdom type="date" удобнее задать значением через userEvent.type нельзя — используем change-событие.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const row = (key: string, name: string, bu: string, sub: string, delta: number) => ({
  position_key: key,
  business_unit: bu,
  subdivision: sub,
  department: null,
  block: null,
  position: name,
  fact: 4,
  norm_applied: 1.5,
  norm_status: 'fixed',
  driver_code: 'D07',
  driver_s0: 10,
  driver_s1: 12,
  fte_s0: 4,
  fte_s1: 4 + delta,
  units_s0: 4,
  units_s1: 4 + delta,
  delta_units: delta,
  delta_fte: delta,
})

const V = {
  id: 12,
  request_id: 7,
  version_no: 2,
  calculated_at: '2026-09-26T10:00:00Z',
  calculated_by: 'admin',
  totals: {
    fact: 12,
    units_s0: 12,
    units_s1: 21,
    delta_units: 9,
    fte_s0: 12,
    fte_s1: 21,
    delta_fte: 9,
  },
  by_business_unit: [],
}

describe('срезы результата', () => {
  const handlers = () => ({
    'GET /auth/me': () => json(ADMIN),
    'GET /requests/7': () =>
      json({
        id: 7,
        number: 'ЧС-2026-007',
        request_date: '2026-09-01',
        initiator: 'HR',
        basis: '',
        object_name: 'ЖК Тестовый',
        object_type: 'Очередь',
        params: {},
        milestones: {},
        special_conditions: '',
        copied_from_id: null,
        warnings: [],
      }),
    'GET /requests/7/versions': () => json([V]),
    'GET /versions/12/results?group_by=position': () =>
      json([
        row('gip', 'ГИП', 'Проектировщики', 'Отдел ГИП', 2),
        row('arh', 'Архитектор', 'Проектировщики', 'Отдел архитектуры', 3),
        row('cs', 'Менеджер по продажам', 'Клиентский сервис', 'Отдел продаж', 4),
      ]),
  })

  it('диаграмма прироста по БЮ с подписями значений и aria-label', async () => {
    const fetchMock = mockApi({
      ...handlers(),
      'GET /versions/12/export/xlsx': () => file('Выгрузка.xlsx'),
    })
    renderApp('/developer/requests/7/result')

    const chart = await screen.findByRole('img', { name: /Прирост по бизнес-юнитам/ })
    expect(chart).toHaveAttribute(
      'aria-label',
      'Прирост по бизнес-юнитам, шт. ед.: Проектировщики +5; Клиентский сервис +4',
    )
    expect(within(chart as unknown as HTMLElement).getByText('+5')).toBeInTheDocument()
    expect(within(chart as unknown as HTMLElement).getByText('+4')).toBeInTheDocument()
    await expectXlsx(fetchMock, '/versions/12/export/xlsx')
  })

  it('срез БЮ: дерево БЮ → подразделение → должность разворачивается', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/developer/requests/7/result')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Бизнес-юнит' }))
    const table = screen.getByRole('table')
    // Свёрнуто: видны только БЮ с суммами.
    expect(within(table).getByRole('button', { name: /Проектировщики/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(table).queryByText('Отдел ГИП')).not.toBeInTheDocument()
    expect(within(table).getByText('+5')).toBeInTheDocument()

    await user.click(within(table).getByRole('button', { name: /Проектировщики/ }))
    await user.click(within(table).getByRole('button', { name: /Отдел ГИП/ }))
    expect(within(table).getByText('ГИП')).toBeInTheDocument()
    expect(within(table).queryByText('Архитектор')).not.toBeInTheDocument()

    await user.click(within(table).getByRole('button', { name: /Проектировщики/ }))
    expect(within(table).queryByText('Отдел ГИП')).not.toBeInTheDocument()

    // Срез считается на клиенте из одного запроса group_by=position.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(urls.filter((u) => u.includes('/results'))).toEqual([
      '/api/v1/versions/12/results?group_by=position',
    ])
  })

  it('срез «Подразделение» показывает подразделения с БЮ и суммами', async () => {
    mockApi(handlers())
    renderApp('/developer/requests/7/result')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Подразделение' }))
    const table = screen.getByRole('table')
    expect(within(table).getByRole('button', { name: /Отдел архитектуры/ })).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: /Отдел продаж/ })).toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: /Отдел продаж/ }))
    expect(within(table).getByText('Менеджер по продажам')).toBeInTheDocument()
  })
})

const side = (id: number, no: number, number = 'ЧС-2026-007') => ({
  version_id: id,
  request_number: number,
  version_no: no,
  object_name: 'ЖК Тестовый',
})
const vals = (u1: number, du: number, f1: number) => ({
  fact: 4,
  units_s0: 4,
  units_s1: u1,
  delta_units: du,
  fte_s0: 4,
  fte_s1: f1,
  delta_fte: du,
})

describe('сравнение', () => {
  const ver = (id: number, no: number) => ({ ...V, id, version_no: no })
  const COMPARE = {
    left: side(11, 1),
    right: side(12, 2),
    rows: [
      {
        key: 'gip',
        business_unit: 'Проектировщики',
        subdivision: 'Отдел ГИП',
        position: 'ГИП',
        presence: 'both',
        left: vals(6, 2, 6),
        right: vals(7, 3, 7.5),
        diff: { units_s1: 1, delta_units: 1, fte_s1: 1.5, delta_fte: 1.5 },
      },
      {
        key: 'old',
        business_unit: 'Управление',
        subdivision: 'Отдел ПТО',
        position: 'Инженер ПТО',
        presence: 'left_only',
        left: vals(5, 1, 5),
        right: null,
        diff: { units_s1: -5, delta_units: -1, fte_s1: -5, delta_fte: -1 },
      },
      {
        key: 'new',
        business_unit: 'Клиентский сервис',
        subdivision: 'Отдел продаж',
        position: 'Менеджер по продажам',
        presence: 'right_only',
        left: null,
        right: vals(3, 3, 3),
        diff: { units_s1: 3, delta_units: 3, fte_s1: 3, delta_fte: 3 },
      },
    ],
    totals: {
      left: vals(11, 3, 11),
      right: vals(10, 6, 10.5),
      diff: { units_s1: -1, delta_units: 3, fte_s1: -0.5, delta_fte: 3 },
    },
  }
  const handlers = () => ({
    'GET /auth/me': () => json(ADMIN),
    'GET /requests?limit=200&offset=0': () => json({ items: [item(7), item(8)], total: 2 }),
    'GET /requests/7/versions': () => json([ver(11, 1), ver(12, 2)]),
    'GET /requests/8/versions': () => json([{ ...ver(21, 1), request_id: 8 }]),
    'GET /compare?left=11&right=12&group_by=position': () => json(COMPARE),
  })

  it('без выбора подсказывает, что нужно выбрать наборы', async () => {
    mockApi(handlers())
    renderApp('/developer/compare')
    expect(await screen.findByText(/Выберите два запроса или две версии/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Выгрузить в Excel' })).not.toBeInTheDocument()
  })

  it('две версии одного запроса: both / left_only / right_only, итоги и экспорт', async () => {
    const fetchMock = mockApi({
      ...handlers(),
      'GET /compare/export/xlsx?left=11&right=12&group_by=position': () => file('Выгрузка.xlsx'),
    })
    renderApp('/developer/compare?left_request=7&left=11&right_request=7&right=12')

    const table = await screen.findByRole('table')
    expect(await within(table).findByText('ГИП')).toBeInTheDocument()
    expect(within(table).getByText('Только слева')).toBeInTheDocument()
    expect(within(table).getByText('Только справа')).toBeInTheDocument()
    expect(within(table).getAllByText('Только слева')).toHaveLength(1)
    expect(within(table).getByText('Итого')).toBeInTheDocument()
    expect(within(table).getByText('7,50')).toBeInTheDocument()
    expect(within(table).getAllByText(/^[-−]1$/).length).toBeGreaterThan(0)
    expect(within(table).getAllByText('—').length).toBeGreaterThanOrEqual(6)

    await expectXlsx(fetchMock, '/compare/export/xlsx?left=11&right=12&group_by=position')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/compare?left=11&right=12&group_by=position',
      expect.anything(),
    )
  })

  it('версия по умолчанию — последняя версия выбранного запроса', async () => {
    const fetchMock = mockApi({
      ...handlers(),
      'GET /compare?left=21&right=12&group_by=position': () => json(COMPARE),
    })
    renderApp('/developer/compare?left_request=8&right_request=7')

    await screen.findByRole('button', { name: 'Выгрузить в Excel' })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/compare?left=21&right=12&group_by=position',
      expect.anything(),
    )
  })

  it('смена среза перезапрашивает сравнение с group_by', async () => {
    const fetchMock = mockApi({
      ...handlers(),
      'GET /compare?left=11&right=12&group_by=bu': () => json(COMPARE),
      'GET /compare/export/xlsx?left=11&right=12&group_by=bu': () => file('Выгрузка.xlsx'),
    })
    renderApp('/developer/compare?left_request=7&left=11&right_request=7&right=12')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Бизнес-юнит' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/compare?left=11&right=12&group_by=bu',
        expect.anything(),
      ),
    )
    await expectXlsx(fetchMock, '/compare/export/xlsx?left=11&right=12&group_by=bu')
  })

  it('выбор запроса в наборе подставляет его последнюю версию', async () => {
    mockApi(handlers())
    renderApp('/developer/compare')
    const user = userEvent.setup()

    await screen.findAllByRole('option', { name: /ЧС-2026-007/ })
    await user.selectOptions(screen.getByLabelText('Запрос (первый набор)'), '7')
    const version = screen.getByLabelText('Версия (первый набор)')
    await waitFor(() => expect(version).toHaveValue('12'))
  })
})
