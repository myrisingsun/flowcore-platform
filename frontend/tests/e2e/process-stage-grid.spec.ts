import { expect, test, type Locator, type Page } from '@playwright/test'
import { toTree } from '../fixtures/processes'
import { developerGrid } from '../fixtures/stageGrid'
import { mockStageGrid } from './support/stageGridMock'

/**
 * Вид «Этапы и гейты» процессной модели (спринт 58, ADR-47): размеры и закрепление по измеренным
 * прямоугольникам, адрес, полный экран, телефон. API мокается; данные — «Синт-…».
 */

const PATH = '/developer/process-model'
const board = (page: Page) => page.getByRole('group', { name: 'Процессы по этапам и владельцам' })
const card = (page: Page, id: string) => page.locator(`[data-card="${id}"]`)
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams)

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

async function open(page: Page, width: number, height = 900, search = '?view=stages') {
  await page.setViewportSize({ width, height })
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

const scrollRoom = (page: Page) => board(page).evaluate((el) => el.scrollWidth - el.clientWidth)

test('1920: сетка — на всю рабочую область без прокрутки вбок, столбцы равной ширины', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1920, 1080)
  const area = await box(page.getByRole('main'))
  const grid = await box(board(page))
  // поля рабочей области — 40 px (--content-padding-x)
  expect(Math.abs(grid.x - (area.x + 40))).toBeLessThanOrEqual(1)
  expect(Math.abs(grid.x + grid.width - (area.x + area.width - 40))).toBeLessThanOrEqual(1)
  expect(await scrollRoom(page)).toBe(0)
  const widths = await board(page)
    .locator('[data-stage]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
  expect(widths).toHaveLength(8)
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
  expect((await box(page.locator('[data-corner]'))).width).toBe(220)
  await noPageScroll(page)
})

test('карточки не накладываются, стоят под своими этапами, текст не выходит за рамку', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440)
  const problems = await board(page).evaluate((root) => {
    const out: string[] = []
    const cards = [...root.querySelectorAll<HTMLElement>('[data-card]')]
    const rects = cards.map((el) => el.getBoundingClientRect())
    rects.forEach((a, i) =>
      rects.slice(i + 1).forEach((b, j) => {
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
          out.push(`${cards[i].dataset.card} × ${cards[i + 1 + j].dataset.card}`)
      }),
    )
    const columns = [...root.querySelectorAll('[data-stage]')].map((el) =>
      el.getBoundingClientRect(),
    )
    cards.forEach((el, i) => {
      const text = el.firstElementChild!.getBoundingClientRect()
      if (text.top < rects[i].top || text.bottom > rects[i].bottom + 1) out.push(`текст ${i}`)
      // края карточки — внутри столбцов, просвет с границей этапа одинаковый
      const from = columns.find((c) => Math.abs(c.left + 14 - rects[i].left) <= 1)
      const to = columns.find((c) => Math.abs(c.right - 14 - rects[i].right) <= 1)
      if (!from || !to) out.push(`столбец ${el.dataset.card}`)
    })
    return out
  })
  expect(problems).toEqual([])
  // 34 процесса демо-набора, у четырёх — по два повтора, и процесс без владельца
  await expect(board(page).locator('[data-card]')).toHaveCount(39)
  await expect(board(page).locator('[data-owner-row]').last()).toHaveAccessibleName('Без владельца')
  await expect(page.getByText('Без владельца · 1', { exact: true })).toHaveCount(1)
  const unstaged = page.getByRole('group', { name: 'Без этапа' })
  await expect(unstaged.getByRole('button', { name: /^Без этапа · 2/ })).toBeVisible()
  await unstaged.getByRole('button', { name: /^Без этапа · 2/ }).click()
  await expect(unstaged.locator('[data-process]')).toHaveCount(2)
})

test('1024: прокрутка вбок и вниз, первый столбец и шапка на месте', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1024, 768)
  expect(await scrollRoom(page)).toBeGreaterThan(500)
  await noPageScroll(page)
  const grid = await box(board(page))
  const owner = board(page).locator('[data-owner-row] > :first-child').nth(12)
  const head = page.locator('[data-grid-head]')
  const stage = board(page).locator('[data-stage="5"]')
  const before = { head: await box(head), stage: await box(stage) }
  await board(page).evaluate((el) => el.scrollTo(400, 600))
  await expect.poll(async () => (await box(stage)).x).toBe(before.stage.x - 400)
  const after = { head: await box(head), stage: await box(stage), owner: await box(owner) }
  expect(after.head.y).toBe(before.head.y)
  expect(after.stage.y).toBe(before.stage.y)
  expect(after.owner.x).toBe(grid.x)
  // шапка и столбец — поверх карточек, угол — поверх шапки
  const top = (x: number, y: number) =>
    page.evaluate(
      ([px, py]) => {
        const el = document.elementFromPoint(px, py)!
        if (el.closest('[data-corner]')) return 'corner'
        if (el.closest('[data-grid-head]')) return 'head'
        return el.closest('[data-card]') ? 'card' : 'other'
      },
      [x, y],
    )
  for (let x = grid.x + 10; x < grid.x + 215; x += 8) {
    expect(await top(x, after.head.y + 60)).toBe('corner')
    expect(await top(x, after.head.y + after.head.height + 60)).toBe('other')
  }
  expect(await top(grid.x + 400, after.head.y + after.head.height - 4)).toBe('head')
})

