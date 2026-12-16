import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServiceUser } from '../src/api/users'
import { setContour } from '../src/api/contour'
import { json, problem, renderApp, testUser, type TestRole } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  setContour(null)
})

/** Пользователи сервиса — только синтетические логины и ФИО. */
function serviceUser(over: Partial<ServiceUser> = {}): ServiceUser {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    login: 'synt-user',
    full_name: 'Синт-Пользователь Один',
    is_admin: false,
    is_active: true,
    roles: { developer: 'calc_user', mc: 'viewer' },
    locked: false,
    created_at: '2026-12-01T10:00:00Z',
    ...over,
  }
}

const USERS: ServiceUser[] = [
  serviceUser({
    id: '00000000-0000-4000-8000-000000000100',
    login: 'synt-admin',
    full_name: 'Синт-Администратор',
    is_admin: true,
    roles: {},
  }),
  serviceUser(),
  serviceUser({
    id: '00000000-0000-4000-8000-000000000102',
    login: 'synt-guest',
    full_name: null,
    roles: { mc: 'viewer' },
    locked: true,
  }),
]

const DISABLED = serviceUser({
  id: '00000000-0000-4000-8000-000000000103',
  login: 'synt-old',
  full_name: 'Синт-Отключённый',
  is_active: false,
})

type Handler = (init?: RequestInit) => Response | Promise<Response>

/**
 * Мок API: ключ — «МЕТОД /путь?query»; неизвестный адрес — 404 (разделы вне теста), каждый
 * запрос запоминается.
 */
function server(handlers: Record<string, Handler>, user = testUser('admin', ['developer', 'mc'])) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/v1', '')}`
    if (key === 'GET /auth/me') return json(user)
    if (key === 'GET /me/ui-preferences?prefix=table:') return json([])
    const handler = handlers[key]
    return handler ? handler(init) : problem(404, 'Не найдено')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

type FetchMock = ReturnType<typeof server>

const requests = (fetchMock: FetchMock, method: string, path: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url) === `/api/v1${path}` && (init?.method ?? 'GET') === method,
  )

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>

const menu = () => screen.findByRole('navigation', { name: 'Основное меню' })
const row = (table: HTMLElement, login: string) =>
  within(table).getByRole('cell', { name: login }).closest('tr') as HTMLElement

describe('меню по ролям (ADR-22)', () => {
  const EDIT_ITEMS = ['Юридические должности', 'Реестр рисков', 'Методология', 'Задания']

  it('гость: разделы для чтения и колокольчик есть, «Пользователей» нет', async () => {
    const fetchMock = server({}, testUser('viewer', ['mc']))
    renderApp('/mc/audit')
    const nav = await menu()
    expect(within(nav).getByRole('link', { name: 'Журнал изменений' })).toBeInTheDocument()
    for (const name of EDIT_ITEMS)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'Пользователи' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('banner')).getByText('Гость')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^Уведомления/ })).toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('пользователь: все пункты правки, но без «Пользователей»', async () => {
    server({}, testUser('calc_user', ['mc']))
    renderApp('/mc/audit')
    const nav = await menu()
    for (const name of EDIT_ITEMS)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'Пользователи' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('banner')).getByText('Пользователь')).toBeInTheDocument()
  })

  it('администратор: «Пользователи» в «Администрировании»', async () => {
    server({ 'GET /admin/users?include_inactive=false': () => json(USERS) })
    renderApp('/mc/audit')
    const nav = await menu()
    for (const name of EDIT_ITEMS)
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Пользователи' })).toHaveAttribute(
      'href',
      '/mc/users',
    )
    expect(within(screen.getByRole('banner')).getByText('Администратор')).toBeInTheDocument()
  })

  it.each<TestRole>(['calc_user', 'viewer'])(
    '%s: прямой адрес «Пользователей» — главная, запросов к /admin/users нет',
    async (role) => {
      const fetchMock = server({}, testUser(role, ['developer']))
      renderApp('/developer/users')
      await screen.findByText(/Вы вошли как/)
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/admin/users'))).toBe(false)
    },
  )
})

