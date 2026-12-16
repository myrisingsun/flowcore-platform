import { expect, test, type Page } from '@playwright/test'
import { applyFixture, reimportFixture, snapshotBriefFixture, TREE } from '../fixtures/riskExport'
import { LEGAL_ENTITIES, riskListFixture } from '../fixtures/riskMatrix'
import { briefFixture } from '../fixtures/riskMethodology'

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

/** API в памяти: обратная загрузка → дифф → применение; данные рисков мока — контура УК. */
async function mockApi(page: Page) {
  const applied: unknown[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    if (path === '/structure/tree') return json(TREE)
    if (path === '/risk/snapshots') return json([snapshotBriefFixture()])
    if (path === '/risk/methodology/versions') return json([briefFixture()])
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
    if (path === '/risk/risks') return json(riskListFixture(6))
    if (path === '/risk/exports/reimport' && method === 'POST') return json(reimportFixture(), 201)
    if (path === '/risk/exports/reimport/7/apply' && method === 'POST') {
      applied.push(request.postDataJSON())
      return json(applyFixture({ applied: 3, actions_created: [] }))
    }
    if (path === '/requests') return json({ items: [], total: 0 })
    return json({ detail: 'Не найдено' }, 404)
  })
  return { applied }
}

test('Риски → Выгрузка и загрузка: файл → дифф → применить выбранное', async ({ page }) => {
  const api = await mockApi(page)
  await page.goto('/mc/risk-exports')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await expect(menu.getByRole('link', { name: 'Выгрузка и загрузка' })).toBeVisible()

  await page.getByLabel('Файл: Выгрузка v3+ с правками').setInputFiles({
    name: 'матрица_v3+_правки.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const diff = page.getByRole('table', { name: 'Дифф обратной загрузки' })
  await expect(diff).toBeVisible()

  const conflict = diff.locator('tr[data-conflict="true"]')
  await expect(conflict).toHaveCount(1)
  await expect(conflict.getByText('Конфликт')).toBeVisible()
  await expect(page.getByLabel('Применить: Риск R-02 · Сценарий')).not.toBeChecked()
  await expect(page.getByLabel('Применить: Риск R-03 · Статус')).toBeDisabled()
  await expect(page.getByLabel('Применить: Риск R-08 · Оценка')).toBeChecked()

  await page.getByLabel('Применить: Риск R-08 · Проверить пломбы счётчиков').uncheck()
  await page.getByRole('button', { name: 'Применить выбранное' }).click()

  const result = page.getByRole('status', { name: 'Итог применения' })
  await expect(result.getByText('Применено элементов: 3')).toBeVisible()
  expect(api.applied).toEqual([{ items: [11, 14, 15] }])
  await expect(page.getByRole('button', { name: 'Применить выбранное' })).toBeDisabled()
})