for (const width of [768, 1024, 1280, 1440, 1920])
  test(`ширина ${width}: ряд настроек ровный и с вкладками`, async ({ page }) => {
    await mockStageGrid(page)
    await open(page, width)
    const measure = async (names: string[]) => [
      await box(page.getByRole('searchbox', { name: 'Поиск процесса' }).locator('..')),
      ...(await Promise.all(
        names.map((name) => box(page.getByRole('button', { name, exact: true }))),
      )),
    ]
    const check = (items: Awaited<ReturnType<typeof measure>>) => {
      for (const item of items) {
        expect(Math.abs(item.y - items[0].y)).toBeLessThanOrEqual(1)
        expect(Math.abs(item.height - 40)).toBeLessThanOrEqual(1)
      }
      items.slice(1).forEach((item, i) => {
        expect(item.x).toBeGreaterThanOrEqual(items[i].x + items[i].width + 7)
      })
    }
    const stages = await measure(['Подсветка', 'Сценарий', 'Как читать', 'Ещё'])
    check(stages)
    // ряд не выходит за поля карточки настроек
    const bar = await box(page.getByRole('group', { name: 'Настройки схемы' }))
    const last = stages[stages.length - 1]
    expect(last.x + last.width).toBeLessThanOrEqual(bar.x + bar.width + 1)
    const tabs = await box(page.getByRole('tablist', { name: 'Вид процессной модели' }))
    for (const name of ['Выгрузить PDF', 'Во весь экран']) {
      const b = await box(page.getByRole('button', { name, exact: true }))
      const apart =
        tabs.x + tabs.width <= b.x || tabs.y >= b.y + b.height || b.y >= tabs.y + tabs.height
      expect(apart).toBe(true)
    }
    expect(tabs.y + tabs.height).toBeLessThan(stages[0].y)
    await tab(page, 'Граф связей').click()
    await expect(page.getByRole('button', { name: 'Вид', exact: true })).toBeVisible()
    const graph = await measure(['Подсветка', 'Сценарий', 'Вид', 'Ещё'])
    check(graph)
    // ряд на том же месте
    expect([graph[0].x, graph[0].y]).toEqual([stages[0].x, stages[0].y])
    await noPageScroll(page)
  })

/** Карточка целиком: не под шапкой и столбцом владельцев, внутри сетки и окна. */
const whole = (el: Locator) =>
  el.evaluate((node) => {
    const root = node.closest('[role="group"][aria-label^="Процессы по этапам"]')!
    const b = node.getBoundingClientRect()
    const area = root.getBoundingClientRect()
    const corner = root.querySelector('[data-corner]')!.getBoundingClientRect()
    return (
      b.left >= corner.right &&
      b.top >= corner.bottom &&
      b.right <= area.left + root.clientWidth + 1 &&
      b.bottom <= Math.min(area.top + root.clientHeight, window.innerHeight) + 1 &&
      b.top >= 64
    )
  })
const scroll = (page: Page) => board(page).evaluate((el) => [el.scrollLeft, el.scrollTop])
const searchFor = (page: Page, text: string) =>
  page.getByRole('searchbox', { name: 'Поиск процесса' }).fill(text)

