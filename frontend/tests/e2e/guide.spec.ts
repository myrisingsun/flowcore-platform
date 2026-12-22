import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './support/mockApi'

/** «Начало работы» (спринт 54): плашка на Главной, страница, переход к шагу, узкие экраны. */

/** Пустой контур: ни один шаг не выполнен. */
async function emptyContour(page: Page) {
  await mockApi(page)
  await page.route('**/api/v1/home/readiness', async (route) => {
    const contour = route.request().headers()['x-contour']
    const ids =
      contour === 'mc'
        ? ['org', 'processes', 'it_systems', 'legal', 'risks']
        : ['org', 'processes', 'fm', 'it_systems', 'legal', 'risks', 'settings', 'request']
    return route.fulfill({
      json: {
        contour,
        steps: ids.map((id) => ({
          id,
          required: ['org', 'processes', 'settings', 'request'].includes(id),
          done: false,
          count: 0,
          updated_at: null,
          missing: id === 'settings' ? [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `G0${n}`) : [],
        })),
      },
    })
  })
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('пустой контур: плашка → «Начало работы» → «Перейти» к загрузке', async ({ page }) => {
  await emptyContour(page)
  await page.goto('/developer')
  const banner = page.getByRole('region', { name: 'Начало работы' })
  await expect(banner).toContainText('Заполнено 0 из 4. Следующий шаг: Оргструктура')
  await banner.getByRole('link', { name: 'Открыть «Начало работы»' }).click()
  await expect(page).toHaveURL(/\/developer\/guide$/)

  const next = page.getByRole('listitem').and(page.locator('[aria-current="step"]'))
  await expect(next.getByRole('heading', { name: 'Оргструктура' })).toBeVisible()
  await next.getByRole('link', { name: 'Перейти к шагу «Оргструктура»' }).click()
  await expect(page.getByRole('heading', { name: 'Загрузки', level: 2 })).toBeVisible()
})

test('ссылка с якорем показывает открытую карточку модуля, хранилища не меняются', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/developer/guide#risks')
  await expect(page.getByRole('button', { name: 'Подробнее о модуле «Риски»' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  // состояние шагов уже показано — карточка осталась под шапкой, а не уехала
  await expect(page.getByText(/^Заполнено 3 из 4/)).toBeAttached()
  const top = () => page.locator('#risks').evaluate((card) => card.getBoundingClientRect().top)
  await expect.poll(top).toBeGreaterThanOrEqual(64)
  await expect.poll(top).toBeLessThan(200)
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
})

for (const contour of ['developer', 'mc'])
  test(`375 px (${contour}): без горизонтальной прокрутки, в том числе с открытой карточкой`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await mockApi(page)
    await page.goto(`/${contour}/guide`)
    await expect(page.getByRole('list', { name: 'Порядок заполнения' })).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    await page.getByRole('button', { name: 'Подробнее о модуле «Риски»' }).click()
    await expect(page.getByRole('link', { name: 'Реестр рисков', exact: true })).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(0)
  })

test('375 px: длинный список незаданных параметров переносится', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await emptyContour(page)
  await page.goto('/developer/guide')
  const chip = page.getByText(/^Не заданы параметры: G01/)
  await expect(chip).toBeVisible()
  const box = (await chip.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(375)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('768 px: меню иконками, пункт «Начало работы» с подсказкой', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 })
  await mockApi(page)
  await page.goto('/developer')
  const link = page
    .getByRole('navigation', { name: 'Основное меню' })
    .getByRole('link', { name: 'Начало работы' })
  await link.hover()
  await expect(page.getByRole('tooltip')).toHaveText('Начало работы')
  await link.click()
  await expect(page.getByRole('heading', { name: 'Начало работы', level: 2 })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})
