import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { processTreeFixture } from './fixtures/processes'
import {
  ADMIN,
  contourOf,
  json,
  mockApi,
  processCard,
  processCardName,
  renderApp,
  testUser,
} from './helpers'

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

const FUNCTIONS = '1. Контроль качества работ.\n2. Приёмка скрытых работ [уточнить].'

const POSITION = {
  key: 'inspector',
  name: 'Инспектор',
  department: 'ТН',
  block: null,
  subdivision_id: 10,
  subdivision_name: 'Технический надзор',
  business_unit: 'Строительство',
  calc_type: 'fixed',
  driver_code: null,
  driver_name: null,
  norm_input: null,
  norm_source: null,
  base_min: 2,
  load_phase: null,
  rationale: null,
  is_active: true,
  fact: 4,
  norm_status: 'fixed',
  fm: {
    n: 5,
    functions: FUNCTIONS,
    requirements: 'Высшее строительное образование',
    processes: 'Владеет: 2.2.1. Участвует: 2.1, 9.9',
    driver_text: null,
  },
  requirements_note: 'Опыт на объектах от 3 лет',
  processes: [
    {
      number: '2.2.1',
      name: 'Технический надзор',
      map_code: 'Д.9*',
      role: 'process_owner',
      roles: ['process_owner', 'owner'],
    },
    {
      number: '2.1',
      name: 'Девелопмент',
      map_code: 'Д.2–Д.6',
      role: 'process_methodologist',
      roles: ['process_methodologist', 'participant'],
    },
    { number: '9.9', name: null, map_code: null, role: 'participant', roles: ['participant'] },
  ],
}

/** Риски должности (УК): без ФИО. */
const RISKS = [
  {
    risk_id: 11,
    code: 'Р-7',
    name: 'Срыв сроков приёмки',
    zone: 'red',
    zone_name: 'Красная — немедленные меры',
    score: 20,
    roles: ['owner', 'action'],
    actions_open: 2,
  },
  {
    risk_id: 12,
    code: 'Р-12',
    name: 'Ошибки в предписаниях',
    zone: 'yellow',
    zone_name: 'Жёлтая — мониторинг',
    score: 6,
    roles: ['control'],
    actions_open: 0,
  },
]

const EMPTY_POSITION = {
  ...POSITION,
  key: 'empty',
  fm: { n: 6, functions: null, requirements: null, processes: null, driver_text: null },
  requirements_note: null,
  processes: [],
}

function api(user: ReturnType<typeof testUser>, extra: Record<string, () => Response> = {}) {
  return mockApi({
    'GET /auth/me': () => json(user),
    'GET /structure/tree': () => json([]),
    'GET /drivers': () => json([]),
    'GET /positions/inspector': () => json(POSITION),
    'GET /positions/empty': () => json(EMPTY_POSITION),
    'GET /processes/tree': () => json(processTreeFixture()),
    ...extra,
  })
}

const tab = (name: string) => userEvent.click(screen.getByRole('tab', { name }))