test('Tab и Shift+Tab: карточка в фокусе видна целиком; фокус из панели — тоже', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1024, 768)
  const focused = page.locator('[data-card]:focus')
  await board(page).evaluate((el) => el.scrollTo(300, 900))
  await card(page, '5.2.2:1').focus()
  for (const key of ['Shift+Tab', 'Tab'])
    for (let i = 0; i < 14; i++) {
      const before = await focused.getAttribute('data-card')
      await page.keyboard.press(key)
      await expect.poll(() => focused.getAttribute('data-card')).not.toBe(before)
      const [b, area] = [await box(focused), await box(board(page))]
      // карточка шире видимой части целиком не поместится: видно её начало или конец
      if (b.width > area.width - 220 - 74) continue
      await expect.poll(() => whole(focused), { message: `${key} ${i} ${before}` }).toBe(true)
    }
  // этапы в шапке — не под углом и не за краем
  for (const n of [8, 1]) {
    await board(page)
      .getByRole('button', { name: new RegExp(`^${n} · `) })
      .focus()
    await expect
      .poll(async () => {
        const [b, corner] = [
          await box(page.locator(`[data-stage="${n}"]`)),
          await box(page.locator('[data-corner]')),
        ]
        const area = await box(board(page))
        return b.x >= corner.x + corner.width - 1 && b.x + b.width <= area.x + area.width + 1
      })
      .toBe(true)
  }
  // открыли панель с клавиатуры, увели сетку, закрыли — карточка снова видна
  await card(page, '4.2.1:2').press('Enter')
  const panel = page.getByRole('complementary', { name: 'Процесс 4.2.1' })
  await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
  await board(page).evaluate((el) => el.scrollTo(0, 1200))
  await page.keyboard.press('Escape')
  await expect(card(page, '4.2.1:2')).toBeFocused()
  await expect.poll(() => whole(card(page, '4.2.1:2'))).toBe(true)
})

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
])
  test(`${width}×${height}: сетка не выходит за окно; найденное внутри окна`, async ({ page }) => {
    await mockStageGrid(page)
    await open(page, width, height)
    const bottom = async () => {
      const b = await box(board(page))
      return b.y + b.height
    }
    expect(await bottom()).toBeLessThanOrEqual(height)
    await page.getByRole('button', { name: /^Без этапа · 2/ }).click()
    // сценарий и поиск — строка состояния над сеткой
    await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
    await page
      .getByRole('complementary', { name: 'Сценарий' })
      .getByRole('button', { name: /^Синт-Сценарий внешний/ })
      .click()
    await page.getByRole('button', { name: 'Закрыть панель' }).click()
    await searchFor(page, '7.1')
    await expect(
      page.getByText('Найдено процессов: 1 · файл PDF — по всем процессам', { exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('group', { name: 'Без этапа' }).locator('[data-process]'),
    ).toHaveCount(2)
    // 7.1 идёт по всем этапам и шире сетки: по высоте — внутри окна
    await expect
      .poll(async () => {
        const b = await box(card(page, '7.1:1'))
        const corner = await box(page.locator('[data-corner]'))
        return b.y >= corner.y + corner.height && b.y + b.height <= Math.min(await bottom(), height)
      })
      .toBe(true)
    await searchFor(page, '4.3.1')
    await expect.poll(() => whole(card(page, '4.3.1:1'))).toBe(true)
    await expect(page.getByRole('searchbox', { name: 'Поиск процесса' })).toBeInViewport()
    if (height === 900) expect(await bottom()).toBeLessThanOrEqual(height)
  })

test('найденное, но не действующее — белое и с меткой; у приглушённого текст читается', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440, 900, '?view=stages&sc=2')
  const look = (id: string) =>
    card(page, id).evaluate((el) => {
      const channel = (v: number) => {
        const c = v / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      }
      const light = (color: string) => {
        const [r, g, b] = color.match(/\d+/g)!.map(Number)
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
      }
      const back = getComputedStyle(el).backgroundColor
      const contrast = [...el.querySelectorAll('span')].map((span) => {
        const [a, b] = [light(getComputedStyle(span).color), light(back)].sort((x, y) => y - x)
        return (a + 0.05) / (b + 0.05)
      })
      return { back, contrast: Math.min(...contrast), text: el.textContent }
    })
  await expect(card(page, '4.1.1:1')).toContainText('не действует')
  await searchFor(page, '4.1.1')
  await expect.poll(async () => (await look('4.1.1:1')).back).toBe('rgb(255, 255, 255)')
  await expect(card(page, '4.1.1:1')).toContainText('не действует')
  const other = await look('4.1:1')
  expect(other.back).not.toBe('rgb(255, 255, 255)')
  expect(other.text).not.toContain('не действует')
  expect(other.contrast).toBeGreaterThanOrEqual(4.5)
  // выбранная и приглушённая
  await card(page, '4.1:1').click()
  await expect(card(page, '4.1:1')).toHaveAttribute('aria-current', 'true')
  await expect.poll(async () => (await look('4.1:1')).back).not.toBe(other.back)
  expect((await look('4.1:1')).contrast).toBeGreaterThanOrEqual(4.5)
})

test('щелчок не сдвигает сетку, если карточку можно прочитать; повтор — тоже', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1920, 1080)
  await card(page, '4.2.1:2').scrollIntoViewIfNeeded()
  const before = await scroll(page)
  await card(page, '4.2.1:2').click()
  await expect(page.getByRole('complementary', { name: 'Процесс 4.2.1' })).toBeVisible()
  await page.waitForTimeout(200)
  expect(await scroll(page)).toEqual(before)
  // виден край длинной карточки: код и название читаются — сетка на месте
  await board(page).evaluate((el) => el.scrollTo(100, 0))
  // мышью по координатам: `click` сам сдвинул бы карточку от закреплённого столбца
  const edge = await box(card(page, '1.1:1'))
  await page.mouse.click(edge.x + edge.width - 20, edge.y + 20)
  await expect(page.getByRole('complementary', { name: 'Процесс 1.1' })).toBeVisible()
  await page.waitForTimeout(200)
  expect(await scroll(page)).toEqual([100, 0])
})

test('12 этапов: столбцы не уже 160 px, у края — затухание, конец сетки достижим', async ({
  page,
}) => {
  await mockStageGrid(page, { twelve: true })
  await open(page, 1920, 1080)
  const widths = await board(page)
    .locator('[data-stage]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
  expect(widths).toHaveLength(12)
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(159)
  await expect(page.locator('[data-more="right"]')).toHaveCount(1)
  await expect(page.locator('[data-more="bottom"]')).toHaveCount(1)
  await searchFor(page, '8.2')
  await expect.poll(() => whole(card(page, '8.2:1'))).toBe(true)
  await board(page).evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight))
  await expect(page.locator('[data-more]')).toHaveCount(0)
  await noPageScroll(page)
})

