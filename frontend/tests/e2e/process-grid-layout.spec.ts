import { expect, test, type Locator, type Page } from '@playwright/test'
import { highlight } from './support/modelToolbar'
import { mockStageGrid } from './support/stageGridMock'

/**
 * «Этапы и гейты» на телефоне и планшете и неподвижность панели настроек (спринты 55, 58, 60): по
 * измеренным прямоугольникам, в обоих разрезах. API мокается; данные — «Синт-…».
 */

const PATH = '/developer/process-model'
const CUTS = {
  'по владельцам': '?view=stages&cut=owners',
  'по структуре': '?view=stages&cut=structure&level=position',
}
const BUTTONS = ['Подсветка', 'Сценарий', 'Как читать', 'Ещё']

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

async function open(page: Page, width: number, search: string) {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(PATH + search)
  await expect(page.locator('[data-card]').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const noPageScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)

/** Наложения карточек, строк (на телефоне — этапов и их групп) и текста, вышедшего за рамку. */
const problems = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = []
    const name = (el: Element) =>
      (el.getAttribute('aria-label') ?? el.textContent ?? '').slice(0, 60)
    const apart = (selector: string) => {
      const list = [...document.querySelectorAll(selector)].filter((el) => el.clientHeight > 0)
      const rects = list.map((el) => el.getBoundingClientRect())
      rects.forEach((a, i) =>
        rects.slice(i + 1).forEach((b, j) => {
          if (
            a.left < b.right - 0.5 &&
            b.left < a.right - 0.5 &&
            a.top < b.bottom - 0.5 &&
            b.top < a.bottom - 0.5
          )
            out.push(`${name(list[i])} × ${name(list[i + 1 + j])}`)
        }),
      )
      return list.length
    }
    const list = document.querySelector('[aria-label="Процессы по этапам"]')
    const rows = list
      ? apart('details[data-stage]') + apart('details [role="group"]')
      : apart('[data-owner-row]')
    const cards = [...document.querySelectorAll<HTMLElement>('[data-card]')]
    apart('[data-card]')
    // подпись строки — не под её карточками
    if (list) apart('details [role="group"] > :first-child, details [data-card]')
    for (const card of cards) {
      const b = card.getBoundingClientRect()
      for (const el of card.querySelectorAll('span')) {
        if (el.clientHeight === 0 || getComputedStyle(el).position === 'absolute') continue
        const t = el.getBoundingClientRect()
        if (t.top < b.top - 1 || t.bottom > b.bottom + 1 || t.right > b.right + 1)
          out.push(`текст: ${name(card)}`)
      }
    }
    return { out: [...new Set(out)], rows, cards: cards.length }
  })

for (const width of [375, 768])
  for (const [cut, search] of Object.entries(CUTS))
    test(`${width}, ${cut}: карточки, строки и подписи не накладываются`, async ({ page }) => {
      await mockStageGrid(page, { structure: true, names: true })
      await open(page, width, search)
      const found = await problems(page)
      expect(found.rows).toBeGreaterThan(5)
      expect(found.cards).toBeGreaterThan(30)
      expect(found.out).toEqual([])
      await noPageScroll(page)
    })

/** Поле поиска, четыре кнопки и, по структуре, второй ряд настроек. */
async function toolbar(page: Page, structure: boolean) {
  const items = [
    page.getByRole('searchbox', { name: 'Поиск процесса' }).locator('..'),
    ...BUTTONS.map((name) => page.getByRole('button', { name, exact: true })),
    page.getByRole('tablist', { name: 'Строки' }),
    ...(structure ? [page.getByRole('tablist', { name: 'Раскрыть до' })] : []),
  ]
  // измеряется место на странице, а не в окне
  const top = await page.evaluate(() => window.scrollY)
  return (await Promise.all(items.map(box))).map((b) => ({ ...b, y: b.y + top }))
}

for (const width of [375, 768, 1024, 1280, 1440, 1920])
  for (const [cut, search] of Object.entries(CUTS))
    test(`${width}, ${cut}: панель настроек ровная; сценарий и подсветка её не сдвигают`, async ({
      page,
    }) => {
      const structure = cut === 'по структуре'
      await mockStageGrid(page, { structure: true })
      await open(page, width, search)
      const before = await toolbar(page, structure)
      const [field, light, scenario, legend, more] = before
      if (width === 375) {
        // 2×2 под полем поиска
        expect(light.y).toBeGreaterThanOrEqual(field.y + field.height)
        expect([light.y, legend.y]).toEqual([scenario.y, more.y])
        expect(legend.y).toBeGreaterThanOrEqual(light.y + light.height)
        expect([light.x, scenario.x]).toEqual([legend.x, more.x])
        for (const b of [scenario, legend, more])
          expect(Math.abs(b.width - light.width)).toBeLessThanOrEqual(1)
      } else
        for (const b of [light, scenario, legend, more]) {
          expect(Math.abs(b.y - field.y)).toBeLessThanOrEqual(1)
          expect(Math.abs(b.height - 40)).toBeLessThanOrEqual(1)
        }
      await noPageScroll(page)

      await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
      await page
        .getByRole('complementary', { name: 'Сценарий' })
        .getByRole('button', { name: /^Синт-Сценарий внешний/ })
        .click()
      await expect(page.getByRole('button', { name: /^Сбросить: Сценарий/ })).toBeVisible()
      expect(await toolbar(page, structure)).toEqual(before)
      await highlight(page, 'direction')
      expect(await toolbar(page, structure)).toEqual(before)
      await noPageScroll(page)
    })
