import { expect, test, type Page } from '@playwright/test'
import type { HomeSummary } from '../../src/api/home'
import { developerSummary, mcAdminSummary } from '../fixtures/home'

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

/** /auth/me и сводка главной по контуру; остальные разделы — 404. */
async function mockApi(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    if (path === '/auth/me') return route.fulfill({ json: USER })
    if (path === '/home/summary') {
      const body: HomeSummary = contour === 'mc' ? mcAdminSummary() : developerSummary()
      return route.fulfill({ json: body })
    }
    return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
}

test('главная УК → «Оранжевая» → реестр рисков с фильтром зоны', async ({ page }) => {
  await mockApi(page)
  await page.goto('/mc')
  await expect(page.getByRole('heading', { name: 'Главная · Управляющая компания' })).toBeVisible()
  await page.getByRole('link', { name: /^Оранжевая: 16 рисков/ }).click()
  await expect(page).toHaveURL(/\/mc\/risks\?zone=orange$/)
})

test('корень ведёт на главную контура; на 375 px нет горизонтальной прокрутки', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await mockApi(page)
  await page.goto('/')
  await expect(page).toHaveURL(/\/developer$/)
  await expect(page.getByRole('article', { name: 'Расчёт численности' })).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
})

/** Заголовки блоков секции по порядку. */
const blocksOf = (page: Page, section: string) =>
  page
    .getByRole('region', { name: section })
    .getByRole('article')
    .evaluateAll((items) => items.map((el) => el.querySelector('h4')?.textContent ?? ''))

test('перетаскивание мышью: блок секции переставляется, порядок сохраняется после перезагрузки', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/mc')
  await expect(page.getByRole('article', { name: 'Тепловая карта' })).toBeVisible()
  expect(await blocksOf(page, 'Риски')).toEqual([
    'Риски',
    'Тепловая карта',
    'Без плана',
    'Флаги и вопросы',
  ])

  const card = page.getByRole('article', { name: 'Флаги и вопросы' })
  await card.hover()
  const handle = page.getByRole('button', { name: 'Переместить блок «Флаги и вопросы»' })
  await expect(handle).toBeVisible()
  const from = await handle.boundingBox()
  const to = await page.getByRole('article', { name: 'Риски' }).boundingBox()
  if (!from || !to) throw new Error('нет геометрии')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  // постепенно — сенсору нужен сдвиг больше 4 px и события по пути
  await page.mouse.move(to.x + 40, to.y + 40, { steps: 20 })
  await page.mouse.up()

  await expect
    .poll(() => blocksOf(page, 'Риски'))
    .toEqual(['Флаги и вопросы', 'Риски', 'Тепловая карта', 'Без плана'])
  await page.reload()
  await expect(page.getByRole('article', { name: 'Тепловая карта' })).toBeVisible()
  expect(await blocksOf(page, 'Риски')).toEqual([
    'Флаги и вопросы',
    'Риски',
    'Тепловая карта',
    'Без плана',
  ])

  await page.getByRole('button', { name: 'Сбросить расположение' }).click()
  expect(await blocksOf(page, 'Риски')).toEqual([
    'Риски',
    'Тепловая карта',
    'Без плана',
    'Флаги и вопросы',
  ])
})