for (const width of [1024, 1440])
  test(`ширина ${width}: отметки карточек помещаются, Tab — в видимом порядке`, async ({
    page,
  }) => {
    await mockStageGrid(page)
    await open(page, width, 900, '?view=stages&sc=2')
    const cut = await board(page)
      .locator('[data-card]')
      .evaluateAll((els) =>
        els
          .filter((el) =>
            [el.querySelector('span > span')!, ...el.querySelectorAll('span > span > span')].some(
              (s) =>
                getComputedStyle(s).whiteSpace === 'nowrap' &&
                s.scrollWidth > s.clientWidth + 1 &&
                s.clientWidth > 0,
            ),
          )
          .map((el) => el.getAttribute('data-card')),
      )
    expect(cut).toEqual([])
    await tab(page, 'Граф связей').focus()
    const seen: { x: number; y: number }[] = []
    for (const next of [
      tab(page, 'Этапы и гейты'),
      page.getByRole('button', { name: 'Выгрузить PDF' }),
      page.getByRole('button', { name: 'Во весь экран' }),
      page.getByRole('searchbox', { name: 'Поиск процесса' }),
    ]) {
      await page.keyboard.press('Tab')
      await expect(next).toBeFocused()
      seen.push(await box(next))
    }
    seen.slice(1).forEach((b, i) => expect(b.y > seen[i].y + 20 || b.x > seen[i].x).toBe(true))
  })

test('смена вида — запись истории: «Назад» возвращает прежний вид', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1440, 900, '?view=stages')
  await tab(page, 'Граф связей').click()
  await expect.poll(() => query(page)).toEqual({})
  await page.goBack()
  await expect(board(page)).toBeVisible()
  await expect.poll(() => query(page)).toEqual({ view: 'stages', cut: 'owners' })
  await page.goForward()
  await expect(tab(page, 'Граф связей')).toHaveAttribute('aria-selected', 'true')
})

test('этап открывает окно с документами гейта; «Как читать» — и во весь экран', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440)
  const stage = board(page).getByRole('button', { name: /^3 · Синт-Этап 3/ })
  await stage.focus()
  await page.keyboard.press('Enter')
  const info = page.getByRole('dialog', { name: 'Этап 3 · Синт-Этап 3' })
  await expect(
    info.getByRole('list', { name: 'Артефакты гейта G3' }).getByRole('listitem'),
  ).toHaveCount(4)
  await page.keyboard.press('Escape')
  await expect(stage).toBeFocused()
  await page.getByRole('button', { name: 'Во весь экран' }).click()
  await page.getByRole('button', { name: 'Как читать' }).click()
  const legend = page.getByRole('dialog', { name: 'Как читать сетку' })
  await expect(legend).toContainText('Без него следующий этап не начинается')
  await page.keyboard.press('Escape')
  await expect(legend).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Схема во весь экран' })).toBeVisible()
})

test('поиск: найденное ярче остального, сетка показывает первое; панель — этапы и роли', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440)
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('4.3.1')
  await expect(
    page.getByText('Найдено процессов: 1 · файл PDF — по всем процессам', { exact: true }),
  ).toBeVisible()
  const found = card(page, '4.3.1:1')
  const inBoard = async (el: Locator) => {
    const [b, area, head] = [await box(el), await box(board(page)), page.locator('[data-corner]')]
    const corner = await box(head)
    return (
      b.x >= area.x + corner.width &&
      b.x + b.width <= area.x + area.width + 1 &&
      b.y >= corner.y + corner.height &&
      b.y + b.height <= area.y + area.height
    )
  }
  await expect.poll(() => inBoard(found)).toBe(true)
  const background = (el: Locator) => el.evaluate((node) => getComputedStyle(node).backgroundColor)
  expect(await background(found)).toBe('rgb(255, 255, 255)')
  expect(await background(card(page, '4.3:1'))).not.toBe('rgb(255, 255, 255)')

  await found.click()
  const panel = page.getByRole('complementary', { name: 'Процесс 4.3.1' })
  await expect(panel.getByRole('region', { name: 'Этапы' })).toContainText('этапы 7–8')
  await expect(panel.getByRole('region', { name: 'Роли' })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Включить трассировку' })).toHaveCount(0)
  // панель сузила сетку — карточка по-прежнему видна
  await expect.poll(() => inBoard(found)).toBe(true)
  await panel.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(panel).toHaveCount(0)
  await expect(found).toBeFocused()

  // у повторов фокус возвращается на ту карточку, с которой панель открыта
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('')
  await card(page, '4.2.1:2').press('Enter')
  const second = page.getByRole('complementary', { name: 'Процесс 4.2.1' })
  await expect(second.getByRole('heading', { level: 3 })).toBeFocused()
  await expect(second.getByRole('region', { name: 'Этапы' })).toContainText('этап 6 · 2 из 2')
  await page.keyboard.press('Escape')
  await expect(second).toHaveCount(0)
  await expect(card(page, '4.2.1:2')).toBeFocused()
})

