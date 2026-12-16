import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ME_QUERY_KEY } from '../src/api/auth'
import { setContour } from '../src/api/contour'
import { developerSummary } from './fixtures/home'
import { json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  setContour(null)
})

const ADMIN_BOTH = testUser('admin', ['developer', 'mc'])

const contourOut = (code: string, name: string, short: string) => ({
  code,
  name,
  short_name: short,
  org_name: null as string | null,
  logo: { mode: 'default', version: 0 },
})

const settings = () => ({
  service_name: 'Расчёт численности',
  tagline: 'HR-функция · внутренний инструмент',
  images: { login_logo: 0, login_photo_1: 0, login_photo_2: 0, login_photo_3: 0 },
  contours: [
    contourOut('developer', 'Застройщик', 'Застройщик'),
    contourOut('mc', 'Управляющая компания', 'УК'),
  ],
})

const state = (over: Record<string, unknown> = {}) => ({
  allowed: true,
  jobs_active: 0,
  contours: [
    { code: 'developer', employees: 131, processes: 42, requests: 3, risks: 40 },
    { code: 'mc', employees: 20, processes: 7, requests: 0, risks: 51 },
  ],
  ...over,
})

type Handler = (init?: RequestInit) => Response | Promise<Response>

function page(extra: Record<string, Handler> = {}, data = state()) {
  return mockApi({
    'GET /auth/me': () => json(ADMIN_BOTH),
    'GET /home/summary': () => json(developerSummary()),
    'GET /branding': () => json({ mode: 'default', version: 0 }),
    'GET /jobs?active=true': () => json([]),
    'GET /notifications': () => json({ items: [], unread: 0 }),
    'GET /admin/settings': () => json(settings()),
    'GET /public/settings': () => json({ ...settings(), contours: undefined }),
    'GET /admin/data': () => json(data),
    ...extra,
  })
}

const resets = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => init?.method === 'POST' && String(url).endsWith('/admin/data/reset'),
  )

async function openDemoDialog() {
  const section = await screen.findByTestId('settings-data')
  await userEvent.click(
    await within(section).findByRole('button', { name: 'Очистить и заполнить примером' }),
  )
  return screen.findByRole('dialog', { name: 'Очистить и заполнить примером?' })
}

