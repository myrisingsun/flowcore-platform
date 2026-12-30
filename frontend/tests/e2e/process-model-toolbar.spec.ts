import { expect, test, type Locator, type Page } from '@playwright/test'
import { highlight, openPanel, openWindow, setView } from './support/modelToolbar'
import { mockModelToolbar } from './support/modelToolbarMock'

/**
 * Панель настроек «Процессной модели» (спринт 55, ADR-44): ряд кнопок по измеренным координатам,
 * метки включённых настроек, «Сбросить всё», полный экран, телефон, гость. API мокается; данные
 * синтетические («Синт-…»).
 */

const PATH = '/developer/process-model'
const BUTTONS = ['Подсветка', 'Сценарий', 'Вид', 'Ещё']
const SCENARIO = 'Синт-Сценарий внешний'
const OWNER = 'Синт-Директор по продажам'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const node = (page: Page, number: string) => page.locator(`g[data-process="${number}"]`)
const chips = (page: Page) =>
  page
    .getByRole('button', { name: /^Сбросить: / })
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')?.slice(10)))
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams)

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

/** Рамки поля поиска (поле с фоном, а не сам `input`) и кнопок. */
const row = async (page: Page) => [
  await box(page.getByRole('searchbox', { name: 'Поиск процесса' }).locator('..')),
  ...(await Promise.all(BUTTONS.map((name) => box(button(page, name))))),
]

async function open(page: Page, size: { width: number; height: number }, search = '') {
  await page.setViewportSize(size)
  await page.goto(PATH + search)
  await expect(node(page, '2.1')).toHaveCount(1)
  await page.evaluate(() => document.fonts.ready)
}

async function applyScenario(page: Page) {
  await button(page, 'Сценарий').click()
  await page
    .getByRole('complementary', { name: 'Сценарий' })
    .getByRole('button', { name: new RegExp(`^${SCENARIO}`) })
    .click()
  await expect.poll(() => query(page).sc).toBe('2')
}

const noScroll = async (page: Page) => {
  const doc = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(doc.scroll).toBeLessThanOrEqual(doc.client)
}

for (const width of [768, 1024, 1280, 1440, 1920])
  test(`ширина ${width}: поиск и кнопки в одном ряду, настройки их не сдвигают`, async ({
    page,
  }) => {
    await mockModelToolbar(page)
    await open(page, { width, height: 900 })
    const before = await row(page)
    for (const item of before) {
      expect(Math.abs(item.y - before[0].y)).toBeLessThanOrEqual(1)
      expect(Math.abs(item.height - 40)).toBeLessThanOrEqual(1)
    }
    // слева направо, без наложений и внутри карточки панели
    const card = await box(page.getByRole('group', { name: 'Настройки схемы' }))
    before.slice(1).forEach((item, i) => {
      expect(item.x).toBeGreaterThanOrEqual(before[i].x + before[i].width + 7)
    })
    expect(before[4].x + before[4].width).toBeLessThanOrEqual(card.x + card.width + 1)
    expect(before[0].width).toBeGreaterThanOrEqual(180)
    expect(before[0].width).toBeLessThanOrEqual(360)
    await expect(page.getByRole('group', { name: 'Сейчас включено' })).toHaveCount(0)

    await highlight(page, 'owner', { label: 'Владелец', option: { label: `${OWNER} (2)` } })
    await expect.poll(() => chips(page)).toEqual([`Владелец: ${OWNER}`])
    expect(await row(page)).toEqual(before)
    await applyScenario(page)
    // панель сбоку на узком экране прокручивает страницу к себе
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(() => chips(page)).toHaveLength(2)
    expect(await row(page)).toEqual(before)
    await setView(page, 'Расширенный')
    expect(await row(page)).toEqual(before)
    await noScroll(page)
  })

test('375 px: кнопки 2×2, прокрутки вбок нет, окна настроек целиком на экране снизу', async ({
  page,
}) => {
  await mockModelToolbar(page)
  const size = { width: 375, height: 667 }
  await open(page, size)
  const [search, highlightButton, scenario, view, more] = await row(page)
  expect(highlightButton.y).toBeGreaterThanOrEqual(search.y + search.height)
  expect(highlightButton.y).toBe(scenario.y)
  expect(view.y).toBe(more.y)
  expect(view.y).toBeGreaterThanOrEqual(highlightButton.y + highlightButton.height)
  expect(highlightButton.x).toBe(view.x)
  expect(scenario.x).toBe(more.x)
  for (const item of [scenario, view, more])
    expect(Math.abs(item.width - highlightButton.width)).toBeLessThanOrEqual(1)
  expect(search.width).toBeCloseTo(more.x + more.width - search.x, 0)
  await noScroll(page)

  for (const name of ['Подсветка', 'Вид', 'Ещё'] as const) {
    const dialog = await openWindow(page, name)
    if (name === 'Вид') await dialog.getByRole('radio', { name: 'Расширенный' }).check()
    // лист выезжает снизу — ждём, пока встанет на место
    await expect
      .poll(async () => {
        const b = await box(dialog)
        return Math.round(b.y + b.height)
      })
      .toBe(size.height)
    const sheet = await box(dialog)
    expect(sheet.x).toBe(0)
    expect(sheet.width).toBe(size.width)
    expect(sheet.y).toBeGreaterThanOrEqual(0)
    await noScroll(page)
    await page.keyboard.press('Escape')
    await expect(button(page, name)).toBeFocused()
  }
})