test('адрес открывает тот же вид, сценарий и процесс; ФИО в адресе и хранилищах нет', async ({
  page,
}) => {
  await mockStageGrid(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(PATH)
  await expect(tab(page, 'Граф связей')).toHaveAttribute('aria-selected', 'true')
  await tab(page, 'Этапы и гейты').click()
  await expect(board(page)).toBeVisible()
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  await page
    .getByRole('complementary', { name: 'Сценарий' })
    .getByRole('button', { name: /^Синт-Сценарий внешний/ })
    .click()
  await expect.poll(() => query(page).sc).toBe('2')
  await card(page, '4.1.1:1').click()
  await expect
    .poll(() => query(page))
    .toEqual({ view: 'stages', cut: 'owners', sc: '2', sel: '4.1.1' })
  const url = page.url()
  expect(decodeURIComponent(url)).not.toContain('Иванов')
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  )
  expect(stored).not.toContain('Иванов')

  const other = await page.context().newPage()
  await mockStageGrid(other)
  await other.setViewportSize({ width: 1440, height: 900 })
  await other.goto(url)
  await expect(tab(other, 'Этапы и гейты')).toHaveAttribute('aria-selected', 'true')
  await expect(other.getByRole('complementary', { name: 'Процесс 4.1.1' })).toBeVisible()
  await expect(other.getByRole('button', { name: /^Сбросить: Сценарий: / })).toBeVisible()
  await expect(card(other, '4.1.1:1')).toHaveAccessibleName(/Не действует в выбранном сценарии/)
  // смена вида выбранный процесс не сбрасывает
  await tab(other, 'Граф связей').click()
  await expect.poll(() => query(other)).toEqual({ sc: '2', sel: '4.1.1' })
  await expect(other.getByRole('complementary', { name: 'Процесс 4.1.1' })).toBeVisible()
})

test('открытое окно не меняет высоту сетки: страница под ним закреплена', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1024, 560)
  await page.evaluate(() => window.scrollTo(0, 999))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100)
  const before = (await box(board(page))).height
  await page.getByRole('button', { name: 'Как читать' }).evaluate((el: HTMLElement) => el.click())
  await expect(page.getByRole('dialog', { name: 'Как читать сетку' })).toBeVisible()
  // изменение ширины окна — повторное измерение под открытым окном
  await page.setViewportSize({ width: 1030, height: 560 })
  await page.waitForTimeout(200)
  expect((await box(board(page))).height).toBe(before)
})

test('полный экран включается и выключается, вид остаётся', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1440, 900, '?view=stages&sel=4.1')
  await page.getByRole('button', { name: 'Во весь экран' }).click()
  const layer = page.getByRole('group', { name: 'Схема во весь экран' })
  await expect(layer.getByRole('tab', { name: 'Этапы и гейты' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const grid = await box(board(page))
  expect(grid.y + grid.height).toBeLessThanOrEqual(900)
  expect(grid.height).toBeGreaterThan(650)
  await expect.poll(() => query(page)).toEqual({ view: 'stages', cut: 'owners', sel: '4.1' })
  await layer.getByRole('button', { name: 'Выйти' }).click()
  await expect(layer).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Во весь экран' })).toBeFocused()
  await expect(board(page)).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Процесс 4.1' })).toBeVisible()
})

test('375: список по этапам без прокрутки вбок; гейт и карточки у каждого этапа', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 375, 667)
  await expect(board(page)).toHaveCount(0)
  const list = page.getByRole('group', { name: 'Процессы по этапам' })
  await expect(list.locator('[data-stage]')).toHaveCount(8)
  for (let i = 1; i <= 8; i++) {
    const stage = list.locator(`[data-stage="${i}"]`)
    await expect(stage.locator('[data-gate]')).toHaveCount(1)
    await expect(stage.locator('[data-card]').first()).toBeVisible()
  }
  await noPageScroll(page)
  const outside = await list
    .locator('[data-card], [data-gate]')
    .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().right > 375).length)
  expect(outside).toBe(0)
  await list.locator('[data-stage="2"] [data-card="2.1:1"]').click()
  const panel = page.getByRole('complementary', { name: 'Процесс 2.1' })
  await expect(panel.getByRole('heading', { level: 3 })).toBeInViewport()
  await noPageScroll(page)
  await panel.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(list.locator('[data-stage="2"] [data-card="2.1:1"]')).toBeInViewport()
  // во весь экран гейт — своей высоты
  await page.getByRole('button', { name: 'Во весь экран' }).click()
  await expect(page.getByRole('button', { name: 'Выйти', exact: true })).toBeVisible()
  expect((await box(list.locator('[data-gate]').first())).height).toBeLessThan(80)
})

