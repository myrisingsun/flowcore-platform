import { expect, test, type Page } from '@playwright/test'
import type { ServiceUser } from '../../src/api/users'
import { ADMIN_USER, mockApi } from './support/mockApi'

/** Роли по ADR-22: гость и пользователь — в контуре «Застройщик», не администраторы сервиса. */
const inDeveloper = (role: 'calc_user' | 'viewer') => ({
  ...ADMIN_USER,
  login: role === 'viewer' ? 'synt-guest' : 'synt-user',
  full_name: role === 'viewer' ? 'Синт-Гость' : 'Синт-Пользователь',
  role,
  is_admin: false,
  contours: [
    { code: 'developer', name: 'Застройщик', short_name: 'Застройщик', org_name: null, role },
  ],
})

/** Разделы, которые гость видит только для чтения (ADR-22); «Новый запрос» — только с правкой. */
const READ_ITEMS = ['Юридические должности', 'Задания']
const EDIT_ITEMS = ['Новый запрос', ...READ_ITEMS]

/**
 * Поверх общего мок-роутера: вход и пользователи сервиса в памяти (только синтетические
 * логины и ФИО). `POST /admin/users` добавляет запись, `DELETE` отключает.
 */
async function mockUsers(page: Page, user: object = ADMIN_USER) {
  await mockApi(page, { signedIn: false })
  const users: ServiceUser[] = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      login: 'hr',
      full_name: 'Синт-Администратор',
      is_admin: true,
      is_active: true,
      roles: {},
      locked: false,
      created_at: '2026-12-01T10:00:00Z',
    },
  ]
  const sent: Array<{ method: string; path: string; body: unknown }> = []
  let signedIn = false
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/login') {
      signedIn = true
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/me') return signedIn ? json(user) : json({ detail: 'Нужен вход' }, 401)
    if (!path.startsWith('/admin/users') && path !== '/auth/password') return route.fallback()
    sent.push({ method, path, body: request.postDataJSON() as unknown })
    if (path === '/auth/password') return route.fulfill({ status: 204 })
    if (path === '/admin/users' && method === 'GET')
      return json(
        url.searchParams.get('include_inactive') === 'true'
          ? users
          : users.filter((u) => u.is_active),
      )
    if (path === '/admin/users' && method === 'POST') {
      const body = request.postDataJSON() as Partial<ServiceUser>
      if (users.some((u) => u.login === body.login)) return json({ detail: 'Логин уже занят' }, 409)
      const created: ServiceUser = {
        id: `00000000-0000-4000-8000-00000000010${users.length}`,
        login: String(body.login),
        full_name: body.full_name ?? null,
        is_admin: Boolean(body.is_admin),
        is_active: true,
        roles: body.roles ?? {},
        locked: false,
        created_at: '2026-12-04T10:00:00Z',
      }
      users.push(created)
      return json(created, 201)
    }
    const one = /^\/admin\/users\/([^/]+)$/.exec(path)
    const target = one ? users.find((u) => u.id === one[1]) : undefined
    if (target && method === 'DELETE') {
      if (target.login === 'hr')
        return json({ detail: 'Нельзя отключить свою учётную запись' }, 409)
      target.is_active = false
      return route.fulfill({ status: 204 })
    }
    return json({ detail: 'Не найдено' }, 404)
  })
  return sent
}

async function signIn(page: Page, path = '/developer/requests') {
  await page.goto(path)
  await page.getByLabel('Логин').fill('synt-login')
  await page.getByLabel('Пароль').fill('синт-пароль')
  await page.getByRole('button', { name: 'Войти' }).click()
  await expect(page.getByTestId('contour-name')).toHaveText('Застройщик')
}

const menu = (page: Page) => page.getByRole('navigation', { name: 'Основное меню' })

