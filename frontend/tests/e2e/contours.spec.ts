import { expect, test, type Page } from '@playwright/test'
import { mcProcessTreeFixture, processTreeFixture } from '../fixtures/processes'

const USER = {
  login: 'hr',
  full_name: 'Тестовый специалист',
  role: 'admin',
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'viewer' },
  ],
}

interface Sent {
  path: string
  contour: string | undefined
}

/** API мокается целиком; каждый запрос запоминается вместе с заголовком X-Contour. */
async function mockApi(page: Page) {
  const sent: Sent[] = []
  let signedIn = false
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    sent.push({ path, contour })
    const json = (body: unknown) => route.fulfill({ json: body })
    if (path === '/auth/login') {
      signedIn = true
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/me')
      return signedIn ? json(USER) : route.fulfill({ status: 401, json: { detail: 'Нужен вход' } })
    // Без контура или с неизвестным контуром сервер отвечает 422 — как backend (ADR-08).
    if (contour !== 'developer' && contour !== 'mc')
      return route.fulfill({ status: 422, json: { detail: 'Неизвестный контур' } })
    if (path === '/requests') return json({ items: [], total: 0 })
    if (path === '/requests/stats')
      return json({
        requests_in_year: 0,
        total_delta_units: 0,
        total_delta_fte: 0,
        positions_undefined_norm: 0,
      })
    if (path === '/processes/tree')
      return json(contour === 'mc' ? mcProcessTreeFixture() : processTreeFixture())
    return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
  return sent
}

test('вход → переключение на УК → карта процессов УК', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/processes')

  await page.getByLabel('Логин').fill('hr')
  await page.getByLabel('Пароль').fill('секрет')
  await page.getByRole('button', { name: 'Войти' }).click()

  // старый адрес без контура → контур по умолчанию
  await expect(page).toHaveURL(/\/developer\/processes$/)
  await expect(page.getByTestId('contour-name')).toHaveText('Застройщик')
  // название процесса в перечне — кнопка «Открыть карточку процесса N «…»» (спринт 33)
  const development = page.getByRole('button', {
    name: 'Открыть карточку процесса 2.1 «Девелопмент»',
  })
  await expect(development).toBeVisible()

  await page.getByRole('tablist', { name: 'Контур' }).getByRole('tab', { name: 'УК' }).click()
  await expect(page).toHaveURL(/\/mc\/processes$/)
  await expect(page.getByTestId('contour-name')).toHaveText('Управляющая компания')
  await expect(
    page.getByRole('button', { name: 'Открыть карточку процесса 2.1 «Эксплуатация жилого фонда»' }),
  ).toBeVisible()
  await expect(development).toHaveCount(0)

  // в УК нет расчёта: меню без «Нового запроса» и «Драйверов»
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await expect(menu.getByRole('link', { name: 'Карта процессов' })).toHaveAttribute(
    'href',
    '/mc/processes',
  )
  await expect(menu.getByRole('link', { name: 'Драйверы' })).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'Новый запрос' })).toHaveCount(0)

  // без /auth, своих настроек интерфейса /me (не данные контура, спринт 25) и /public —
  // логотипа экрана входа до выбора контура (спринт 31, ADR-21)
  const domain = sent.filter(
    (item) =>
      !item.path.startsWith('/auth/') &&
      !item.path.startsWith('/me/') &&
      !item.path.startsWith('/public/'),
  )
  expect(domain.length).toBeGreaterThan(0)
  for (const item of domain) expect(['developer', 'mc']).toContain(item.contour)
  const trees = sent.filter((item) => item.path === '/processes/tree').map((item) => item.contour)
  expect(trees).toEqual(['developer', 'mc'])
})