test('гость смотрит, но не правит; этапов нет — ссылка на справочник', async ({ page }) => {
  await mockStageGrid(page, { role: 'viewer' })
  await open(page, 1440)
  await card(page, '1.1:1').click()
  const panel = page.getByRole('complementary', { name: 'Процесс 1.1' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Изменить этапы и роли' })).toHaveCount(0)

  await mockStageGrid(page, { role: 'viewer', empty: true })
  await page.goto(`${PATH}?view=stages`)
  await expect(page.getByRole('heading', { name: 'Этапы проекта ещё не заведены' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть справочник этапов' })).toHaveCount(0)

  await mockStageGrid(page, { empty: true })
  await page.goto(`${PATH}?view=stages`)
  await expect(page.getByRole('link', { name: 'Открыть справочник этапов' })).toHaveAttribute(
    'href',
    '/developer/process-dictionaries?tab=stages',
  )
})

const gateButton = (page: Page, code: string) =>
  page.getByRole('button', { name: new RegExp(`^Гейт ${code} `) })
const passport = (page: Page, code: string) =>
  page.getByRole('complementary', { name: `Гейт ${code}` })

test('линии: у краёв своих карточек, по горизонтали и вертикали; поверх чужих текстов не идут', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440)
  await expect(page.locator('[data-link]')).toHaveCount(28)
  const problems = await board(page).evaluate((root) => {
    const out: string[] = []
    const svg = root.querySelector('[data-links]')!
    const origin = svg.getBoundingClientRect()
    const cards = [...root.querySelectorAll<HTMLElement>('[data-card]')].map((el) => {
      const r = el.getBoundingClientRect()
      return {
        number: el.dataset.process,
        id: el.dataset.card,
        l: r.left - origin.left,
        r: r.right - origin.left,
        t: r.top - origin.top,
        b: r.bottom - origin.top,
      }
    })
    for (const link of svg.querySelectorAll<SVGGElement>('[data-link]')) {
      const id = link.dataset.link!
      const points = link
        .querySelector('path')!
        .getAttribute('d')!
        .slice(1)
        .split('L')
        .map((p) => p.split(' ').map(Number))
      const [from, to] = id.split('>')
      const touches = (number: string, [x, y]: number[]) =>
        cards.some(
          (c) =>
            c.number === number &&
            x >= c.l - 1 &&
            x <= c.r + 1 &&
            y >= c.t - 1 &&
            y <= c.b + 1 &&
            Math.min(...[x - c.l, x - c.r, y - c.t, y - c.b].map(Math.abs)) <= 1,
        )
      if (!touches(from, points[0])) out.push(`${id}: начало`)
      if (!touches(to, points[points.length - 1])) out.push(`${id}: конец`)
      points.slice(1).forEach(([x2, y2], i) => {
        const [x1, y1] = points[i]
        if (x1 !== x2 && y1 !== y2) out.push(`${id}: наискосок`)
        if (x1 === x2) return
        for (const c of cards)
          if (
            y1 > c.t + 1 &&
            y1 < c.b - 1 &&
            Math.min(x1, x2) < c.r - 1 &&
            Math.max(x1, x2) > c.l + 1
          )
            out.push(`${id} × ${c.id}`)
      })
    }
    for (const tag of svg.querySelectorAll('[data-link-tag] rect')) {
      const r = tag.getBoundingClientRect()
      const [l, t] = [r.left - origin.left, r.top - origin.top]
      for (const c of cards)
        if (l < c.r && l + r.width > c.l && t < c.b && t + r.height > c.t)
          out.push(`метка × ${c.id}`)
    }
    return out
  })
  expect(problems).toEqual([])
  // линии — под карточками: нажатие попадает в карточку
  await card(page, '5.3:1').click()
  await expect(page.getByRole('complementary', { name: 'Процесс 5.3' })).toBeVisible()
})

/** Гейт целиком в окне и не под столбцом владельцев. */
const gateShown = (page: Page, code: string) =>
  gateButton(page, code).evaluate((el) => {
    const root = el.closest('[role="group"][aria-label^="Процессы по этапам"]')!
    const b = el.getBoundingClientRect()
    const area = root.getBoundingClientRect()
    return (
      b.left >= root.querySelector('[data-corner]')!.getBoundingClientRect().right &&
      b.right <= area.left + root.clientWidth &&
      b.top >= 64 &&
      b.bottom <= window.innerHeight
    )
  })

test('1024: последний гейт из адреса — в окне; «К паспорту» — к панели под сеткой', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1024, 768)
  const toPanel = page.getByRole('button', { name: 'К паспорту' })
  await expect(toPanel).toHaveCount(0)
  const id = await gateButton(page, 'G8').getAttribute('data-gate')
  await open(page, 1024, 768, `?view=stages&gate=${id}`)
  await expect.poll(() => gateShown(page, 'G8')).toBe(true)
  await toPanel.click()
  const title = passport(page, 'G8').getByRole('heading', { level: 3 })
  await expect(title).toBeFocused()
  await expect(title).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(gateButton(page, 'G8')).toBeFocused()
  await expect.poll(() => gateShown(page, 'G8')).toBe(true)
  await noPageScroll(page)
  // рядом с сеткой места хватает — кнопки нет
  await page.setViewportSize({ width: 1440, height: 900 })
  await gateButton(page, 'G8').click()
  await expect(page.getByRole('button', { name: 'Снять выбор' })).toBeVisible()
  await expect(toPanel).toBeHidden()
})

for (const width of [1024, 1440])
  test(`ширина ${width}: нажатие мышью по видимому краю карточки не сдвигает сетку`, async ({
    page,
  }) => {
    await mockStageGrid(page)
    await open(page, width, 900, '?view=stages&sel=2.1')
    await expect(page.getByRole('complementary', { name: 'Процесс 2.1' })).toBeVisible()
    // у карточки одного столбца видно 70 px из 140 — меньше, чем нужно, чтобы прочитать название
    const area = await box(board(page))
    const target = await box(card(page, '3.2.1:1'))
    await board(page).evaluate(
      (el, by) => el.scrollBy(by, 0),
      target.x - (area.x + area.width - 70),
    )
    const before = await scroll(page)
    const at = await box(card(page, '3.2.1:1'))
    expect(Math.round(area.x + area.width - at.x)).toBe(70)
    await page.mouse.click(at.x + 30, at.y + 20)
    await expect(page.getByRole('complementary', { name: 'Процесс 3.2.1' })).toBeVisible()
    await page.waitForTimeout(200)
    expect(await scroll(page)).toEqual(before)
  })

test('1440 с полосой прокрутки 17 px: панель справа от сетки', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1423, 900)
  await gateButton(page, 'G2').click()
  await expect(passport(page, 'G2')).toBeVisible()
  const [grid, side] = [await box(board(page)), await box(passport(page, 'G2'))]
  expect(grid.x + grid.width).toBeLessThanOrEqual(side.x)
})