test('метки: «×» снимает только свою настройку; «Сбросить всё» — все, процесс, поиск и вид остаются', async ({
  page,
}) => {
  await mockModelToolbar(page)
  await open(page, { width: 1440, height: 900 })
  await setView(page, 'Расширенный')
  await node(page, '2.8').press('Enter')
  await expect(page.getByRole('complementary', { name: 'Процесс 2.8' })).toBeVisible()
  const dialog = await openWindow(page, 'Подсветка')
  await dialog.getByRole('combobox', { name: 'Трассировка' }).selectOption('to')
  await dialog.getByRole('combobox', { name: 'Глубина' }).selectOption('neighbours')
  await page.keyboard.press('Escape')
  const trace = 'Трассировка: Д.8 — к процессу, соседи'
  await expect.poll(() => chips(page)).toEqual([trace])
  await applyScenario(page)
  await expect.poll(() => query(page)).toEqual({ sel: '2.8', trace: 'to', depth: '1', sc: '2' })
  await expect.poll(() => chips(page)).toEqual([trace, `Сценарий: ${SCENARIO}`])

  await page.getByRole('button', { name: `Сбросить: ${trace}` }).click()
  await expect.poll(() => query(page)).toEqual({ sel: '2.8', sc: '2' })
  await expect.poll(() => chips(page)).toEqual([`Сценарий: ${SCENARIO}`])
  await expect(page.locator('g[data-process][data-inactive]').first()).toBeAttached()

  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('строит')
  await button(page, 'Сбросить всё').click()
  await expect.poll(() => query(page)).toEqual({ sel: '2.8' })
  await expect.poll(() => chips(page)).toEqual([])
  await expect(page.locator('g[data-inactive], g[data-dim]')).toHaveCount(0)
  await expect(page.getByRole('searchbox', { name: 'Поиск процесса' })).toHaveValue('строит')
  await expect(node(page, '2.8')).toHaveAttribute('data-selected', '')
  // закрытие «Сценария» возвращает панель выбранного процесса
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: 'Процесс 2.8' })).toBeVisible()
  const view = await openWindow(page, 'Вид')
  await expect(view.getByRole('radio', { name: 'Расширенный' })).toBeChecked()
})

