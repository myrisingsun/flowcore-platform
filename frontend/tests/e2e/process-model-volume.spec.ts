import { expect, test, type Page } from '@playwright/test'
import { LARGE } from '../fixtures/largeModel'
import { mockLargeModel } from './support/largeModelMock'

/**
 * Целевой объём (спринт 62): 200 процессов, 100 должностей, 400 связей — смена вида, разреза, уровня,
 * сценария и выбор процесса. API мокается; данные — «Синт-…».
 *
 * В CI тест идёт на dev-сервере: он медленнее сборки, порог тот же. Цифры ADR-47 сняты на сборке. Повторить:
 * `npm run build`, `npx vite preview --port 5295` и конфиг Playwright, у которого `use.baseURL` и
 * `webServer` указывают на этот порт; запуск с `SHOW_TIMES=1` печатает замеры в консоль.
 */

const PATH = '/developer/'
/** порог спринта — от нажатия до кадра, в котором показан новый вид */
const LIMIT = 1000
const ATTEMPTS = 4

const tab = (name: string) => `[role="tab"]:text-is("${name}")`

/**
 * Время от нажатия до отрисованного кадра, в котором есть `ready`. Меряется в странице: время самого
 * Playwright в него не входит.
 */
async function timed(page: Page, target: string, ready: string): Promise<number> {
  const el = await page.locator(target).first().elementHandle()
  return page.evaluate(
    ([node, selector]) =>
      new Promise<number>((resolve, reject) => {
        const start = performance.now()
        const check = () => {
          if (document.querySelector(selector as string))
            // следующий кадр: показанное уже нарисовано
            requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - start)))
          else if (performance.now() - start > 20_000) reject(new Error(`нет ${selector}`))
          else requestAnimationFrame(check)
        }
        ;(node as HTMLElement).click()
        requestAnimationFrame(check)
      }),
    [el, ready] as const,
  )
}

/** Замеры — в отчёте прогона; `SHOW_TIMES=1` — ещё и в консоли. */
function note(name: string, ms: number | Record<string, number>) {
  const text = `${name}: ${typeof ms === 'number' ? Math.round(ms) : JSON.stringify(ms)}`
  test.info().annotations.push({ type: 'мс', description: text })
  if (process.env.SHOW_TIMES) console.log(text)
}

type Step = [name: string, target: string, ready: string]

/**
 * Лучшее из нескольких повторов: на загруженной машине отдельный прогон бывает медленным, а медленный
 * код медленный всегда.
 */
async function measure(page: Page, open: string, first: string, steps: Step[]) {
  const best = new Map<string, number>()
  for (let i = 0; i < ATTEMPTS; i++) {
    await page.goto(PATH + open)
    await expect(page.locator(first).first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const [name, target, ready] of steps) {
      const ms = await timed(page, target, ready)
      best.set(name, Math.min(best.get(name) ?? Infinity, ms))
    }
    if ([...best.values()].every((ms) => ms < LIMIT)) break
  }
  const result = Object.fromEntries([...best].map(([name, ms]) => [name, Math.round(ms)]))
  note(open, result)
  for (const [name, ms] of best) expect(ms, `${name}, мс`).toBeLessThan(LIMIT)
}