/** Место и высота каждой карточки в сетке, без прокрутки; скрытых сценарием карточек нет. */
const layoutOf = (page: Page) =>
  board(page).evaluate((root) => {
    const top = root.getBoundingClientRect().top - root.scrollTop
    return Object.fromEntries(
      [...root.querySelectorAll<HTMLElement>('[data-card]')].map((el) => {
        const b = el.getBoundingClientRect()
        return [el.dataset.card, [b.top - top, b.height].map((v) => Math.round(v * 10) / 10)]
      }),
    )
  })

for (const width of [1440, 1920])
  test(`ширина ${width}: выбор, поиск и сценарий не меняют высоту карточек`, async ({ page }) => {
    await mockStageGrid(page)
    // названия демо-набора: полужирным — три строки, обычным начертанием — две
    const names: Record<string, string> = {
      '1.1.1': 'Поиск и оценка земельных участков',
      '3.3.1': 'Получение разрешения на ввод',
      '5.2': 'Получение разрешения на ввод',
      '5.2.1': 'Поиск и оценка земельных участков',
    }
    await page.route('**/api/v1/processes/tree', async (route) => {
      const text = JSON.stringify(
        toTree(developerGrid().processes.map((p) => ({ ...p, name: names[p.number] ?? p.name }))),
      )
      await route.fulfill({ contentType: 'application/json', body: text })
    })
    await open(page, width, 1000)
    const before = await layoutOf(page)
    expect(before['1.1.1:1'][1]).toBeGreaterThan(58)
    const start = await box(card(page, '1.1.1:1'))
    const same = async () => {
      await page.waitForTimeout(150)
      expect(await layoutOf(page)).toEqual(before)
    }
    await card(page, '6.1:1').click()
    await expect(page.getByRole('complementary', { name: 'Процесс 6.1' })).toBeVisible()
    await same()
    expect(await box(card(page, '1.1.1:1'))).toMatchObject({ y: start.y })
    await page.getByRole('button', { name: 'Снять выбор' }).click()
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await same()
    await searchFor(page, '7.1')
    await expect(card(page, '1.1.1:1')).toHaveClass(/dim/)
    await same()
    await searchFor(page, '1.1.1')
    await expect(card(page, '1.1.1:1')).not.toHaveClass(/dim/)
    await same()
    await searchFor(page, '')
    await open(page, width, 1000, '?view=stages&sc=2')
    await expect(card(page, '5.2:1')).toHaveClass(/struck/)
    await same()
  })

test.describe('касание', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('1024: строка пояснения одной высоты с выбором и без', async ({ page }) => {
    await mockStageGrid(page)
    await open(page, 1024, 768)
    const line = page.locator('[data-explain]').locator('..')
    const before = (await box(line)).height
    await gateButton(page, 'G2').tap()
    await expect(page.getByRole('button', { name: 'Снять выбор' })).toBeVisible()
    expect((await box(line)).height).toBe(before)
    expect((await box(page.getByRole('button', { name: 'Снять выбор' }))).height).toBeGreaterThan(
      43,
    )
  })
})

test('сценарий без выбора: недействующие связи — светлым пунктиром 1 px, ниже действующих', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440, 900, '?view=stages&sc=2')
  const look = await page.locator('[data-links] [data-link]').evaluateAll((links) => {
    const token = (name: string) => {
      const probe = document.createElement('i')
      probe.style.color = `var(--${name})`
      document.body.append(probe)
      const { color } = getComputedStyle(probe)
      probe.remove()
      return color
    }
    return {
      dim: token('grey-400'),
      strong: [token('graphite-700'), token('grey-500')],
      links: links.map((el) => {
        const wire = getComputedStyle(el.querySelector('path')!)
        const { stroke, strokeWidth, strokeDasharray } = wire
        return { off: 'off' in (el as SVGElement).dataset, stroke, strokeWidth, strokeDasharray }
      }),
    }
  })
  const off = look.links.filter((l) => l.off)
  expect(off.length).toBeGreaterThan(0)
  expect(look.links.slice(0, off.length)).toEqual(off)
  for (const l of off)
    expect([l.stroke, l.strokeWidth, l.strokeDasharray]).toEqual([look.dim, '1px', '5px, 4px'])
  for (const l of look.links.slice(off.length)) {
    expect(look.strong).toContain(l.stroke)
    expect(l.strokeDasharray).toBe('none')
  }
})

