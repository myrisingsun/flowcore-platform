import { expect, test, type Page } from '@playwright/test'
import type { RiskAssessment, RiskCard } from '../../src/api/riskMatrix'
import {
  CATEGORIES,
  evalOf,
  hintsFixture,
  LEGAL_ENTITIES,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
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

/** Сервер матрицы в памяти: реестр с фильтром по зоне, карточка R-01, переоценка. */
async function mockApi(page: Page) {
  const sent: Array<{ method: string; path: string; search: string; body: unknown }> = []
  let card: RiskCard = riskCardFixture()
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    sent.push({
      method,
      path,
      search: url.search,
      body: method === 'GET' ? null : request.postDataJSON(),
    })

    if (path === '/risk/dictionaries/sources') return json(SOURCES)
    if (path === '/risk/dictionaries/categories') return json(CATEGORIES)
    if (path === '/risk/dictionaries/origins') return json(ORIGINS)
    if (path === '/risk/dictionaries/risk_statuses') return json(STATUSES)
    if (path === '/risk/committee/records') return json([recordFixture()])
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
    if (path === '/risk/assessment-hints') {
      const level = url.searchParams.get('level')
      const probability = url.searchParams.get('probability')
      return json(hintsFixture(level && probability ? `${probability}${level}` : null))
    }
    if (path === '/risk/risks') {
      const zones = url.searchParams.getAll('zone')
      return json(
        riskListFixture(51, (row) => !zones.length || zones.includes(row.current?.zone_code ?? '')),
      )
    }
    if (path === '/risk/risks/R-01') return json(card)
    if (path === '/risk/risks/R-01/assessments' && method === 'POST') {
      const body = request.postDataJSON() as {
        consequence_types: string[]
        level: number
        probability_code: string
        justification: string
      }
      const ev = evalOf(`${body.probability_code}${body.level}`)
      const record: RiskAssessment = {
        id: 3,
        assessed_at: '2026-10-17T10:00:00Z',
        assessed_by: 'hr',
        version_id: 2,
        version_number: '1.1',
        ...ev,
        consequence_codes: body.consequence_types,
        justification: body.justification,
        channel: 'ui',
      }
      card = {
        ...card,
        consequence_codes: body.consequence_types,
        current: {
          ...ev,
          assessment_id: 3,
          assessed_at: record.assessed_at,
          version_id: 2,
          version_number: '1.1',
        },
        history: [record, ...card.history],
      }
      return json(record, 201)
    }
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

test('матрица: реестр → фильтр «Оранжевая» → карточка → переоценка → история', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/mc/requests')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await menu.getByRole('link', { name: 'Реестр рисков' }).click()
  await expect(page).toHaveURL(/\/mc\/risks$/)

  const table = page.getByRole('table', { name: 'Реестр рисков' })
  await expect(page.getByText('Найдено рисков: 51')).toBeVisible()
  await expect(table.getByRole('link', { name: 'R-51' })).toBeVisible()

  await page
    .getByRole('group', { name: 'Зона', exact: true })
    .getByRole('button', { name: 'Оранжевая' })
    .click()
  await expect(page).toHaveURL(/\/mc\/risks\?zone=orange$/)
  await expect(page.getByText('Найдено рисков: 17')).toBeVisible()
  await expect(table.getByRole('link', { name: 'R-02' })).toHaveCount(0)
  expect(sent.some((r) => r.path === '/risk/risks' && r.search.includes('zone=orange'))).toBe(true)

  await table.getByRole('link', { name: 'R-01' }).click()
  await expect(page).toHaveURL(/\/mc\/risks\/R-01$/)
  await page.getByRole('tab', { name: 'Оценка и история' }).click()
  const current = page.getByRole('region', { name: 'Текущая и целевая оценка' })
  await expect(current.getByText('B4 · Оранжевая')).toBeVisible()

  await page.getByRole('button', { name: 'Переоценить' }).click()
  const dialog = page.getByRole('dialog', { name: 'Переоценка R-01' })
  await expect(dialog.getByLabel('Операционные')).toBeChecked()
  await dialog.getByLabel('Уровень последствий').selectOption('3')
  await expect(dialog.getByText('Операционные: Критерий ОПЕР-3')).toBeVisible()
  await dialog.getByLabel('Вероятность').selectOption('A')
  await expect(dialog.getByRole('status', { name: 'Результат оценки' })).toContainText(
    'A3 · Жёлтая',
  )
  await dialog.getByRole('button', { name: 'Сохранить оценку' }).click()
  await expect(dialog.getByText('Укажите обоснование оценки')).toBeVisible()
  await dialog.getByLabel('Обоснование').fill('Мероприятия выполнены')
  await dialog.getByRole('button', { name: 'Сохранить оценку' }).click()
  await expect(dialog).toHaveCount(0)

  await expect(current.getByText('A3 · Жёлтая').first()).toBeVisible()
  const history = page.getByRole('region', { name: 'История оценок' })
  const rows = history.getByRole('row')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(1)).toContainText('1.1')
  await expect(rows.nth(1)).toContainText('Интерфейс')
  await expect(rows.nth(1)).toContainText('Мероприятия выполнены')
  await expect(rows.nth(3)).toContainText('1.0')

  expect(sent.filter((r) => r.method !== 'GET')).toEqual([
    {
      method: 'POST',
      path: '/risk/risks/R-01/assessments',
      search: '',
      body: {
        consequence_types: ['ОПЕР', 'ФИН'],
        level: 3,
        probability_code: 'A',
        justification: 'Мероприятия выполнены',
      },
    },
  ])
})

test('«Риски» в меню обоих контуров; переключение контура в реестре остаётся в реестре', async ({
  page,
}) => {
  // модуль рисков в обоих контурах (ADR-39): у каждого контура свой реестр
  const contours: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour'] ?? ''
    if (path === '/auth/me') return route.fulfill({ json: USER })
    if (path === '/risk/risks') {
      contours.push(contour)
      return route.fulfill({ json: riskListFixture(contour === 'mc' ? 51 : 3) })
    }
    return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
  await page.goto('/mc/risks')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await expect(page.getByText('Найдено рисков: 51')).toBeVisible()

  await page
    .getByRole('tablist', { name: 'Контур' })
    .getByRole('tab', { name: 'Застройщик' })
    .click()
  await expect(page).toHaveURL(/\/developer\/risks$/)
  await expect(page.getByText('Найдено рисков: 3')).toBeVisible()
  await expect(menu.getByRole('link', { name: 'Реестр рисков' })).toHaveAttribute(
    'href',
    '/developer/risks',
  )
  expect(new Set(contours)).toEqual(new Set(['mc', 'developer']))
})