describe('«Администрирование → Пользователи»', () => {
  it('таблица: логин, ФИО, роли по контурам, статус; ФИО не в адресе', async () => {
    server({ 'GET /admin/users?include_inactive=false': () => json(USERS) })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    const admin = row(table, 'synt-admin')
    expect(within(admin).getByText('Синт-Администратор')).toBeInTheDocument()
    expect(within(admin).getByText('Администратор')).toBeInTheDocument()
    expect(within(admin).getByText('Активен')).toBeInTheDocument()
    const user = row(table, 'synt-user')
    expect(within(user).getByText('Застройщик: Пользователь · УК: Гость')).toBeInTheDocument()
    const guest = row(table, 'synt-guest')
    expect(within(guest).getByText('УК: Гость')).toBeInTheDocument()
    expect(within(guest).getByText('Заблокирован')).toBeInTheDocument()
    expect(within(guest).getByText('—')).toBeInTheDocument()
    expect(window.location.href).not.toContain('Синт')
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('Синт')
  })

  it('«Показать отключённых» — запрос с include_inactive=true и кнопка «Включить»', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'GET /admin/users?include_inactive=true': () => json([...USERS, DISABLED]),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('switch', { name: 'Показать отключённых' }))
    const old = row(await screen.findByRole('table', { name: 'Пользователи' }), 'synt-old')
    expect(within(old).getByText('Отключён')).toBeInTheDocument()
    expect(within(old).getByRole('button', { name: 'Включить: synt-old' })).toBeInTheDocument()
    expect(within(old).queryByRole('button', { name: /Изменить/ })).not.toBeInTheDocument()
    expect(requests(fetchMock, 'GET', '/admin/users?include_inactive=true')).toHaveLength(1)
  })

  it('создание: роли по контурам, пароль ≥ 8, список перечитывается', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'POST /admin/users': (init) => json(serviceUser({ login: String(bodyOf(init).login) }), 201),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('button', { name: 'Добавить пользователя' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый пользователь' })
    await userEvent.type(within(dialog).getByLabelText('Логин'), 'synt-new')
    await userEvent.type(within(dialog).getByLabelText('ФИО'), 'Синт-Новый')
    await userEvent.selectOptions(within(dialog).getByLabelText('Застройщик'), 'Пользователь')
    await userEvent.selectOptions(within(dialog).getByLabelText('Управляющая компания'), 'Гость')
    await userEvent.type(within(dialog).getByLabelText('Пароль'), 'корот')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    expect(await within(dialog).findByText('Пароль — не короче 8 символов')).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/admin/users')).toHaveLength(0)

    await userEvent.type(within(dialog).getByLabelText('Пароль'), '-синт-123')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const [[, init]] = requests(fetchMock, 'POST', '/admin/users')
    expect(bodyOf(init)).toEqual({
      login: 'synt-new',
      full_name: 'Синт-Новый',
      password: 'корот-синт-123',
      is_admin: false,
      roles: { developer: 'calc_user', mc: 'viewer' },
    })
    expect(await screen.findByText('Пользователь synt-new создан')).toBeInTheDocument()
    await waitFor(() =>
      expect(requests(fetchMock, 'GET', '/admin/users?include_inactive=false')).toHaveLength(2),
    )
  })

  it('администратор сервиса: выбор ролей скрыт, roles пустые', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'POST /admin/users': () => json(serviceUser({ login: 'synt-boss', is_admin: true }), 201),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('button', { name: 'Добавить пользователя' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый пользователь' })
    await userEvent.type(within(dialog).getByLabelText('Логин'), 'synt-boss')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Администратор сервиса' }))
    expect(within(dialog).queryByLabelText('Застройщик')).not.toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Пароль'), 'синт-пароль-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/admin/users')).toHaveLength(1))
    const [[, init]] = requests(fetchMock, 'POST', '/admin/users')
    expect(bodyOf(init)).toMatchObject({ login: 'synt-boss', is_admin: true, roles: {} })
    expect(bodyOf(init).full_name).toBeNull()
  })

  it('логин: только латиница, цифры и «._@-» — иначе ошибка у поля без запроса', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'POST /admin/users': () => json(serviceUser({ login: 'Synt.User_1@corp-x' }), 201),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('button', { name: 'Добавить пользователя' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый пользователь' })
    expect(
      within(dialog).getByText(
        'Латинские буквы, цифры, точка, дефис, подчёркивание, @. Регистр букв не различается.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Логин')).toHaveAttribute('maxlength', '100')
    await userEvent.type(within(dialog).getByLabelText('Логин'), 'синт пользователь')
    await userEvent.type(within(dialog).getByLabelText('Пароль'), 'синт-пароль-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    expect(
      await within(dialog).findByText(
        'Логин: латинские буквы, цифры, точка, дефис, подчёркивание, @',
      ),
    ).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/admin/users')).toHaveLength(0)

    await userEvent.clear(within(dialog).getByLabelText('Логин'))
    await userEvent.type(within(dialog).getByLabelText('Логин'), 'Synt.User_1@corp-x')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    await waitFor(() => expect(requests(fetchMock, 'POST', '/admin/users')).toHaveLength(1))
    const [[, init]] = requests(fetchMock, 'POST', '/admin/users')
    expect(bodyOf(init).login).toBe('Synt.User_1@corp-x')
  })

  it('занятый логин (409) — текст сервера у поля «Логин», окно открыто', async () => {
    server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'POST /admin/users': () => problem(409, 'Логин уже занят'),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('button', { name: 'Добавить пользователя' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новый пользователь' })
    await userEvent.type(within(dialog).getByLabelText('Логин'), 'synt-user')
    await userEvent.type(within(dialog).getByLabelText('Пароль'), 'синт-пароль-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Создать' }))
    expect(await within(dialog).findByText('Логин уже занят')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Логин')).toHaveAttribute('aria-invalid', 'true')
  })

  it('правка: снятие доступа к контуру — null, ФИО можно очистить', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'PATCH /admin/users/00000000-0000-4000-8000-000000000101': () => json(serviceUser()),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Изменить: synt-user' }))
    const dialog = await screen.findByRole('dialog', { name: 'Пользователь synt-user' })
    expect(within(dialog).queryByLabelText('Логин')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Пароль')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Застройщик')).toHaveValue('calc_user')
    await userEvent.clear(within(dialog).getByLabelText('ФИО'))
    await userEvent.selectOptions(
      within(dialog).getByLabelText('Управляющая компания'),
      'Нет доступа',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const [[, init]] = requests(
      fetchMock,
      'PATCH',
      '/admin/users/00000000-0000-4000-8000-000000000101',
    )
    expect(bodyOf(init)).toEqual({
      full_name: '',
      is_admin: false,
      roles: { developer: 'calc_user', mc: null },
    })
  })

  it('правка: 409 про последнего администратора — текст сервера в окне', async () => {
    server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'PATCH /admin/users/00000000-0000-4000-8000-000000000100': () =>
        problem(409, 'Нельзя снять права администратора со своей учётной записи'),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Изменить: synt-admin' }))
    const dialog = await screen.findByRole('dialog', { name: 'Пользователь synt-admin' })
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Администратор сервиса' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Нельзя снять права администратора со своей учётной записи',
    )
  })

  it('отключение: подтверждение, «Отмена» — без запроса, затем DELETE', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'DELETE /admin/users/00000000-0000-4000-8000-000000000101': () =>
        new Response(null, { status: 204 }),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Отключить: synt-user' }))
    let dialog = await screen.findByRole('dialog', { name: 'Отключить пользователя?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)

    await userEvent.click(within(table).getByRole('button', { name: 'Отключить: synt-user' }))
    dialog = await screen.findByRole('dialog', { name: 'Отключить пользователя?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отключить' }))
    expect(await screen.findByText('Пользователь synt-user отключён')).toBeInTheDocument()
    expect(
      requests(fetchMock, 'DELETE', '/admin/users/00000000-0000-4000-8000-000000000101'),
    ).toHaveLength(1)
  })

  it('отключение: 409 сервера — текст в окне подтверждения', async () => {
    server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'DELETE /admin/users/00000000-0000-4000-8000-000000000100': () =>
        problem(409, 'Нельзя отключить свою учётную запись'),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Отключить: synt-admin' }))
    const dialog = await screen.findByRole('dialog', { name: 'Отключить пользователя?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отключить' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Нельзя отключить свою учётную запись',
    )
  })

  it('включение — PATCH is_active: true', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'GET /admin/users?include_inactive=true': () => json([...USERS, DISABLED]),
      'PATCH /admin/users/00000000-0000-4000-8000-000000000103': () =>
        json({ ...DISABLED, is_active: true }),
    })
    renderApp('/developer/users')
    await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(screen.getByRole('switch', { name: 'Показать отключённых' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Включить: synt-old' }))
    const dialog = await screen.findByRole('dialog', { name: 'Включить пользователя?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Включить' }))
    await waitFor(() =>
      expect(
        requests(fetchMock, 'PATCH', '/admin/users/00000000-0000-4000-8000-000000000103'),
      ).toHaveLength(1),
    )
    const [[, init]] = requests(
      fetchMock,
      'PATCH',
      '/admin/users/00000000-0000-4000-8000-000000000103',
    )
    expect(bodyOf(init)).toEqual({ is_active: true })
  })

  it('своя запись: флаг «Администратор сервиса» не снимается, правка сохраняет is_admin', async () => {
    const self = serviceUser({
      id: testUser('admin').id,
      login: 'synt-self',
      full_name: 'Синт-Я',
      is_admin: true,
      roles: {},
    })
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json([self, ...USERS]),
      [`PATCH /admin/users/${self.id}`]: () => json(self),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Изменить: synt-self' }))
    const dialog = await screen.findByRole('dialog', { name: 'Пользователь synt-self' })
    const flag = within(dialog).getByRole('switch', { name: 'Администратор сервиса' })
    expect(flag).toBeChecked()
    expect(flag).toBeDisabled()
    expect(flag).toHaveAccessibleDescription('Свои права администратора снять нельзя')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(requests(fetchMock, 'PATCH', `/admin/users/${self.id}`)).toHaveLength(1),
    )
    const [[, init]] = requests(fetchMock, 'PATCH', `/admin/users/${self.id}`)
    expect(bodyOf(init)).toEqual({ full_name: 'Синт-Я', is_admin: true })
  })

  it('чужая запись администратора: флаг можно снять, подсказки нет', async () => {
    server({ 'GET /admin/users?include_inactive=false': () => json(USERS) })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(within(table).getByRole('button', { name: 'Изменить: synt-admin' }))
    const dialog = await screen.findByRole('dialog', { name: 'Пользователь synt-admin' })
    expect(within(dialog).getByRole('switch', { name: 'Администратор сервиса' })).toBeEnabled()
    expect(
      within(dialog).queryByText('Свои права администратора снять нельзя'),
    ).not.toBeInTheDocument()
  })

  it('своя строка: без «Сбросить пароль» и «Отключить» — свой пароль меняется в профиле', async () => {
    const self = serviceUser({
      id: testUser('admin').id,
      login: 'synt-self',
      full_name: 'Синт-Я',
      is_admin: true,
      roles: {},
    })
    server({ 'GET /admin/users?include_inactive=false': () => json([self, ...USERS]) })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    const own = row(table, 'synt-self')
    expect(within(own).getByRole('button', { name: 'Изменить: synt-self' })).toBeInTheDocument()
    expect(within(own).queryByRole('button', { name: /^Сбросить пароль/ })).not.toBeInTheDocument()
    expect(within(own).queryByRole('button', { name: /^Отключить/ })).not.toBeInTheDocument()
    expect(
      within(row(table, 'synt-admin')).getByRole('button', { name: 'Отключить: synt-admin' }),
    ).toBeInTheDocument()
    expect(
      within(row(table, 'synt-admin')).getByRole('button', { name: 'Сбросить пароль: synt-admin' }),
    ).toBeInTheDocument()
  })

  it('сброс пароля: новый пароль ≥ 8 → POST /password', async () => {
    const fetchMock = server({
      'GET /admin/users?include_inactive=false': () => json(USERS),
      'POST /admin/users/00000000-0000-4000-8000-000000000102/password': () =>
        new Response(null, { status: 204 }),
    })
    renderApp('/developer/users')
    const table = await screen.findByRole('table', { name: 'Пользователи' })
    await userEvent.click(
      within(table).getByRole('button', { name: 'Сбросить пароль: synt-guest' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Сброс пароля: synt-guest' })
    await userEvent.type(within(dialog).getByLabelText('Новый пароль'), 'синт-пароль-2')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сбросить пароль' }))
    expect(await screen.findByText('Пароль synt-guest сброшен')).toBeInTheDocument()
    const [[, init]] = requests(
      fetchMock,
      'POST',
      '/admin/users/00000000-0000-4000-8000-000000000102/password',
    )
    expect(bodyOf(init)).toEqual({ password: 'синт-пароль-2' })
  })
})

describe('«Сменить пароль» в профиле', () => {
  async function openDialog() {
    await userEvent.click(await screen.findByRole('button', { name: 'Сменить пароль' }))
    return screen.findByRole('dialog', { name: 'Смена пароля' })
  }

  it('гостю тоже доступно; проверки на клиенте: длина и совпадение', async () => {
    const fetchMock = server({}, testUser('viewer', ['developer']))
    renderApp('/developer/audit')
    const dialog = await openDialog()
    await userEvent.type(within(dialog).getByLabelText('Текущий пароль'), 'синт-старый')
    await userEvent.type(within(dialog).getByLabelText('Новый пароль'), 'синт')
    await userEvent.type(within(dialog).getByLabelText('Повторите новый пароль'), 'другой')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сменить пароль' }))
    expect(
      await within(dialog).findByText('Новый пароль — не короче 8 символов'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Пароли не совпадают')).toBeInTheDocument()
    expect(requests(fetchMock, 'POST', '/auth/password')).toHaveLength(0)
  })

  it('неверный текущий пароль (400) — текст сервера у поля', async () => {
    server({
      'POST /auth/password': () => problem(400, 'Текущий пароль указан неверно'),
    })
    renderApp('/developer/audit')
    const dialog = await openDialog()
    await userEvent.type(within(dialog).getByLabelText('Текущий пароль'), 'синт-неверный')
    await userEvent.type(within(dialog).getByLabelText('Новый пароль'), 'синт-новый-1')
    await userEvent.type(within(dialog).getByLabelText('Повторите новый пароль'), 'синт-новый-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сменить пароль' }))
    expect(await within(dialog).findByText('Текущий пароль указан неверно')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Текущий пароль')).toHaveAttribute('aria-invalid', 'true')
  })

  it('блокировка (423) — общий текст сервера', async () => {
    server({
      'POST /auth/password': () => problem(423, 'Вход временно заблокирован'),
    })
    renderApp('/developer/audit')
    const dialog = await openDialog()
    await userEvent.type(within(dialog).getByLabelText('Текущий пароль'), 'синт-неверный')
    await userEvent.type(within(dialog).getByLabelText('Новый пароль'), 'синт-новый-1')
    await userEvent.type(within(dialog).getByLabelText('Повторите новый пароль'), 'синт-новый-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сменить пароль' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Вход временно заблокирован')
  })

  it('успех: POST /auth/password, окно закрывается, сессия продолжается', async () => {
    const fetchMock = server({
      'POST /auth/password': () => new Response(null, { status: 204 }),
    })
    renderApp('/developer/audit')
    const dialog = await openDialog()
    await userEvent.type(within(dialog).getByLabelText('Текущий пароль'), 'синт-старый')
    await userEvent.type(within(dialog).getByLabelText('Новый пароль'), 'синт-новый-1')
    await userEvent.type(within(dialog).getByLabelText('Повторите новый пароль'), 'синт-новый-1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сменить пароль' }))
    expect(await screen.findByText('Пароль изменён')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const [[, init]] = requests(fetchMock, 'POST', '/auth/password')
    expect(bodyOf(init)).toEqual({
      current_password: 'синт-старый',
      new_password: 'синт-новый-1',
    })
    expect(screen.getByRole('navigation', { name: 'Основное меню' })).toBeInTheDocument()
  })
})
