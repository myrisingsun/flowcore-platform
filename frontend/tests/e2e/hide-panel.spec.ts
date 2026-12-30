import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { ADMIN_USER, mockApi } from './support/mockApi'
import { mockStageGrid } from './support/stageGridMock'

/**
 * «Скрыть панель» (спринт 66, ADR-50): по всем страницам с панелью, во весь экран, между разделами и
 * контурами; верхняя полоса. API мокается; данные — «Синт-…».
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } })

const KEY = 'headcount.panel.hidden'
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

interface Case {
  name: string
  path: string
  /** элемент панели */
  control: (page: Page) => Locator
  /** первое содержимое под панелью: поднимается, когда она скрыта */
  content: (page: Page) => Locator
  /** модель и матрица — со своими данными */
  model?: boolean
}

const search = (name: string | RegExp) => (page: Page) => page.getByRole('searchbox', { name })
const combo = (name: string | RegExp) => (page: Page) => page.getByRole('combobox', { name })
const table = (page: Page) => page.locator('main').getByRole('table').first()

const PAGES: Case[] = [
  {
    name: 'карта процессов',
    path: '/developer/processes',
    control: search('Поиск процесса'),
    content: (page) => page.getByText(/^1\.1/).first(),
  },
  {
    name: 'владельцы процессов',
    path: '/developer/process-owners',
    control: search(/^Поиск по ФИО/),
    content: table,
  },
  {
    name: 'процессная модель',
    path: '/developer/process-model',
    model: true,
    control: search('Поиск процесса'),
    content: (page) => page.locator('[data-process]').first(),
  },
  {
    name: 'этапы и гейты',
    path: '/developer/process-model?view=stages',
    model: true,
    control: search('Поиск процесса'),
    content: (page) => page.locator('[data-card]').first(),
  },
  {
    name: 'матрица RACI',
    path: '/developer/raci?level=block',
    model: true,
    control: search('Поиск процесса'),
    content: (page) => page.locator('[data-raci-board]'),
  },
  {
    name: 'справочники процессов',
    path: '/developer/process-dictionaries',
    control: search('Поиск'),
    content: table,
  },
  {
    name: 'органиграмма',
    path: '/developer/orgchart',
    control: search('Поиск должности'),
    content: (page) => page.getByTestId('orgchart-summary'),
  },
  {
    name: 'функциональная структура',
    path: '/developer/structure',
    control: search('Поиск по должности'),
    content: (page) => page.getByRole('tree'),
  },
  {
    name: 'запросы',
    path: '/developer/requests',
    control: (page) => page.getByRole('form', { name: 'Фильтры реестра' }),
    content: table,
  },
  {
    name: 'сравнение',
    path: '/developer/compare?left_request=1&left=10&right_request=2&right=20',
    control: combo('Запрос (первый набор)'),
    content: (page) => page.getByRole('tab', { name: 'Должность' }),
  },
  {
    name: 'юридические должности',
    path: '/developer/legal',
    control: combo('Юридическое лицо'),
    content: table,
  },
  {
    name: 'ИТ-системы',
    path: '/developer/it-systems',
    control: search('Поиск системы'),
    content: table,
  },
  {
    name: 'журнал изменений',
    path: '/developer/audit',
    control: (page) => page.getByRole('group', { name: 'Фильтры журнала' }),
    content: table,
  },
  {
    name: 'реестр рисков',
    path: '/mc/risks',
    control: search('Поиск по тексту'),
    content: table,
  },
  {
    name: 'реестр исполнения',
    path: '/mc/risk-actions',
    control: search('Поиск по коду и названию'),
    content: table,
  },
  { name: 'чек-лист', path: '/mc/checklist', control: search('Поиск'), content: table },
  { name: 'правила грейдов', path: '/mc/grade-rules', control: search('Поиск'), content: table },
  { name: 'флаги качества', path: '/mc/flags', control: combo('Тип пометки'), content: table },
  { name: 'вопросы калибровки', path: '/mc/questions', control: combo('Статус'), content: table },
  {
    name: 'аналитика: тепловая карта',
    path: '/mc/risk-analytics',
    control: search('Поиск по тексту'),
    content: (page) => page.getByRole('heading', { name: 'Тепловая карта' }),
  },
  {
    name: 'аналитика: сводная',
    path: '/mc/risk-analytics?tab=pivot',
    control: combo('Строки'),
    content: table,
  },
  {
    name: 'аналитика: сравнение снимков',
    path: '/mc/risk-analytics?tab=compare&a=1&b=2',
    control: combo('Было'),
    content: table,
  },
  {
    name: 'аналитика: профили',
    path: '/mc/risk-analytics?tab=profile&entity=1',
    control: combo('Юрлицо'),
    content: (page) => page.getByText(/^Риски без отметок юрлиц/),
  },
  {
    name: 'срезы по подразделениям',
    path: '/mc/risk-slices',
    control: (page) => page.getByRole('tablist', { name: 'Дерево' }),
    content: table,
  },
  {
    name: 'справочники рисков: назначения',
    path: '/mc/risk-references?tab=assignments',
    control: combo('Источник'),
    content: table,
  },
]

