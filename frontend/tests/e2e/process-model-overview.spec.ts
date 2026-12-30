import { expect, test } from '@playwright/test'
import { mockStageGrid } from './support/stageGridMock'

/**
 * Общий вид процессной модели (спринт 62): пять размеров окна, все виды — панель настроек в своих
 * границах, «Проверка модели · N» на месте, содержимое видно на первом экране, страница вбок не
 * прокручивается. API мокается; данные — «Синт-…».
 */

const VIEWS: [string, string][] = [
  ['граф', 'process-model'],
  ['сетка по владельцам', 'process-model?view=stages&cut=owners'],
  ['сетка по структуре', 'process-model?view=stages&cut=structure&level=position'],
  ['матрица', 'raci?level=position'],
]

for (const [width, height] of [
  [375, 667],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
])
  test(`${width}: панель настроек, ссылка на проверку и первый экран`, async ({ page }) => {
    await mockStageGrid(page, { structure: true, names: true })
    await page.setViewportSize({ width, height })
    for (const [name, search] of VIEWS)
      await test.step(name, async () => {
        await page.goto(`/developer/${search}`)
        const first = page.locator('[data-card], [data-letter], g[data-process]').first()
        await expect(first).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        const link = page.getByRole('button', { name: /^Проверка модели · \d+$/ })
        await expect(link).toBeVisible()
        const problems = await page
          .getByRole('group', { name: 'Настройки схемы' })
          .locator('..')
          .evaluate((panel) => {
            const out: string[] = []
            const area = panel.getBoundingClientRect()
            const shown = [...panel.querySelectorAll<HTMLElement>('button, input')].filter(
              (el) => el.checkVisibility() && !el.closest('[role="dialog"]'),
            )
            const boxes = shown.map((el) => [el, el.getBoundingClientRect()] as const)
            boxes.forEach(([a, x], i) => {
              const text = a.textContent || a.getAttribute('aria-label') || a.id
              if (x.left < area.left - 1 || x.right > area.right + 1 || x.bottom > area.bottom + 1)
                out.push(`за панелью: ${text}`)
              for (const [b, y] of boxes.slice(i + 1)) {
                if (a.contains(b) || b.contains(a)) continue
                // вкладки одной дорожки стоят вплотную
                if (a.role === 'tab' && a.parentElement === b.parentElement) continue
                const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
                const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
                if (w > 1 && h > 1) out.push(`наложение: ${text} и ${b.textContent}`)
              }
            })
            const page = document.documentElement
            if (page.scrollWidth > page.clientWidth) out.push('страница шире окна')
            return out
          })
        expect(problems).toEqual([])
        // телефон: список — ниже настроек, до него — прокрутка; узлы графа — на своём холсте
        if (width >= 768 && name !== 'граф') {
          const row = page.locator('[data-owner-row], tbody tr').first()
          expect((await row.boundingBox())!.y, 'первая строка').toBeLessThan(height - 60)
        }
        // открыть и закрыть проверку: настройки на месте
        const place = () => link.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
        const before = await place()
        await link.click()
        const panel = page.getByRole('complementary', { name: 'Проверка модели' })
        await expect(panel).toBeVisible()
        expect(await place()).toBe(before)
        await panel.getByRole('button', { name: 'Закрыть панель' }).click()
        await expect(panel).toHaveCount(0)
        await expect(link).toBeFocused()
      })
  })