test('администратор: «Пользователи» → создание «Синт-пользователя» → отключение', async ({
  page,
}) => {
  const sent = await mockUsers(page)
  await signIn(page)
  await expect(page.getByRole('banner').getByText('Администратор', { exact: true })).toBeVisible()
  await menu(page).getByRole('link', { name: 'Пользователи' }).click()
  await expect(page).toHaveURL(/\/developer\/users$/)
  const table = page.getByRole('table', { name: 'Пользователи' })
  await expect(table.getByRole('cell', { name: 'hr', exact: true })).toBeVisible()
  // своя строка: сброс пароля недоступен (свой пароль — «Сменить пароль» в профиле)
  const own = table.getByRole('row').filter({ hasText: 'Синт-Администратор' })
  await expect(own.getByRole('button', { name: 'Изменить: hr' })).toBeVisible()
  await expect(own.getByRole('button', { name: /^Сбросить пароль/ })).toHaveCount(0)

  await page.getByRole('button', { name: 'Добавить пользователя' }).click()
  const dialog = page.getByRole('dialog', { name: 'Новый пользователь' })
  // логин — латиница, цифры и «._@-»: кириллица и пробел отклоняются без запроса
  await dialog.getByLabel('Логин').fill('синт 001')
  await dialog.getByLabel('Пароль').fill('синт-пароль-1')
  await dialog.getByRole('button', { name: 'Создать' }).click()
  await expect(
    dialog.getByText('Логин: латинские буквы, цифры, точка, дефис, подчёркивание, @'),
  ).toBeVisible()
  expect(sent.filter((r) => r.method === 'POST')).toHaveLength(0)
  await dialog.getByLabel('Пароль').fill('')
  await dialog.getByLabel('Логин').fill('synt-001')
  await dialog.getByLabel('ФИО').fill('Синт-Пользователь Один')
  await dialog.getByLabel('Застройщик').selectOption({ label: 'Пользователь' })
  await dialog.getByLabel('Управляющая компания').selectOption({ label: 'Гость' })
  await dialog.getByLabel('Пароль').fill('синт-пароль-1')
  await dialog.getByRole('button', { name: 'Создать' }).click()
  await expect(dialog).toHaveCount(0)
  const created = table.getByRole('row').filter({ hasText: 'synt-001' })
  await expect(created).toContainText('Застройщик: Пользователь · УК: Гость')
  await expect(created).toContainText('Активен')
  // ФИО — только в таблице: не в адресе страницы и не в localStorage
  expect(page.url()).not.toContain('Синт')
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Синт')

  // повтор логина — 409 с текстом сервера
  await page.getByRole('button', { name: 'Добавить пользователя' }).click()
  await dialog.getByLabel('Логин').fill('synt-001')
  await dialog.getByLabel('Пароль').fill('синт-пароль-1')
  await dialog.getByRole('button', { name: 'Создать' }).click()
  await expect(dialog.getByText('Логин уже занят')).toBeVisible()
  await dialog.getByRole('button', { name: 'Отмена' }).click()

  await created.getByRole('button', { name: 'Отключить: synt-001' }).click()
  const confirm = page.getByRole('dialog', { name: 'Отключить пользователя?' })
  await confirm.getByRole('button', { name: 'Отключить' }).click()
  await expect(table.getByRole('row').filter({ hasText: 'synt-001' })).toHaveCount(0)
  await page.getByRole('switch', { name: 'Показать отключённых' }).check()
  await expect(table.getByRole('row').filter({ hasText: 'synt-001' })).toContainText('Отключён')
  expect(sent.filter((r) => r.method === 'DELETE')).toHaveLength(1)
})

test('гость: разделы и колокольчик для чтения, без правки; «Пользователи» недоступны', async ({
  page,
}) => {
  const sent = await mockUsers(page, inDeveloper('viewer'))
  await signIn(page)
  await expect(page.getByRole('banner').getByText('Гость', { exact: true })).toBeVisible()
  await expect(page.getByText('ЧС-2026-001').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Новый запрос' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Уведомления/ })).toBeVisible()
  for (const name of ['Новый запрос', 'Пользователи'])
    await expect(menu(page).getByRole('link', { name })).toHaveCount(0)
  for (const name of [...READ_ITEMS, 'Журнал изменений'])
    await expect(menu(page).getByRole('link', { name })).toBeVisible()

  // «Настройки сервиса» гостю не видны
  await expect(menu(page).getByRole('link', { name: 'Настройки сервиса' })).toHaveCount(0)
  // «Задания» — без отмены
  await menu(page).getByRole('link', { name: 'Задания' }).click()
  await expect(page.getByRole('heading', { name: 'Задания', level: 2 })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Отменить/ })).toHaveCount(0)
  // «Юридические должности» — без загрузки файла связки и формирования ДИ
  await menu(page).getByRole('link', { name: 'Юридические должности' }).click()
  await expect(page.getByRole('heading', { name: 'Юридические должности', level: 2 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Скачать шаблон' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить должность' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Сформировать ДИ/ })).toHaveCount(0)

  await page.goto('/developer/users')
  await expect(page).toHaveURL(/\/developer$/)
  expect(sent.some((r) => r.path.startsWith('/admin/users'))).toBe(false)

  // свой пароль может сменить и гость
  await page.getByRole('button', { name: 'Сменить пароль' }).click()
  const dialog = page.getByRole('dialog', { name: 'Смена пароля' })
  await dialog.getByLabel('Текущий пароль').fill('синт-пароль')
  await dialog.getByLabel('Новый пароль', { exact: true }).fill('синт-новый-1')
  await dialog.getByLabel('Повторите новый пароль').fill('синт-новый-1')
  await dialog.getByRole('button', { name: 'Сменить пароль' }).click()
  await expect(page.getByText('Пароль изменён')).toBeVisible()
  expect(sent.filter((r) => r.path === '/auth/password')).toHaveLength(1)
})

test('пользователь: правка доступна, «Пользователей» нет', async ({ page }) => {
  await mockUsers(page, inDeveloper('calc_user'))
  await signIn(page)
  await expect(page.getByRole('banner').getByText('Пользователь', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Новый запрос' })).toBeVisible()
  for (const name of EDIT_ITEMS) await expect(menu(page).getByRole('link', { name })).toBeVisible()
  await expect(menu(page).getByRole('link', { name: 'Пользователи' })).toHaveCount(0)
})