test.describe('телефон 375 px, касание', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true })

  test('долгое нажатие на ручку и перетаскивание пальцем переставляют блок', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer')
    await expect(page.getByRole('article', { name: 'ИТ-системы' })).toBeVisible()
    const handle = page.getByRole('button', { name: 'Переместить блок «ИТ-системы»' })
    await handle.scrollIntoViewIfNeeded()
    // на касании ручка видна всегда
    await expect(handle).toBeVisible()
    const from = await handle.boundingBox()
    const to = await page.getByRole('article', { name: 'Процессы' }).boundingBox()
    if (!from || !to) throw new Error('нет геометрии')

    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
      })
    const x = from.x + from.width / 2
    const y = from.y + from.height / 2
    await touch('touchStart', x, y)
    await page.waitForTimeout(400) // долгое нажатие
    const targetY = to.y + 20
    for (let i = 1; i <= 15; i += 1) await touch('touchMove', x, y + ((targetY - y) * i) / 15)
    await touch('touchEnd', x, targetY)

    await expect.poll(() => blocksOf(page, 'Процессы и ИТ')).toEqual(['ИТ-системы', 'Процессы'])
    const saved = await page.evaluate(() => localStorage.getItem('headcount.home.layout.developer'))
    expect(JSON.parse(saved ?? 'null').blocks.processes).toEqual(['it-systems', 'processes'])
  })

  test('короткое касание с протяжкой — прокрутка, а не перетаскивание', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer')
    await expect(page.getByRole('article', { name: 'ИТ-системы' })).toBeVisible()
    const handle = page.getByRole('button', { name: 'Переместить блок «ИТ-системы»' })
    await handle.scrollIntoViewIfNeeded()
    const from = await handle.boundingBox()
    if (!from) throw new Error('нет геометрии')
    const cdp = await page.context().newCDPSession(page)
    const x = from.x + from.width / 2
    const y = from.y + from.height / 2
    const before = await page.evaluate(() => window.scrollY)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let i = 1; i <= 10; i += 1)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y - i * 20 }],
      })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    // Страница прокрутилась, перетаскивание не началось
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before + 50)
    await expect(page.getByTestId('home-overlay')).toHaveCount(0)
    expect(await blocksOf(page, 'Процессы и ИТ')).toEqual(['Процессы', 'ИТ-системы'])
    expect(
      await page.evaluate(() => localStorage.getItem('headcount.home.layout.developer')),
    ).toBeNull()
  })
})

test.describe('3 колонки, 1150 px', () => {
  test.use({ viewport: { width: 1150, height: 900 } })

  /** Прямоугольники карточек секции (без копии под указателем) и сетки. */
  const geometry = (page: Page, section: string) =>
    page.getByRole('region', { name: section }).evaluate((region) => {
      const grid = region.querySelector('[data-columns]') as HTMLElement
      const g = grid.getBoundingClientRect()
      const cards = Array.from(grid.children).map((el) => {
        const r = el.getBoundingClientRect()
        return {
          title: el.querySelector('h4')?.textContent ?? '',
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          span: (el as HTMLElement).style.gridColumn,
        }
      })
      return {
        columns: grid.dataset.columns,
        grid: { left: g.left, right: g.right },
        cards,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })

  for (const reducedMotion of ['reduce', 'no-preference'] as const)
    test(`во время перетаскивания карточки не пересекаются и не выходят за сетку; после отпускания — как в предпросмотре (${reducedMotion})`, async ({
      page,
    }) => {
      await mockApi(page)
      await page.emulateMedia({ reducedMotion })
      await page.goto('/mc')
      await expect(page.getByRole('article', { name: 'Тепловая карта' })).toBeVisible()
      expect((await geometry(page, 'Риски')).columns).toBe('3')

      const handle = page.getByRole('button', { name: 'Переместить блок «Без плана»' })
      await page.getByRole('article', { name: 'Без плана' }).hover()
      const from = await handle.boundingBox()
      const to = await page.getByRole('article', { name: 'Риски' }).boundingBox()
      if (!from || !to) throw new Error('нет геометрии')
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(to.x + 30, to.y + 30, { steps: 25 })
      await page.waitForTimeout(300)

      const during = await geometry(page, 'Риски')
      expect(during.cards.map((c) => c.title)[0]).toBe('Без плана')
      expect(during.overflow).toBeLessThanOrEqual(0)
      for (const card of during.cards) {
        expect(card.left).toBeGreaterThanOrEqual(during.grid.left - 1)
        expect(card.right).toBeLessThanOrEqual(during.grid.right + 1)
      }
      for (let i = 0; i < during.cards.length; i += 1)
        for (let j = i + 1; j < during.cards.length; j += 1) {
          const a = during.cards[i]
          const b = during.cards[j]
          const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
          const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
          expect(x > 1 && y > 1, `${a.title} × ${b.title}`).toBe(false)
        }

      await page.mouse.up()
      await expect(page.getByTestId('home-overlay')).toHaveCount(0)
      const after = await geometry(page, 'Риски')
      expect(after.cards.map((c) => [c.title, c.span])).toEqual(
        during.cards.map((c) => [c.title, c.span]),
      )
      expect(after.cards.map((c) => Math.round(c.right - c.left))).toEqual(
        during.cards.map((c) => Math.round(c.right - c.left)),
      )
    })
})
