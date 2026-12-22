import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApi } from './support/mockApi'

/**
 * Настройка столбцов таблиц (спринт 25) на реестре рисков: скрыть столбец, изменить ширину
 * мышью, клавиатурой и пальцем; после перезагрузки настройки те же (мок помнит PUT); «Сбросить».
 * При prefers-reduced-motion все свойства «переходят» за 0,01 мс (global.css): размеры
 * читаются после кадра — через expect.poll.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } })

const header = (page: Page, name: string) =>
  page
    .getByRole('table', { name: 'Реестр рисков' })
    .getByRole('columnheader', { name, exact: true })
const separator = (page: Page, name: string) =>
  page.getByRole('separator', { name: `Ширина столбца «${name}»` })
const widthOf = async (locator: Locator) => (await locator.boundingBox())!.width

async function openRegister(page: Page) {
  await page.goto('/mc/risks')
  await expect(page.getByRole('table', { name: 'Реестр рисков' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'R-01', exact: true })).toBeVisible()
  // веб-шрифт меняет естественные ширины: ждём его и повторный замер столбцов
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  })
}

test('скрыть столбец, изменить ширину — после перезагрузки настройки сохранены', async ({
  page,
}) => {
  const api = await mockApi(page)
  await openRegister(page)

  // скрыть «Источник»
  await page.getByRole('button', { name: /^Столбцы/ }).click()
  const panel = page.getByRole('dialog', { name: 'Столбцы' })
  await expect(panel.getByRole('checkbox', { name: /Код/ })).toBeDisabled()
  await panel.getByRole('checkbox', { name: 'Источник' }).uncheck()
  await expect(header(page, 'Источник')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page.getByRole('button', { name: /^Столбцы/ })).toContainText('Скрыто: 1')

  // ширина «Название» — мышью: +120 px
  const name = header(page, 'Название')
  const before = await widthOf(name)
  const handle = separator(page, 'Название')
  await handle.scrollIntoViewIfNeeded()
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 })
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => widthOf(name)).toBeGreaterThan(before + 110)
  const after = await widthOf(name)
  expect(after).toBeLessThan(before + 130)

  // ширина «Категория» — клавиатурой: → → (+32 px)
  const category = separator(page, 'Категория')
  await category.focus()
  const start = Number(await category.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(category).toHaveAttribute('aria-valuenow', String(start + 32))

  // сохранено одним PUT после паузы
  await expect
    .poll(() => api.prefs.get('table:risk.register'))
    .toMatchObject({ hidden: ['source'], widths: { category: start + 32 } })
  const saved = api.prefs.get('table:risk.register') as { widths: Record<string, number> }
  expect(Math.abs(saved.widths.name - after)).toBeLessThanOrEqual(1)

  await page.reload()
  await expect(page.getByRole('cell', { name: 'R-01', exact: true })).toBeVisible()
  await expect(header(page, 'Источник')).toHaveCount(0)
  await expect(header(page, 'Категория')).toBeVisible()
  await expect
    .poll(async () => Math.abs((await widthOf(header(page, 'Название'))) - after))
    .toBeLessThanOrEqual(1)
  await expect(separator(page, 'Категория')).toHaveAttribute('aria-valuenow', String(start + 32))
  await expect(page.getByRole('button', { name: /^Столбцы/ })).toContainText('Скрыто: 1')

  // двойной щелчок — ширина «Название» по умолчанию
  await separator(page, 'Название').dblclick()
  await expect
    .poll(() => (api.prefs.get('table:risk.register') as typeof saved).widths.name)
    .toBe(undefined)

  // «Сбросить» — вид по умолчанию, настройка удалена
  await page.getByRole('button', { name: /^Столбцы/ }).click()
  await page
    .getByRole('dialog', { name: 'Столбцы' })
    .getByRole('button', { name: 'Сбросить' })
    .click()
  await expect(header(page, 'Источник')).toBeVisible()
  expect(api.prefs.has('table:risk.register')).toBe(false)
})

test('ширина изменена и сразу перезагрузка — сохранено (keepalive при уходе со страницы)', async ({
  page,
}) => {
  const api = await mockApi(page)
  await openRegister(page)
  const category = separator(page, 'Категория')
  await category.focus()
  const start = Number(await category.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowRight')
  // без паузы сохранения (500 мс) — сразу перезагрузка
  await page.reload()
  await expect(page.getByRole('cell', { name: 'R-01', exact: true })).toBeVisible()
  await expect
    .poll(() => (api.prefs.get('table:risk.register') as { widths?: object } | undefined)?.widths)
    .toEqual({ category: start + 16 })
  await expect(separator(page, 'Категория')).toHaveAttribute('aria-valuenow', String(start + 16))
})

test.describe('касание', () => {
  test.use({ hasTouch: true })

  test('ширину меняют пальцем (touch → pointer events)', async ({ page }) => {
    const api = await mockApi(page)
    await openRegister(page)
    const name = header(page, 'Название')
    const before = await widthOf(name)
    await separator(page, 'Название').scrollIntoViewIfNeeded()
    const box = (await separator(page, 'Название').boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (const dx of [20, 40, 60, 80])
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + dx, y }],
      })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => widthOf(name)).toBeGreaterThan(before + 70)
    await expect
      .poll(() => (api.prefs.get('table:risk.register') as { widths?: object } | undefined)?.widths)
      .toHaveProperty('name')
  })
})
