import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import {
  IT_METHODOLOGY,
  itDevOverview,
  itTopOverview,
  systemFixture,
  systemsFixture,
} from '../fixtures/it'
import { processTreeFixture } from '../fixtures/processes'

const USER = {
  login: 'admin',
  full_name: 'Тестовый администратор',
  role: 'admin',
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
  ],
}

interface Sent {
  method: string
  path: string
  contour: string | undefined
  body: unknown
}

/** API мокается целиком; справочник хранит созданные системы; запросы запоминаются с X-Contour. */
async function mockApi(page: Page) {
  const sent: Sent[] = []
  const systems = systemsFixture()
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '') + url.search
    const method = request.method()
    const contour = request.headers()['x-contour']
    const body = request.postDataJSON() as unknown
    sent.push({ method, path, contour, body })
    const json = (data: unknown, status = 200) => route.fulfill({ status, json: data })
    if (path === '/auth/me') return json(USER)
    if (contour !== 'developer') return json({ detail: 'Неизвестный контур' }, 422)
    if (method === 'POST' && path === '/it-systems') {
      const created = systemFixture({
        ...(body as object),
        id: 10,
        functions: [],
        used_in: [],
        processes: [],
        processes_total: 0,
        processes_count: 0,
        is_active: true,
      })
      systems.push(created)
      return json(created, 201)
    }
    const one = /^\/it-systems\/(\d+)$/.exec(path)
    if (one) return json(systems.find((s) => s.id === Number(one[1])))
    switch (path) {
      case '/it-systems':
        return json(systems)
      case '/processes/tree':
        return json(processTreeFixture())
      case '/maturity/it/levels':
        return json(IT_METHODOLOGY)
      case '/maturity/it':
        return json(itTopOverview())
      case '/maturity/it?parent=2.1':
        return json(itDevOverview())
      default:
        return json({ detail: 'Не найдено' }, 404)
    }
  })
  return sent
}

test('ИТ-системы → создать систему → ИТ-зрелость 1–5 → PDF скачан', async ({ page }) => {
  const sent = await mockApi(page)
  await page.goto('/developer/requests')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await menu.getByRole('link', { name: 'ИТ-системы' }).click()
  await expect(page).toHaveURL(/\/developer\/it-systems$/)
  await expect(page.getByRole('button', { name: 'Карточка системы 1С:ERP' })).toBeVisible()

  await page.getByRole('button', { name: 'Добавить систему' }).click()
  const dialog = page.getByRole('dialog', { name: 'Новая ИТ-система' })
  await dialog.getByLabel('Название').fill('BIM-платформа')
  await dialog.getByLabel('Тип').fill('BIM')
  await dialog.getByRole('button', { name: 'Создать систему' }).click()
  await expect(page.getByRole('dialog', { name: 'BIM-платформа' })).toBeVisible()
  await page
    .getByRole('dialog', { name: 'BIM-платформа' })
    .getByRole('button', { name: 'Закрыть' })
    .click()
  await expect(page.getByRole('button', { name: 'Карточка системы BIM-платформа' })).toBeVisible()
  const post = sent.find((s) => s.method === 'POST' && s.path === '/it-systems')
  expect(post?.body).toMatchObject({ name: 'BIM-платформа', kind: 'BIM' })

  await menu.getByRole('link', { name: 'ИТ-зрелость' }).click()
  await expect(page).toHaveURL(/\/developer\/it-maturity$/)
  const chart = page.getByRole('img', { name: /^ИТ-зрелость:/ })
  await expect(chart).toHaveAttribute('data-view', 'radar')
  // шкала 1–5 с зонами методологии, метрики по зонам
  await expect(chart.locator('polygon[data-zone]')).toHaveCount(3)
  await expect(chart.locator('[data-tick]')).toHaveText(['1', '2', '3', '4', '5'])
  await expect(page.getByText('из 5', { exact: true })).toBeVisible()
  await expect(page.getByText('уровни 3–4')).toBeVisible()
  await expect(page.getByText('5 · Высокий')).toBeVisible()
  // на оси — код, полное название — в подсказке; строка таблицы подсвечена
  await expect(chart.locator('[data-axis="2.2"] text')).toHaveText('2.2')
  await chart.locator('[data-axis="2.2"] text').hover()
  await expect(page.getByRole('tooltip')).toContainText('2.2 Строительство')
  await expect(page.locator('tr[data-axis-row="2.2"]')).toHaveAttribute('data-active', 'true')
  // клавиатура: фокус на оси, стрелка — соседняя ось, Enter — проваливание;
  // курсор уводим с диаграммы, иначе наведение после пересчёта раскладки перехватывает подсказку
  await page.mouse.move(0, 0)
  await chart.locator('[data-axis="1.1"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tooltip')).toContainText('2.1 Девелопмент')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/developer\/it-maturity\?parent=2\.1$/)
  await expect(page.getByRole('cell', { name: 'Поиск земельных участков' })).toBeVisible()

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('ИТ-зрелость_2.1.pdf')
  const bytes = readFileSync(await download.path())
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  expect(bytes.toString('latin1')).toContain('/BaseFont /Open#20Sans')

  // без /auth и своих настроек интерфейса /me (не данные контура, спринт 25)
  const domain = sent.filter(
    (item) => !item.path.startsWith('/auth/') && !item.path.startsWith('/me/'),
  )
  expect(domain.some((item) => item.path === '/maturity/it?parent=2.1')).toBe(true)
  for (const item of domain) expect(item.contour).toBe('developer')
})

test('карточка ИТ-системы: «Используется в процессах» → карточка процесса', async ({ page }) => {
  await mockApi(page)
  await page.goto('/developer/it-systems')
  const table = page.getByRole('table', { name: 'ИТ-системы' })
  // «Процессов» — уникальные процессы по касанию функционала и ИТ-оценке
  await expect(
    table
      .getByRole('row', { name: /1С:ERP/ })
      .getByRole('cell')
      .nth(4),
  ).toHaveText('2')

  await page.getByRole('button', { name: 'Карточка системы 1С:ERP' }).click()
  const card = page.getByRole('dialog', { name: '1С:ERP' })
  const used = card.getByRole('table', { name: 'Используется в процессах' })
  const budget = used.getByRole('row', { name: /1\.1\.2 Бюджетирование/ })
  await expect(budget.getByText('Касание функционала')).toBeVisible()
  await expect(budget.getByText('ИТ-оценка')).toBeVisible()
  await expect(budget.getByText('Бюджеты БДДС')).toBeVisible()

  await budget.getByRole('link', { name: '1.1.2 Бюджетирование' }).click()
  await expect(page).toHaveURL(/\/developer\/processes\?process=1\.1\.2$/)
  await expect(page.getByRole('dialog', { name: 'Бюджетирование' })).toBeVisible()
})