describe('«Данные сервиса»', () => {
  it('без флага — пояснение и нет кнопок', async () => {
    page({}, state({ allowed: false }))
    renderApp('/developer/settings')
    const section = await screen.findByTestId('settings-data')
    expect(
      await within(section).findByText(
        'Очистка выключена на этом сервере. Её включает администратор сервера (ALLOW_DATA_RESET)',
      ),
    ).toBeVisible()
    expect(within(section).queryByRole('button')).toBeNull()
  })

  it('счётчики по контурам с названиями из me', async () => {
    page()
    renderApp('/developer/settings')
    const developer = await screen.findByRole('group', { name: 'Застройщик' })
    expect(within(developer).getByText('131')).toBeVisible()
    expect(within(developer).getByText('Сотрудники')).toBeVisible()
    expect(within(developer).getByText('42')).toBeVisible()
    expect(within(developer).getByText('Процессы')).toBeVisible()
    expect(within(developer).getByText('3')).toBeVisible()
    expect(within(developer).getByText('Заявки')).toBeVisible()
    expect(within(developer).getByText('40')).toBeVisible()
    expect(within(developer).getByText('Риски')).toBeVisible()
    const mc = screen.getByRole('group', { name: 'Управляющая компания' })
    expect(within(mc).getByText('20')).toBeVisible()
    expect(within(mc).getByText('Сотрудники')).toBeVisible()
    expect(within(mc).getByText('7')).toBeVisible()
    expect(within(mc).getByText('Процессы')).toBeVisible()
    expect(within(mc).getByText('51')).toBeVisible()
    expect(within(mc).getByText('Риски')).toBeVisible()
    expect(within(mc).queryByText('Заявки')).toBeNull()
  })

  it('кнопка окна активна только при точном слове', async () => {
    const fetchMock = page({
      'POST /admin/data/reset': () => json(state()),
    })
    renderApp('/developer/settings')
    const dialog = await openDemoDialog()
    expect(
      within(dialog).getByText('После очистки загрузится пример — вымышленная организация.'),
    ).toBeVisible()
    const field = within(dialog).getByLabelText('Введите ОЧИСТИТЬ')
    expect(field).toHaveAttribute('autocomplete', 'off')
    const confirm = within(dialog).getByRole('button', { name: 'Очистить и заполнить' })
    await userEvent.type(field, 'очистить')
    expect(confirm).toBeDisabled()
    await userEvent.clear(field)
    await userEvent.type(field, ' ОЧИСТИТЬ ')
    expect(confirm).toBeEnabled()
    await userEvent.click(confirm)
    await waitFor(() => expect(resets(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(resets(fetchMock)[0][1]?.body))).toEqual({
      mode: 'demo',
      confirm: 'ОЧИСТИТЬ',
    })
  })

  it('режим «пусто»: окно без абзаца про пример, тело mode empty', async () => {
    const fetchMock = page({ 'POST /admin/data/reset': () => json(state()) })
    renderApp('/developer/settings')
    const section = await screen.findByTestId('settings-data')
    await userEvent.click(await within(section).findByRole('button', { name: 'Очистить данные' }))
    const dialog = await screen.findByRole('dialog', { name: 'Очистить данные?' })
    expect(within(dialog).queryByText(/загрузится пример/)).toBeNull()
    await userEvent.type(within(dialog).getByLabelText('Введите ОЧИСТИТЬ'), 'ОЧИСТИТЬ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Очистить' }))
    await waitFor(() => expect(resets(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(resets(fetchMock)[0][1]?.body))).toEqual({
      mode: 'empty',
      confirm: 'ОЧИСТИТЬ',
    })
    expect(await screen.findByText('Данные очищены')).toBeVisible()
  })

  it('409 показан в окне', async () => {
    page({ 'POST /admin/data/reset': () => problem(409, 'Очистка уже идёт') })
    renderApp('/developer/settings')
    const dialog = await openDemoDialog()
    await userEvent.type(within(dialog).getByLabelText('Введите ОЧИСТИТЬ'), 'ОЧИСТИТЬ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Очистить и заполнить' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Очистка уже идёт')
    expect(screen.getByRole('dialog', { name: 'Очистить и заполнить примером?' })).toBeVisible()
  })

  it('сбой после очистки — счётчики запрошены заново', async () => {
    const fetchMock = page({
      'POST /admin/data/reset': () => problem(500, 'Внутренняя ошибка сервера'),
    })
    const states = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) => (init?.method ?? 'GET') === 'GET' && String(url).endsWith('/admin/data'),
      )
    renderApp('/developer/settings')
    const dialog = await openDemoDialog()
    expect(states()).toHaveLength(1)
    await userEvent.type(within(dialog).getByLabelText('Введите ОЧИСТИТЬ'), 'ОЧИСТИТЬ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Очистить и заполнить' }))
    expect(await within(dialog).findByRole('alert')).toBeVisible()
    await waitFor(() => expect(states()).toHaveLength(2))
  })

  it('пока идёт запрос, окно не закрывается', async () => {
    let release: (value: Response) => void = () => {}
    const fetchMock = page({
      'POST /admin/data/reset': () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderApp('/developer/settings')
    const dialog = await openDemoDialog()
    await userEvent.type(within(dialog).getByLabelText('Введите ОЧИСТИТЬ'), 'ОЧИСТИТЬ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Очистить и заполнить' }))
    const busy = await within(dialog).findByRole('button', { name: 'Очищаем…' })
    expect(busy).toBeDisabled()

    await userEvent.keyboard('{Escape}')
    await userEvent.click(dialog.parentElement as HTMLElement)
    expect(screen.getByRole('dialog', { name: 'Очистить и заполнить примером?' })).toBeVisible()
    expect(resets(fetchMock)).toHaveLength(1)
    release(json(state()))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('успех: кэш очищен, кроме me, переход на главную, сообщение', async () => {
    page({ 'POST /admin/data/reset': () => json(state()) })
    const { queryClient } = renderApp('/developer/settings')
    queryClient.setQueryData(['processes', 'tree'], { x: 1 })
    const dialog = await openDemoDialog()
    await userEvent.type(within(dialog).getByLabelText('Введите ОЧИСТИТЬ'), 'ОЧИСТИТЬ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Очистить и заполнить' }))
    expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
    expect(await screen.findByText('Данные очищены, загружен пример')).toBeVisible()
    expect(queryClient.getQueryData(ME_QUERY_KEY)).toBeTruthy()
    expect(queryClient.getQueryData(['processes', 'tree'])).toBeUndefined()
  })
})