const toggle = (page: Page) => page.locator('header [data-panel-toggle]')
const top = async (locator: Locator) => Math.round((await locator.boundingBox())!.y)

async function open(page: Page, item: Case) {
  await (item.model ? mockStageGrid(page, { structure: true }) : mockApi(page))
  await page.goto(item.path)
  await expect(item.control(page)).toBeVisible()
  await expect(item.content(page)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** Свои элементы «Скрыть панель»: проверяются всеми правилами AA. */
const OWN = '[data-panel-toggle]:not([hidden] *), [data-panel-line], [data-panel-strip]'
/**
 * Остальная страница — без двух правил, которые нарушало и прежнее содержимое: контраст подписей
 * `label` и доступные имена узлов схем и строк таблиц, не повторяющие видимый текст (2.5.3).
 */
const KNOWN = ['color-contrast', 'label-content-name-mismatch']
async function axe(page: Page, scope: string) {
  const texts = (violations: { id: string; nodes: { target: unknown }[] }[]) =>
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(' | ')}`)
  const own = await new AxeBuilder({ page }).include(OWN).withTags(AA).analyze()
  const all = await new AxeBuilder({ page })
    .include(scope)
    .withTags(AA)
    .disableRules(KNOWN)
    .analyze()
  return [...texts(own.violations), ...texts(all.violations)]
}

for (const item of PAGES)
  test(`${item.name}: скрыть — содержимое выше, перезагрузка — скрыта, показать — на месте`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, item)
    const before = await top(item.content(page))
    await toggle(page).click()
    await expect(toggle(page)).toHaveAccessibleName('Показать панель')
    await expect(toggle(page)).toBeFocused()
    await expect(item.control(page)).toBeHidden()
    await expect.poll(() => top(item.content(page))).toBeLessThan(before - 30)
    // Tab с кнопки не заходит в скрытое
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.closest('[hidden]') === null)).toBe(
        true,
      )
    }
    expect(await axe(page, 'header')).toEqual([])
    expect(await axe(page, 'main')).toEqual([])

    await page.reload()
    await expect(item.content(page)).toBeVisible()
    await expect(item.control(page)).toBeHidden()
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe('1')

    await toggle(page).click()
    await expect(item.control(page)).toBeVisible()
    await expect.poll(() => top(item.content(page))).toBeGreaterThan(before - 5)
  })

test('ИТ-зрелость: панель есть на вкладке «Процессы», на лепестковой — нет', async ({ page }) => {
  await mockApi(page)
  await page.goto('/developer/it-maturity')
  await expect(page.getByRole('tab', { name: 'Процессы' })).toBeVisible()
  await expect(toggle(page)).toHaveCount(0)
  await page.getByRole('tab', { name: 'Процессы' }).click()
  await toggle(page).click()
  await expect(page.getByRole('combobox', { name: 'ИТ-система' })).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Процессы' })).toBeVisible()
})

for (const path of [
  '/developer',
  '/developer/guide',
  '/developer/jobs',
  '/mc/committee',
  '/mc/linking',
  '/mc/risk-unassigned',
  '/mc/risk-notifications',
  '/mc/risk-references',
  '/mc/my-tasks',
])
  test(`${path}: панели нет — кнопки нет`, async ({ page }) => {
    await page.addInitScript((key) => localStorage.setItem(key, '1'), KEY)
    await mockApi(page)
    await page.goto(path)
    await expect(page.locator('header h1')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(toggle(page)).toHaveCount(0)
  })

test('фильтр, переход в другой раздел и контур, показать — введённое на месте', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page)
  await page.goto('/developer/processes')
  const field = page.getByRole('searchbox', { name: 'Поиск процесса' })
  await field.fill('Синт-нет такого')
  await toggle(page).click()
  await expect(page.getByText('Включено фильтров: 1')).toBeVisible()
  await page.getByRole('button', { name: 'Показать панель' }).last().click()
  await expect(field).toHaveValue('Синт-нет такого')
  await expect(toggle(page)).toBeFocused()
  await toggle(page).click()

  await page.getByRole('link', { name: 'ИТ-системы', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'ИТ-системы', level: 2 })).toBeVisible()
  await expect(page.getByRole('searchbox', { name: 'Поиск системы' })).toBeHidden()
  await page.getByRole('tab', { name: 'УК' }).click()
  await expect(page).toHaveURL(/\/mc\/it-systems/)
  await expect(page.getByRole('searchbox', { name: 'Поиск системы' })).toBeHidden()
  await expect(toggle(page)).toHaveAccessibleName('Показать панель')
})

test('кнопка не мигает при переходе между разделами с панелью', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page)
  await page.goto('/developer/process-owners')
  await expect(toggle(page)).toBeVisible()
  await page.evaluate(() => {
    const seen = window as unknown as { gone: number }
    seen.gone = 0
    const watch = () => {
      if (!document.querySelector('header [data-panel-toggle]')) seen.gone += 1
      requestAnimationFrame(watch)
    }
    watch()
  })
  for (const name of ['ИТ-системы', 'Функциональная структура', 'Юридические должности']) {
    await page.getByRole('link', { name, exact: true }).click()
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
    await page.waitForLoadState('networkidle')
  }
  expect(await page.evaluate(() => (window as unknown as { gone: number }).gone)).toBe(0)
})

for (const [name, path, content] of [
  ['матрица', '/developer/raci?level=block&sc=1', '[data-process]'],
  ['этапы и гейты', '/developer/process-model?view=stages&sc=1', '[data-card]'],
  ['граф', '/developer/process-model?sc=1', '[data-process]'],
])
  for (const width of [375, 1440])
    test(`${name}, ${width}, во весь экран: панель скрывается, «Выйти» видно`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 375 ? 667 : 900 })
      await mockStageGrid(page, { structure: true })
      await page.goto(path)
      const full = page.getByRole('button', { name: 'Во весь экран' })
      await expect(page.locator(content).first()).toBeAttached()
      await full.click()
      const layer = page.getByRole('group', { name: /во весь экран$/ })
      const area = layer.locator('[class*="stageFull"]')
      const exit = layer.getByRole('button', { name: 'Выйти' })
      const before = (await area.boundingBox())!
      await expect(exit).toBeInViewport()
      await layer.getByRole('button', { name: 'Скрыть панель' }).click()
      await expect(layer.getByRole('searchbox')).toBeHidden()
      await expect(layer.getByText('Включено фильтров: 1')).toBeVisible()
      await expect(exit).toBeInViewport()
      const after = (await area.boundingBox())!
      expect(after.y).toBeLessThan(before.y)
      expect(after.height).toBeGreaterThan(before.height)
      const show = layer.getByRole('button', { name: 'Показать панель' })
      await expect(show).toBeFocused()
      expect(await axe(page, '[role="group"][aria-label$="во весь экран"]')).toEqual([])
      await show.click()
      await expect(layer.getByRole('searchbox')).toBeVisible()
      await layer.getByRole('button', { name: 'Скрыть панель' }).click()
      await exit.click()
      await expect(full).toBeFocused()
      await expect(page.getByRole('searchbox', { name: 'Поиск процесса' })).toBeHidden()
    })

test('холсты и таблицы занимают место скрытой панели', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  await mockStageGrid(page, { structure: true })
  for (const [path, area] of [
    ['/developer/orgchart', 'main svg[role="group"], main [class*="canvas"]'],
    ['/developer/process-model', 'main [class*="canvas"]'],
    ['/developer/processes?details=all', 'main [class*="canvas"]'],
    ['/developer/raci?level=position', '[data-raci-board]'],
  ]) {
    await page.goto(path)
    const box = page.locator(area).first()
    await expect(box).toBeVisible()
    await page.waitForLoadState('networkidle')
    const before = (await box.boundingBox())!
    await toggle(page).click()
    await expect
      .poll(async () => (await box.boundingBox())!.height, { message: path })
      .toBeGreaterThan(before.height + 30)
    const after = (await box.boundingBox())!
    // без панели всё помещается в окно
    expect(after.y + after.height, path).toBeLessThanOrEqual(1100)
    await toggle(page).click()
  }
})

const TITLES: Array<[string, string]> = [
  ['developer', 'structure'],
  ['developer', 'process-dictionaries'],
  ['developer', 'legal'],
  ['mc', 'structure'],
  ['mc', 'process-dictionaries'],
  ['mc', 'risk-unassigned'],
  ['mc', 'risk-exports'],
]
for (const width of [375, 768, 1024, 1200, 1280, 1366, 1440, 1600, 1920])
  test(`верхняя полоса ${width}: название раздела целиком, без наложений`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockApi(page)
    await page.route('**/api/v1/auth/me', (route) =>
      route.fulfill({
        json: {
          ...ADMIN_USER,
          full_name: 'Синт-Константинопольская Александра Владиславовна',
          contours: ADMIN_USER.contours.map((c) => ({
            ...c,
            org_name: 'Синт-Организация с длинным названием',
          })),
        },
      }),
    )
    for (const [contour, section] of TITLES) {
      await page.goto(`/${contour}/${section}`)
      await expect(page.locator('header h1')).toBeVisible()
      await page.waitForLoadState('networkidle')
      await page.evaluate(() => document.fonts.ready)
      const problems = await page.evaluate(() => {
        const header = document.querySelector('header')!
        const out: string[] = []
        const h1 = header.querySelector('h1')!
        if (h1.scrollWidth > h1.clientWidth + 1 || h1.scrollHeight > h1.clientHeight + 1)
          out.push('название обрезано')
        // слова целы: строк не больше, чем слов
        const range = document.createRange()
        range.selectNodeContents(h1)
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
        if (lines > Math.min(2, h1.textContent!.split(' ').length)) out.push(`строк: ${lines}`)
        const text = h1.textContent!
        const node = h1.firstChild!
        for (const word of text.matchAll(/\S+/g)) {
          range.setStart(node, word.index)
          range.setEnd(node, word.index + word[0].length)
          if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1)
            out.push(`слово разорвано: ${word[0]}`)
        }
        const items = [
          h1,
          ...header.querySelectorAll('button, a, [role="tablist"], [class*="userName"]'),
        ]
          .filter((el) => !el.parentElement!.closest('[role="tablist"]'))
          .map((el) => ({ el, box: el.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 0)
        items.forEach(({ el, box }, i) => {
          if (box.right > window.innerWidth + 1) out.push(`за краем: ${el.className}`)
          for (const other of items.slice(i + 1))
            if (
              box.left < other.box.right - 1 &&
              other.box.left < box.right - 1 &&
              box.top < other.box.bottom - 1 &&
              other.box.top < box.bottom - 1
            )
              out.push(`наложение: ${el.className} и ${other.el.className}`)
        })
        if (document.documentElement.scrollWidth > window.innerWidth) out.push('прокрутка вбок')
        return out
      })
      expect(problems, `${contour}/${section}`).toEqual([])
    }
  })