for (const width of [1024, 1440, 1920])
  test(`ширина ${width}: паспорт гейта не перекрывает сетку, она прокручивается, фокус переключается`, async ({
    page,
  }) => {
    await mockStageGrid(page)
    await open(page, width, 900)
    await gateButton(page, 'G2').click()
    await expect(passport(page, 'G2')).toBeVisible()
    await expect
      .poll(() => query(page))
      .toEqual({ view: 'stages', cut: 'owners', gate: expect.any(String) })
    const [grid, side] = [await box(board(page)), await box(passport(page, 'G2'))]
    // рядом с панелью не помещаются столбец владельцев и три этапа — панель под сеткой
    if (width > 1024) expect(grid.x + grid.width).toBeLessThanOrEqual(side.x)
    else expect(grid.y + grid.height).toBeLessThanOrEqual(side.y)
    // первый источник виден, даже если стоял ниже
    await expect.poll(() => whole(card(page, '1.1.2:1'))).toBe(true)
    await expect.poll(() => gateShown(page, 'G2')).toBe(true)
    await board(page).evaluate((el) => el.scrollTo(300, 700))
    await expect.poll(async () => (await scroll(page))[1]).toBeGreaterThan(600)
    await gateButton(page, 'G3').click()
    await expect(passport(page, 'G3')).toBeVisible()
    await expect(passport(page, 'G2')).toHaveCount(0)
    await expect(gateButton(page, 'G3')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => gateShown(page, 'G3')).toBe(true)
    await passport(page, 'G3')
      .getByRole('button', { name: /^Источник: 2\.2 / })
      .click()
    await expect(page.getByRole('complementary', { name: 'Процесс 2.2' })).toBeVisible()
    await expect.poll(() => query(page)).toEqual({ view: 'stages', cut: 'owners', sel: '2.2' })
    await expect(page.locator('[data-link][data-state="bright"]')).toHaveCount(2)
    await noPageScroll(page)
  })

test('сценарий меняет счётчик гейта и паспорт одинаково; «Сбросить всё» — исходный вид', async ({
  page,
}) => {
  await mockStageGrid(page)
  await open(page, 1440)
  const look = () =>
    board(page).evaluate((el) =>
      [...el.querySelectorAll('[data-card], [data-gate], [data-link]')].map(
        (node) =>
          `${node.className.toString()}|${node.textContent}|${node.getAttribute('data-state')}`,
      ),
    )
  const before = await look()
  await gateButton(page, 'G4').click()
  await expect(passport(page, 'G4')).toContainText('Обязательные артефакты · 3')
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  const scenario = page.getByRole('complementary', { name: 'Сценарий' })
  await scenario
    .getByRole('combobox', { name: 'Синт-Регион' })
    .selectOption({ label: 'Синт-область' })
  await expect(gateButton(page, 'G4')).toContainText('артефактов: 2')
  await expect(card(page, '5.2.1:1')).toHaveAccessibleName(/Не действует в выбранном сценарии/)
  await page.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(passport(page, 'G4')).toContainText('Обязательные артефакты · 2')
  await expect(passport(page, 'G4')).toContainText('Не требуются в этом сценарии · 1')
  await expect(page.locator('[data-explain]')).toContainText('обязательных артефактов 2')
  await page.getByRole('button', { name: 'Сбросить всё' }).click()
  await expect.poll(() => query(page)).toEqual({ view: 'stages', cut: 'owners' })
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect.poll(look).toEqual(before)
})

test('документ нужен, а источник не действует — предупреждение в паспорте', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1440, 900, '?view=stages&sc=2')
  await gateButton(page, 'G4').click()
  // 5.2 выключен сценарием, вместе с ним — 5.2.1
  await expect(passport(page, 'G4')).toContainText('процесс 5.2.1 в этом сценарии не действует')
  await expect(gateButton(page, 'G4')).toContainText('артефактов: 3')
})

test('клавиатура: гейт открывает паспорт, Esc возвращает на гейт', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 1440)
  await gateButton(page, 'G2').focus()
  await page.keyboard.press('Enter')
  await expect(passport(page, 'G2').getByRole('heading', { level: 3 })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(passport(page, 'G2')).toHaveCount(0)
  await expect(gateButton(page, 'G2')).toBeFocused()
})

test('375: линий нет, паспорт гейта и фокус на процессе — через список', async ({ page }) => {
  await mockStageGrid(page)
  await open(page, 375, 667)
  await expect(page.locator('[data-links]')).toHaveCount(0)
  await gateButton(page, 'G2').click()
  await expect(passport(page, 'G2').getByRole('heading', { level: 3 })).toBeInViewport()
  await noPageScroll(page)
  await passport(page, 'G2')
    .getByRole('button', { name: /^Источник: 1\.1\.2 / })
    .click()
  await expect(page.getByRole('complementary', { name: 'Процесс 1.1.2' })).toBeVisible()
  await page.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await gateButton(page, 'G2').click()
  await page.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(gateButton(page, 'G2')).toBeFocused()
  await expect(gateButton(page, 'G2')).toBeInViewport({ ratio: 1 })
})