describe('карточка должности · вкладки', () => {
  it('по умолчанию «Параметры расчёта», «Функционал» сохраняет нумерацию и переносы', async () => {
    api(ADMIN)
    renderApp('/developer/structure?position=inspector')
    expect(await screen.findByRole('tab', { name: 'Параметры расчёта' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByLabelText('Базовая численность')).toBeInTheDocument()

    await tab('Функционал')
    expect(screen.queryByLabelText('Базовая численность')).not.toBeInTheDocument()
    const flag = screen.getByText('[уточнить]')
    expect(flag).toHaveAttribute('data-flag')
    const text = flag.closest('p')!
    expect(text.textContent).toBe(FUNCTIONS)
  })

  it('пустые данные ФМ — понятный текст на каждой вкладке', async () => {
    api(VIEWER)
    renderApp('/developer/structure?position=empty')
    await screen.findByRole('tab', { name: 'Функционал' })

    await tab('Функционал')
    expect(screen.getByText('В функциональной матрице не указано')).toBeInTheDocument()
    await tab('Требования')
    expect(screen.getByText('В функциональной матрице не указано')).toBeInTheDocument()
    expect(screen.getByText('Уточнений нет')).toBeInTheDocument()
    await tab('Процессы')
    expect(screen.getByText('В функциональной матрице не указано')).toBeInTheDocument()
  })

  it('«Требования»: viewer читает уточнение без формы', async () => {
    api(VIEWER)
    renderApp('/developer/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Требования' })
    await tab('Требования')
    expect(screen.getByText('Высшее строительное образование')).toBeInTheDocument()
    expect(screen.getByText('Опыт на объектах от 3 лет')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Сохранить/ })).not.toBeInTheDocument()
  })

  it('«Требования»: admin редактирует уточнение — PATCH только с requirements_note', async () => {
    const patch = vi.fn(() => json({ ...POSITION, requirements_note: 'Допуск СРО' }))
    const fetchMock = api(ADMIN, { 'PATCH /positions/inspector': patch })
    renderApp('/developer/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Требования' })
    await tab('Требования')

    const note = screen.getByLabelText('Ручное уточнение')
    expect(note).toHaveValue('Опыт на объектах от 3 лет')
    const save = screen.getByRole('button', { name: 'Сохранить уточнение' })
    expect(save).toBeDisabled()

    await userEvent.clear(note)
    await userEvent.type(note, '  Допуск СРО  ')
    await userEvent.click(save)

    await waitFor(() => expect(patch).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith('/positions/inspector') && init?.method === 'PATCH',
    )!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
      requirements_note: 'Допуск СРО',
    })
  })

  it('«Требования»: пустое уточнение отправляется как null', async () => {
    const patch = vi.fn(() => json({ ...POSITION, requirements_note: null }))
    const fetchMock = api(ADMIN, { 'PATCH /positions/inspector': patch })
    renderApp('/developer/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Требования' })
    await tab('Требования')
    await userEvent.clear(screen.getByLabelText('Ручное уточнение'))
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить уточнение' }))

    await waitFor(() => expect(patch).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ requirements_note: null })
  })

  it('«Процессы»: два блока — «Отвечает за результат» и «Участвует», роль — подписью строки', async () => {
    api(VIEWER)
    renderApp('/developer/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Процессы' })
    await tab('Процессы')

    const groups = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(groups).toEqual(['Отвечает за результат', 'Участвует'])
    const rows = (region: HTMLElement) =>
      within(region)
        .getAllByRole('listitem')
        .map((li) => li.textContent)

    // роли из карточки процесса и из функциональной матрицы — одной строкой процесса
    const result = screen.getByRole('region', { name: 'Отвечает за результат' })
    expect(rows(result)).toEqual(['2.2.1Д.9*Технический надзорВладелец, владеет по матрице'])
    expect(within(result).getByRole('link', { name: 'Технический надзор' })).toHaveAttribute(
      'href',
      '/developer/processes?process=2.2.1',
    )

    const takesPart = screen.getByRole('region', { name: 'Участвует' })
    expect(rows(takesPart)).toEqual([
      '2.1Д.2–Д.6ДевелопментМетодолог, участник по матрице',
      // номер вне перечня процессов — без ссылки
      '9.9—нет в перечне процессовУчастник по матрице',
    ])
    expect(within(takesPart).getByRole('link', { name: 'Девелопмент' })).toHaveAttribute(
      'href',
      '/developer/processes?process=2.1',
    )
    expect(within(takesPart).getAllByRole('link')).toHaveLength(1)
  })

  it('переход по ссылке процесса открывает карту с панелью процесса', async () => {
    api(VIEWER, { 'GET /processes/2.2.1/positions': () => json([]) })
    renderApp('/developer/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Процессы' })
    await tab('Процессы')
    const owner = screen.getByRole('region', { name: 'Отвечает за результат' })
    await userEvent.click(within(owner).getByRole('link', { name: 'Технический надзор' }))

    const panel = await processCard('Технический надзор')
    expect(
      within(panel).getByRole('heading', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Карта' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('карточка должности · вкладка «Риски» (УК, admin)', () => {
  const MC_ADMIN = testUser('admin', ['developer', 'mc'])

  it('УК, admin: таблица рисков с зоной, ролями и переходом в карточку риска', async () => {
    const fetchMock = api(MC_ADMIN, {
      'GET /risk/positions/inspector/risks': () => json(RISKS),
    })
    renderApp('/mc/structure?position=inspector')
    await userEvent.click(await screen.findByRole('tab', { name: 'Риски' }))

    const table = await screen.findByRole('table', { name: 'Риски должности' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell')[0].textContent)).toEqual(['Р-7', 'Р-12'])
    const red = rows[0]
    expect(within(red).getByText('Красная')).toBeInTheDocument()
    expect(within(red).getByText('Владелец риска')).toBeInTheDocument()
    expect(within(red).getByText('Ответственный за мероприятие')).toBeInTheDocument()
    expect(within(red).getByText('2')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Контроль')).toBeInTheDocument()
    expect(within(red).getByRole('link', { name: 'Риск Р-7: карточка' })).toHaveAttribute(
      'href',
      '/mc/risks/Р-7',
    )
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/risk/positions/'))!
    expect(contourOf(call[1])).toBe('mc')
  })

  it('Застройщик: вкладка «Риски» своего контура (ADR-39); гость в УК — вкладка есть', async () => {
    const developer = api(MC_ADMIN, {
      'GET /risk/positions/inspector/risks': () => json(RISKS),
    })
    const view = renderApp('/developer/structure?position=inspector')
    await userEvent.click(await screen.findByRole('tab', { name: 'Риски' }))
    const table = await screen.findByRole('table', { name: 'Риски должности' })
    expect(within(table).getByRole('link', { name: 'Риск Р-7: карточка' })).toHaveAttribute(
      'href',
      '/developer/risks/Р-7',
    )
    const call = developer.mock.calls.find(([url]) => String(url).includes('/risk/positions/'))!
    expect(contourOf(call[1])).toBe('developer')
    view.unmount()

    api(testUser({ developer: 'admin', mc: 'viewer' }))
    renderApp('/mc/structure?position=inspector')
    await screen.findByRole('tab', { name: 'Процессы' })
    expect(screen.getByRole('tab', { name: 'Риски' })).toBeInTheDocument()
  })
})

describe('карта процессов · должности в панели и ?process=', () => {
  const PROCESS_POSITIONS = [
    { key: 'inspector', name: 'Инспектор', department: 'ТН', block: null, role: 'owner' },
    { key: 'chief', name: 'Начальник отдела', department: 'ТН', block: 'Блок А', role: 'owner' },
    {
      key: 'engineer',
      name: 'Инженер ПТО',
      department: 'ПТО',
      block: null,
      role: 'participant',
    },
  ]

  it('?process=<номер> открывает карту и панель выбранного процесса', async () => {
    api(VIEWER, { 'GET /processes/2.2.1/positions': () => json(PROCESS_POSITIONS) })
    renderApp('/developer/processes?process=2.2.1')

    const panel = await processCard('Технический надзор')
    expect(screen.getByRole('tab', { name: 'Карта' })).toHaveAttribute('aria-selected', 'true')
    expect(
      within(panel).getByRole('heading', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()
    expect(within(panel).getByText('Д.9*')).toBeInTheDocument()
  })

  it('панель процесса: владельцы и участники со ссылками в карточку должности', async () => {
    api(VIEWER, { 'GET /processes/2.2.1/positions': () => json(PROCESS_POSITIONS) })
    renderApp('/developer/processes?process=2.2.1')
    const panel = await processCard('Технический надзор')

    const owners = await within(panel).findByRole('list', { name: 'Владельцы' })
    const members = within(panel).getByRole('list', { name: 'Участники' })
    expect(
      within(owners)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Инспектор', 'Начальник отдела'])
    expect(within(owners).getByRole('link', { name: 'Инспектор' })).toHaveAttribute(
      'href',
      '/developer/structure?position=inspector',
    )
    expect(within(members).getByRole('link', { name: 'Инженер ПТО' })).toHaveAttribute(
      'href',
      '/developer/structure?position=engineer',
    )

    // и обратно — в карточку должности
    await userEvent.click(within(owners).getByRole('link', { name: 'Инспектор' }))
    expect(await screen.findByRole('heading', { name: 'Инспектор' })).toBeInTheDocument()
  })

  it('процесс без должностей — понятный текст; клик по другой карточке меняет панель', async () => {
    api(VIEWER, {
      'GET /processes/2.2.1/positions': () => json([]),
      'GET /processes/2.1/positions': () => json(PROCESS_POSITIONS),
    })
    renderApp('/developer/processes?process=2.2.1')
    const panel = await processCard('Технический надзор')
    expect(
      await within(panel).findByText('В функциональной матрице не указано'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Процесс 2.1 «Девелопмент»' }))
    const next = await processCard('Девелопмент')
    expect(
      within(next).getByRole('heading', { name: processCardName('Девелопмент') }),
    ).toBeInTheDocument()
    expect(await within(next).findByRole('link', { name: 'Инженер ПТО' })).toBeInTheDocument()
  })
})
