import { expect, test, type Page } from '@playwright/test'
import type { RiskVersion } from '../../src/api/risk'
import {
  briefFixture,
  draftFixture,
  impactFixture,
  versionFixture,
} from '../fixtures/riskMethodology'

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

const brief = ({ id, number, status, published_at, comment, protocol_ref }: RiskVersion) =>
  briefFixture({ id, number, status, published_at, comment, protocol_ref })

/** Сервер методологии в памяти: черновик, ячейка карты, анализ влияния, публикация. */
async function mockApi(page: Page) {
  const sent: Array<{ method: string; path: string; body: unknown }> = []
  let published: RiskVersion = versionFixture()
  let draft: RiskVersion | null = null
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    if (method !== 'GET') sent.push({ method, path, body: request.postDataJSON() })

    const M = '/risk/methodology'
    if (path === `${M}/versions`) return json([...(draft ? [brief(draft)] : []), brief(published)])
    if (path === `${M}/versions/1`) return json(published)
    if (path === `${M}/versions/2` && draft) return json(draft)
    if (path === `${M}/drafts` && method === 'POST') {
      draft = draftFixture()
      return json(draft, 201)
    }
    const cell = path.match(/^\/risk\/methodology\/drafts\/2\/zone-map\/(\w+)$/)
    if (cell && draft) {
      const { zone_code } = request.postDataJSON() as { zone_code: string }
      draft = { ...draft, zone_map: versionFixture({}, { [cell[1]]: zone_code }).zone_map }
      return json(draft)
    }
    if (path === `${M}/drafts/2/impact`) return json(impactFixture())
    if (path === `${M}/drafts/2/publish` && draft) {
      const body = request.postDataJSON() as { comment: string; protocol_ref: string | null }
      published = {
        ...draft,
        status: 'published',
        published_at: '2026-10-17',
        comment: body.comment,
        protocol_ref: body.protocol_ref,
      }
      draft = null
      return json(published)
    }
    if (path === `${M}/versions/2`) return json(published)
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

test('методология: черновик → смена ячейки → анализ влияния → публикация', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/developer/requests')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  // модуль рисков в обоих контурах (ADR-39): пункт есть и у Застройщика
  await expect(menu.getByRole('link', { name: 'Методология' })).toHaveAttribute(
    'href',
    '/developer/methodology',
  )

  await page.getByRole('tablist', { name: 'Контур' }).getByRole('tab', { name: 'УК' }).click()
  await menu.getByRole('link', { name: 'Методология' }).click()
  await expect(page).toHaveURL(/\/mc\/methodology$/)

  const map = page.getByRole('group', { name: 'Карта зон 5×5' })
  await expect(map.getByText('A5')).toBeVisible()
  await expect(map.getByRole('button')).toHaveCount(0)
  // ориентация листа 2 книги: A1 — левый верхний угол, E5 — правый нижний
  const cells = map.locator('[data-zone]')
  await expect(cells.first()).toContainText('A1')
  await expect(cells.last()).toContainText('E5')
  await expect(map.getByText('Последствия ↓ / Вероятность →')).toBeVisible()

  await page.getByRole('button', { name: 'Создать черновик' }).click()
  await expect(page.getByText('Создан черновик 1.1')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Версия методологии' })).toHaveValue('2')

  await map.getByRole('button', { name: 'C2, балл 6, зона: Жёлтая. Сменить зону' }).click()
  await expect(
    map.getByRole('button', { name: 'C2, балл 6, зона: Оранжевая. Сменить зону' }),
  ).toHaveAttribute('data-zone', 'orange')

  await page.getByRole('button', { name: 'Анализ влияния' }).click()
  const impact = page.getByRole('dialog', { name: 'Анализ влияния: черновик 1.1' })
  await expect(impact.getByRole('cell', { name: 'R-03' })).toBeVisible()
  await expect(impact.getByText('Меняют зону')).toBeVisible()
  await impact.getByRole('button', { name: 'Закрыть' }).click()

  await page.getByRole('button', { name: 'Опубликовать' }).click()
  const dialog = page.getByRole('dialog', { name: 'Публикация черновика 1.1' })
  await expect(
    dialog.getByText('Анализ влияния: оценок 51, меняются 1, меняют зону 1.'),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'Опубликовать' }).click()
  await expect(dialog.getByText('Укажите комментарий к публикации')).toBeVisible()
  await dialog.getByLabel('Комментарий').fill('Пересмотр карты зон')
  await dialog.getByLabel('Ссылка на протокол комитета').fill('Протокол № 4')
  await dialog.getByRole('button', { name: 'Опубликовать' }).click()

  await expect(page.getByText('Версия 1.1 опубликована')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/Активная версия — только/)).toBeVisible()
  await expect(map.getByText('C2').locator('..')).toHaveAttribute('data-zone', 'orange')

  expect(sent).toEqual([
    { method: 'POST', path: '/risk/methodology/drafts', body: null },
    {
      method: 'PUT',
      path: '/risk/methodology/drafts/2/zone-map/C2',
      body: { zone_code: 'orange' },
    },
    {
      method: 'POST',
      path: '/risk/methodology/drafts/2/publish',
      body: { comment: 'Пересмотр карты зон', protocol_ref: 'Протокол № 4', number: null },
    },
  ])
})
