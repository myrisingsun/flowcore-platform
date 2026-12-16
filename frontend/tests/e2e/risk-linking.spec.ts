import { expect, test, type Page } from '@playwright/test'
import type { RiskCard } from '../../src/api/riskMatrix'
import { GD, linkingReportFixture, relinkFixture } from '../fixtures/riskLinking'
import {
  CATEGORIES,
  LEGAL_ENTITIES,
  ORIGINS,
  riskCardFixture,
  SOURCES,
  STATUSES,
} from '../fixtures/riskMatrix'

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

/**
 * Сервер увязки в памяти: отчёт с владельцем «ГД» у R-01; сопоставление с должностью
 * ставит её владельцем R-01 и убирает текст из отчёта.
 */
async function mockApi(page: Page) {
  const sent: Array<{ method: string; path: string; body: unknown }> = []
  let card: RiskCard = riskCardFixture({ owner_text: 'ГД' })
  let report = linkingReportFixture()
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    sent.push({ method, path, body: method === 'GET' ? null : request.postDataJSON() })

    if (path === '/risk/linking/report') return json(report)
    if (path === '/risk/linking/aliases') return json([])
    if (path === '/risk/positions') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return json(GD.name?.toLowerCase().includes(q) ? [GD] : [])
    }
    if (path === '/risk/linking/match' && method === 'POST') {
      card = { ...card, owner_position_key: GD.key, owner_position: GD, owner_vacant: false }
      report = linkingReportFixture({ owners: [] })
      return json(relinkFixture())
    }
    if (path === '/risk/risks/R-01') return json(card)
    if (path === '/risk/dictionaries/sources') return json(SOURCES)
    if (path === '/risk/dictionaries/categories') return json(CATEGORIES)
    if (path === '/risk/dictionaries/origins') return json(ORIGINS)
    if (path === '/risk/dictionaries/risk_statuses') return json(STATUSES)
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
    if (path === '/requests') return json({ items: [], total: 0 })
    if (path === '/requests/stats')
      return json({
        requests_in_year: 0,
        total_delta_units: 0,
        total_delta_fte: 0,
        positions_undefined_norm: 0,
      })
    return json({ detail: 'Не найдено' }, 404)
  })
  return sent
}

test('досопоставление владельца → карточка риска показывает должность владельца', async ({
  page,
}) => {
  const sent = await mockApi(page)
  await page.goto('/mc/requests')
  await page
    .getByRole('navigation', { name: 'Основное меню' })
    .getByRole('link', { name: 'Досопоставление' })
    .click()
  await expect(page).toHaveURL(/\/mc\/linking$/)
  await expect(page.getByText('Указывайте должность, а не ФИО', { exact: false })).toBeVisible()

  const group = page.getByRole('listitem').filter({ hasText: 'Рисков: 2' })
  await expect(group.getByText('ГД', { exact: true })).toBeVisible()
  await group.getByRole('button', { name: 'Сопоставить «ГД»' }).click()

  const dialog = page.getByRole('dialog', { name: 'Сопоставить «ГД»' })
  await dialog.getByLabel('Найти должность').fill('генеральный')
  await dialog.getByRole('button', { name: 'Выбрать: Генеральный директор' }).click()
  await dialog.getByRole('button', { name: 'Сопоставить' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/Сопоставлено: владельцев 2/)).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Владельцы: 0' })).toBeVisible()
  // Текст поиска — только в запросе к API, не в адресе.
  expect(page.url()).not.toContain('генеральный')

  await page.goto('/mc/risks/R-01?tab=owner')
  const positions = page.getByRole('region', { name: 'Должности в оргструктуре' })
  await expect(positions.getByText('Генеральный директор')).toBeVisible()
  await expect(positions.getByText('Назначен', { exact: true })).toBeVisible()

  expect(sent.filter((r) => r.method !== 'GET')).toEqual([
    {
      method: 'POST',
      path: '/risk/linking/match',
      body: { group_id: 'a1b2c3d4e5f60718', position_key: 'gd', external: false },
    },
  ])
})