test('во весь экран: поиск, подсветка, сценарий и вид; Esc — окно, панель, затем режим', async ({
  page,
}) => {
  await mockModelToolbar(page)
  await open(page, { width: 1440, height: 900 })
  await button(page, 'Во весь экран').click()
  const layer = page.getByRole('group', { name: 'Схема во весь экран' })
  await expect(layer).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  const tops = await Promise.all(
    ['Подсветка', 'Сценарий', 'Вид', 'Выйти'].map(
      async (name) => (await box(layer.getByRole('button', { name, exact: true }))).y,
    ),
  )
  for (const y of tops) expect(Math.abs(y - tops[0])).toBeLessThanOrEqual(1)

  await layer.getByRole('searchbox', { name: 'Поиск процесса' }).fill('строит')
  await expect(layer.getByText('Найдено на схеме: 1')).toBeVisible()
  // Esc в заполненном поле очищает его, режим остаётся
  await page.keyboard.press('Escape')
  await expect(layer.getByRole('searchbox', { name: 'Поиск процесса' })).toHaveValue('')
  await expect(layer).toBeVisible()
  await highlight(page, 'direction', {
    label: 'Направление',
    option: { label: 'Синт-Продажи (3)' },
  })
  await expect(layer.locator('g[data-process][data-dim]').first()).toBeAttached()
  await setView(page, 'Расширенный')
  await expect(node(page, '2.3.1.1')).toContainText('в составе')
  await applyScenario(page)
  await expect(layer.locator('g[data-process][data-inactive]').first()).toBeAttached()
  await expect
    .poll(() => chips(page))
    .toEqual(['Подсветка: направление — Синт-Продажи', `Сценарий: ${SCENARIO}`])

  // Esc по одному: окно, боковая панель, режим
  const view = await openWindow(page, 'Вид')
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  await expect(button(page, 'Вид')).toBeFocused()
  await expect(page.getByRole('complementary', { name: 'Сценарий' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(button(page, 'Сценарий')).toBeFocused()
  await expect(layer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(layer).toHaveCount(0)
  await expect(button(page, 'Во весь экран')).toBeFocused()
  // настройки остались
  await expect.poll(() => chips(page)).toHaveLength(2)
})

test('375 px во весь экран: метки одной строкой, схеме — не меньше половины; панель закрывается одним нажатием', async ({
  page,
}) => {
  await mockModelToolbar(page)
  const size = { width: 375, height: 667 }
  await open(page, size, '?sel=2.8&trace=to&sc=2&hide=1')
  await button(page, 'Во весь экран').click()
  const layer = page.getByRole('group', { name: 'Схема во весь экран' })
  await layer.getByRole('searchbox', { name: 'Поиск процесса' }).fill('строит')
  await expect.poll(() => chips(page)).toHaveLength(3)

  // панель поверх узла — «Сценарий»; прокрученная до конца, она закрывается тем же «×»
  await layer.getByRole('button', { name: 'Сценарий', exact: true }).click()
  const side = layer.getByRole('complementary', { name: 'Сценарий' })
  await side.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  const close = side.getByRole('button', { name: 'Закрыть панель' })
  await expect(close).toBeInViewport({ ratio: 1 })
  await close.click()
  await expect(side).toHaveCount(0)
  await layer
    .getByRole('complementary', { name: 'Процесс 2.8' })
    .getByRole('button', { name: 'Закрыть панель' })
    .click()
  await expect(layer.getByRole('complementary')).toHaveCount(0)

  // сценарий и поиск остались: метки в один ряд с «Сбросить всё»
  const marks = layer.getByRole('group', { name: 'Сейчас включено' })
  const reset = await box(marks.getByRole('button', { name: 'Сбросить всё' }))
  const tops = await marks
    .getByRole('button', { name: /^Сбросить/ })
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))
  // трассировка снята вместе с выбором узла: сценарий, скрытие и «Сбросить всё»
  expect(tops).toHaveLength(3)
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1)
  expect(reset.x + reset.width).toBeLessThanOrEqual(size.width - 12)
  const canvas = await box(
    layer
      .locator('svg[aria-label="Схема процессной модели"], [aria-label="Схема процессной модели"]')
      .first(),
  )
  expect(canvas.height).toBeGreaterThanOrEqual(size.height / 2)
  await noScroll(page)
})

test('окно закрывается щелчком вне него; схема под окном не нажимается', async ({ page }) => {
  await mockModelToolbar(page)
  await open(page, { width: 1440, height: 900 })
  const dialog = await openWindow(page, 'Вид')
  // процесс, левый край которого виден рядом с окном
  const left = (await box(dialog)).x
  const canvas = await box(page.getByRole('button', { name: 'Вписать' }))
  const visible = (await Promise.all((await page.locator('g[data-process]').all()).map(box))).find(
    (b) => b.x > canvas.x && b.x + 20 < left && b.y > 340 && b.y + b.height < canvas.y,
  )
  if (!visible) throw new Error('слева от окна нет процессов')
  await page.mouse.click(visible.x + 10, visible.y + visible.height / 2)
  await expect(dialog).toHaveCount(0)
  await expect(button(page, 'Вид')).toBeFocused()
  await expect(page.getByRole('complementary')).toHaveCount(0)
})

test('фокус узла: мышью — без рамки, с клавиатуры — рамка дизайн-кода, а не браузера', async ({
  page,
}) => {
  await mockModelToolbar(page)
  await open(page, { width: 1440, height: 900 })
  await node(page, '2.1').click()
  await page.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(node(page, '2.1')).toBeFocused()
  expect(await node(page, '2.1').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')

  await page.keyboard.press('Enter')
  // до появления панели Escape потерялся бы
  await expect(page.getByRole('complementary', { name: 'Процесс 2.1' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(node(page, '2.1')).toBeFocused()
  const outline = await node(page, '2.1').evaluate((el) => {
    const probe = document.createElement('i')
    probe.style.color = 'var(--ink-900)'
    document.body.append(probe)
    const ink = getComputedStyle(probe).color
    probe.remove()
    const style = getComputedStyle(el)
    return { style: style.outlineStyle, token: style.outlineColor === ink }
  })
  expect(outline).toEqual({ style: 'solid', token: true })
})

test('гость, все настройки: ФИО и текстов нет в адресе, localStorage и sessionStorage', async ({
  page,
}) => {
  await mockModelToolbar(page, 'viewer')
  await open(page, { width: 1440, height: 900 })
  await highlight(page, 'owner', { label: 'Владелец', option: { label: `${OWNER} (2)` } })
  await expect(page.getByRole('complementary', { name: 'Процессы владельца' })).toBeVisible()
  await applyScenario(page)
  const points = await openPanel(page, 'Контрольные точки')
  await expect(points.getByRole('button', { name: /Изменить|Удалить|Добавить/ })).toHaveCount(0)
  // тексты владельцев на схеме есть, в адресе и хранилищах — нет
  await expect(
    page.locator('g[data-process]').filter({ hasText: 'Синт-Владелец' }).first(),
  ).toBeAttached()
  const state = await page.evaluate(() => {
    const url = new URL(location.href)
    return JSON.stringify([
      url.pathname,
      [...url.searchParams],
      history.state,
      { ...localStorage },
      { ...sessionStorage },
    ])
  })
  for (const text of [
    'Синт-Владелец',
    'Синт-Иванов',
    'Синт-Пользователь',
    SCENARIO,
    'Синт-Решение',
  ])
    expect(state).not.toContain(text)
})