const OWNERS = '[aria-label="Процессы по этапам и владельцам"] [data-card]'
const TREE = '[aria-label="Процессы по этапам и структуре"]'
test('смена вида, разреза, уровня и сценария, выбор процесса — до 1 с', async ({ page }) => {
  test.setTimeout(180_000)
  await mockLargeModel(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  await measure(page, 'process-model', 'g[data-process]', [
    ['граф → сетка', tab('Этапы и гейты'), OWNERS],
    ['выбор процесса, владельцы', '[data-card="1.1:1"]', '[data-card][aria-current]'],
    ['снятие выбора', '[data-card="1.1:1"]', `body:not(:has([data-card][aria-current]))`],
    ['разрез по структуре', tab('По структуре'), `${TREE} [data-card]`],
    ['уровень «Направление»', tab('Направление'), `${TREE} [data-depth="1"] [data-card]`],
    ['уровень «Должность»', tab('Должность'), `${TREE} [data-depth="2"] [data-card]`],
    ['выбор процесса, должности', '[data-card="1.1:1"]', '[data-link]'],
    ['сетка → матрица', 'nav a[href$="/raci"]', '[data-raci-board] [data-letter]'],
    ['матрица → граф', 'nav a[href$="/process-model"]', 'g[data-process]'],
  ])

  await measure(page, 'raci?level=block', '[data-letter]', [
    ['матрица: «Направление»', tab('Направление'), 'thead tr:nth-child(2) [data-column="18"]'],
    ['матрица: «Должность»', tab('Должность'), 'thead tr:nth-child(3) [data-column="90"]'],
    ['матрица: выбор процесса', '[data-row="1.2"] button', 'tbody tr[class*="chosen"]'],
  ])

  await measure(page, 'raci?level=position', '[data-letter]', [
    ['матрица: «По этапам»', tab('По этапам'), 'tbody:nth-of-type(8) [data-stage-row]'],
    ['матрица: «Этапы и гейты»', tab('Этапы и гейты'), '[data-raci-board] [data-gate="8"]'],
    ['матрица: выбор повтора', '[data-row="1.2"] button', 'tbody tr[class*="chosen"]'],
    ['матрица: выбор гейта', '[data-gate="1"]', '[role="complementary"][aria-label="Гейт G1"]'],
    ['матрица: «Процессы»', tab('Процессы'), '[data-raci-board]:not(:has([data-stage-row]))'],
  ])

  // весь объём на экране: связи в сетке, строки и столбцы матрицы вместе с пустыми
  await page.goto(`${PATH}process-model?view=stages&cut=owners`)
  await expect(page.locator('[data-link]')).toHaveCount(LARGE.flows)
  await page.goto(`${PATH}raci?level=position`)
  await page.getByRole('button', { name: /^Скрыто пустых столбцов/ }).click()
  await page.getByRole('checkbox', { name: 'Показывать пустые столбцы' }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('tbody tr')).toHaveCount(LARGE.processes)
  await expect(page.locator('thead [data-column]')).toHaveCount(LARGE.positions)
  const wide = await timed(page, '[data-row="1.3"] button', 'tbody tr[class*="chosen"]')
  note('матрица 200 × 100: выбор процесса', wide)
  expect(wide).toBeLessThan(LIMIT)

  for (const [name, open, first] of [
    ['сетка', 'process-model?view=stages&cut=owners', OWNERS],
    [
      'структура, должности',
      'process-model?view=stages&cut=structure&level=position',
      `${TREE} [data-card]`,
    ],
    ['матрица, должности', 'raci?level=position', '[data-letter]'],
  ]) {
    await page.goto(PATH + open)
    await expect(page.locator(first).first()).toBeVisible()
    await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
    await measureScenario(page, name)
  }
})

/** Сценарий включается и снимается в открытой панели; 40 процессов не действуют. */
async function measureScenario(page: Page, name: string) {
  let best = Infinity
  for (let i = 0; i < ATTEMPTS && best >= LIMIT; i++) {
    const on = '[aria-label="Сейчас включено"]'
    const row = '[aria-label="Сохранённые сценарии"] li:nth-child(2) button[aria-pressed]'
    best = Math.min(best, await timed(page, row, on))
    await page.getByRole('button', { name: /^Сбросить: Сценарий/ }).click()
    await expect(page.locator(on)).toHaveCount(0)
  }
  test
    .info()
    .annotations.push({ type: 'мс', description: `сценарий, ${name}: ${Math.round(best)}` })
  if (process.env.SHOW_TIMES) console.log(`сценарий, ${name}: ${Math.round(best)}`)
  expect(best, `сценарий, ${name}, мс`).toBeLessThan(LIMIT)
}

test('указатель в матрице 200 × 100: высоты не меряются, кадры не теряются', async ({ page }) => {
  await mockLargeModel(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${PATH}raci?level=position`)
  await expect(page.locator('[data-letter]').first()).toBeVisible()
  const result = await page.evaluate(async () => {
    const table = document.querySelector('[data-raci-board] table')!
    const cells = [...table.querySelectorAll('tbody tr:nth-child(3) td')].slice(0, 40)
    let measured = 0
    const own = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      measured += 1
      return own.call(this)
    }
    const start = performance.now()
    for (const cell of cells) {
      cell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await new Promise(requestAnimationFrame)
    }
    const ms = (performance.now() - start) / cells.length
    Element.prototype.getBoundingClientRect = own
    return { measured, ms }
  })
  note('указатель: на ячейку', result.ms)
  expect(result.measured).toBe(0)
  // ячейка за 100 мс — запас для загруженной машины; на свободной — один-два кадра
  expect(result.ms).toBeLessThan(100)
})

test('400 линий: бледные, передача другому владельцу заметнее; подсказка — о бледных линиях', async ({
  page,
}) => {
  await mockLargeModel(page)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto(`${PATH}process-model?view=stages&cut=owners`)
  await expect(page.locator('[data-link]')).toHaveCount(LARGE.flows)
  const explain = page.locator('[data-explain]')
  await expect(explain).toHaveText(
    'Связей много, они показаны бледно. Нажмите процесс, чтобы увидеть его связи.',
  )
  const opacity = (kind: string) =>
    page
      .locator(`[data-kind="${kind}"]:has([data-link])`)
      .first()
      .evaluate((el) => Number(getComputedStyle(el).opacity))
  const [transfer, own] = [await opacity('transfer'), await opacity('own')]
  expect(transfer).toBeLessThan(1)
  expect(own).toBeLessThan(transfer)
  await page.locator('[data-card="1.1:1"]').click()
  await expect(explain).toContainText('Выбран процесс 1.1')
  expect(await opacity('transfer')).toBe(1)
})
