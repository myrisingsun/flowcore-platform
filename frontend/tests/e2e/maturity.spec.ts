import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { devOverview, LEVELS, topOverview, withLevels } from '../fixtures/maturity'
import { processTreeFixture } from '../fixtures/processes'

const USER = {
  login: 'analyst',
  full_name: 'Тестовый аналитик',
  role: 'calc_user',
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'calc_user',
    },
  ],
}

interface Sent {
  path: string
  contour: string | undefined
}

/** API мокается целиком; каждый запрос запоминается вместе с заголовком X-Contour. */
async function mockApi(page: Page) {
  const sent: Sent[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '') + url.search
    const contour = request.headers()['x-contour']
    sent.push({ path, contour })
    const json = (body: unknown) => route.fulfill({ json: body })
    if (path === '/auth/me') return json(USER)
    if (contour !== 'developer')
      return route.fulfill({ status: 422, json: { detail: 'Неизвестный контур' } })
    switch (path) {
      case '/processes/tree':
        return json(withLevels(processTreeFixture(), { '1.1': 3, '2.2': 4 }))
      case '/maturity/levels':
        return json(LEVELS)
      case '/maturity/processes':
        return json(topOverview())
      case '/maturity/processes?parent=2.1':
        return json(devOverview())
      default:
        return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
    }
  })
  return sent
}

test('«Зрелость процессов» → провалиться в ось → PDF скачан', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/developer/requests')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await menu.getByRole('link', { name: 'Зрелость процессов' }).click()
  await expect(page).toHaveURL(/\/developer\/maturity$/)

  const chart = page.getByRole('img', { name: /^Зрелость процессов:/ })
  await expect(chart).toHaveAttribute('data-view', 'radar')
  await expect(page.getByText('оценено 0 из 2')).toBeVisible()

  // клик по подписи оси паутинки
  await chart.locator('[data-axis="2.1"] text').click()
  await expect(page).toHaveURL(/\/developer\/maturity\?parent=2\.1$/)
  await expect(
    page.getByRole('navigation', { name: 'Путь' }).getByText('2.1 Девелопмент'),
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('cell', { name: 'Поиск земельных участков' })).toBeVisible()

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Зрелость_процессов_2.1.pdf')
  const bytes = readFileSync(await download.path())
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  const raw = bytes.toString('latin1')
  expect(raw).toContain('/BaseFont /Open#20Sans')
  expect(raw).toContain('/ToUnicode')

  // без /auth и своих настроек интерфейса /me (не данные контура, спринт 25)
  const domain = sent.filter(
    (item) => !item.path.startsWith('/auth/') && !item.path.startsWith('/me/'),
  )
  expect(domain.some((item) => item.path === '/maturity/processes?parent=2.1')).toBe(true)
  for (const item of domain) expect(item.contour).toBe('developer')
})
