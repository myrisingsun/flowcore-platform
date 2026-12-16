import { expect, test, type Page } from '@playwright/test'
import { riskImportFixture } from '../fixtures/risk'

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
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'admin' },
  ],
}

/** API мокается целиком; модуль рисков отвечает в обоих контурах (ADR-09, ADR-39). */
async function mockApi(page: Page) {
  const uploads: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown) => route.fulfill({ json: body })
    if (path === '/auth/me') return json(USER)
    if (path === '/risk/imports/v3' && request.method() === 'POST') {
      uploads.push(contour ?? '')
      return route.fulfill({ status: 201, json: riskImportFixture() })
    }
    if (path === '/risk/imports') return json([])
    if (path === '/imports/org' || path === '/imports/processes') return json([])
    if (path === '/requests') return json({ items: [], total: 0 })
    if (path === '/requests/stats')
      return json({
        requests_in_year: 0,
        total_delta_units: 0,
        total_delta_fte: 0,
        positions_undefined_norm: 0,
      })
    return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
  return uploads
}

test('оба контура → Загрузки → матрица v3 → отчёт импорта в своём контуре', async ({ page }) => {
  const uploads = await mockApi(page)
  await page.goto('/developer/imports')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await expect(menu.getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
    'href',
    '/developer/imports#risk-matrix',
  )
  await expect(page.getByLabel('Файл: Матрица рисков v3')).toBeAttached()

  await page.getByRole('tablist', { name: 'Контур' }).getByRole('tab', { name: 'УК' }).click()
  await expect(page).toHaveURL(/\/mc\/imports$/)
  await menu.getByRole('link', { name: 'Матрица рисков v3' }).click()
  await expect(page).toHaveURL(/\/mc\/imports#risk-matrix$/)
  const zone = page.locator('#risk-matrix')
  await expect(zone).toBeInViewport()
  await expect(zone.getByText('Матрица рисков v3', { exact: true })).toBeVisible()

  await page.getByLabel('Файл: Матрица рисков v3').setInputFiles({
    name: 'матрица_v3.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const report = page.getByRole('region', { name: 'Отчёт импорта матрицы рисков' })
  await expect(report).toBeVisible()
  expect(uploads).toEqual(['mc'])

  const zones = report.getByRole('group', { name: 'Зоны риска' })
  await expect(zones.getByText('Жёлтая: 33')).toBeVisible()
  await expect(zones.getByText('Красная: 0')).toBeVisible()
  await expect(report.getByRole('cell', { name: '3. Реестр рисков' }).first()).toBeVisible()
  await report.getByText('Процессы: 2').click()
  await expect(report.getByText('R-03 · УК 9.9.1')).toBeVisible()
  await expect(report.getByText('[уточнить]')).toBeVisible()
})
