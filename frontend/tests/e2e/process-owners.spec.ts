import { expect, test, type Page } from '@playwright/test'
import { ADMIN_USER, mockApi } from './support/mockApi'

/**
 * Спринт 48: страница «Владельцы процессов» — гость открывает раздел из меню, на телефоне
 * карточка сотрудника с 25 процессами и длинными названиями не даёт горизонтальной прокрутки.
 * Данные — синтетика («Синт-…») из общего мока.
 */
const GUEST = {
  ...ADMIN_USER,
  login: 'synt-guest',
  full_name: 'Синт-Гость',
  role: 'viewer',
  is_admin: false,
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'viewer',
    },
  ],
}

async function asGuest(page: Page) {
  await mockApi(page)
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ status: 200, json: GUEST }))
}

const noScroll = (page: Page, width: number) =>
  page
    .evaluate(() => document.documentElement.scrollWidth)
    .then((w) => expect(w).toBeLessThanOrEqual(width))

test('гость открывает раздел из меню', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await asGuest(page)
  await page.goto('/developer')
  await page
    .getByRole('navigation', { name: 'Основное меню' })
    .getByRole('link', { name: 'Владельцы процессов' })
    .click()
  await expect(page.getByRole('heading', { name: 'Владельцы процессов', level: 2 })).toBeVisible()
  await expect(page.getByRole('table').first()).toBeVisible()
  await expect(page.getByText('Синт-Иванов И.И.')).toBeVisible()
  await expect(page.getByText('вакансия')).toBeVisible()
  await expect(page.getByText('Не сопоставлены с оргструктурой')).toBeVisible()
})

test('phone 375 no horizontal scroll', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await asGuest(page)
  await page.goto('/developer/process-owners')
  const card = page.getByRole('listitem').filter({ hasText: 'Синт-Иванов И.И.' })
  await expect(card).toBeVisible()
  await expect(card.getByRole('link')).toHaveCount(25)
  await noScroll(page, 375)
})

test('переход по процессу открывает карточку процесса', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await asGuest(page)
  await page.goto('/developer/process-owners')
  await page.getByRole('link', { name: '2.2.1 Технический надзор' }).click()
  await expect(page).toHaveURL(/\/developer\/processes\?process=2\.2\.1$/)
  await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
})

for (const width of [768, 1024, 1280]) {
  test(`на ${width} без горизонтальной прокрутки`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await asGuest(page)
    await page.goto('/developer/process-owners')
    await expect(page.getByRole('table').first()).toBeVisible()
    await noScroll(page, width)
  })
}

test('1280: группа — строка во всю ширину, таблица на белой карточке', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await asGuest(page)
  await page.goto('/developer/process-owners')
  const table = page.getByRole('table', { name: 'Владельцы процессов' })
  await expect(table).toBeVisible()
  const group = table.locator('td[colspan]', { hasText: 'Синт-Департамент › Синт-Блок' })
  await expect(group).toHaveAttribute('colspan', '4')
  const styles = await group.evaluate((td) => {
    let card = td.closest('table')?.parentElement ?? null
    while (card && getComputedStyle(card).backgroundColor === 'rgba(0, 0, 0, 0)')
      card = card.parentElement
    return {
      group: getComputedStyle(td).backgroundColor,
      card: card ? getComputedStyle(card).backgroundColor : '',
      transform: getComputedStyle(td).textTransform,
    }
  })
  expect(styles.card).toBe('rgb(255, 255, 255)')
  expect(styles.group).not.toBe(styles.card)
  expect(styles.transform).toBe('uppercase')
  // ФИО — в начале строки сотрудника, а не посередине длинного списка процессов
  const fioCell = page.locator('td', { hasText: /^Синт-Иванов И\.И\.$/ })
  const fio = table.locator('td', { hasText: /^Синт-Иванов И\.И\.$/ })
  const row = table.locator('tr', { has: fioCell })
  const [cellBox, rowBox] = await Promise.all([fio.boundingBox(), row.boundingBox()])
  expect((cellBox?.y ?? 0) - (rowBox?.y ?? 0)).toBeLessThan(2)
  await expect(page.getByRole('heading', { name: 'Не сопоставлены с оргструктурой' })).toBeVisible()
  await noScroll(page, 1280)
})
