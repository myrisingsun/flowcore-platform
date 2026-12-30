import { expect, test, type Locator, type Page } from '@playwright/test'
import { ownerKey } from '../fixtures/stageGrid'
import { position } from '../fixtures/structure'
import { mockStageGrid } from './support/stageGridMock'

/**
 * Раздел «Матрица RACI» (спринты 61 и 63–65, ADR-48, ADR-49): закреплённые шапка, первый столбец и итоги, размеры,
 * подсветка, выгрузка, телефон, выбор участников, этапы и гейты. API мокается; данные — «Синт-…».
 */

const PATH = '/developer/raci'
const board = (page: Page) => page.locator('[data-raci-board]')
const pos = (n: number) => `&pos=${encodeURIComponent(ownerKey(n))}`

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  if (!b) throw new Error('элемент не показан')
  return b
}

async function open(page: Page, width: number, height = 900, search = `?level=position`) {
  await page.setViewportSize({ width, height })
  await page.goto(PATH + search)
  await expect(page.locator('[data-letter]').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const noPageScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
  [1920, 1080],
])
  test(`${width}: шапка, первый столбец и итоги на месте при прокрутке, строки видны`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true, names: true })
    for (const level of ['block', 'direction', 'position']) {
      await open(page, width, height, `?level=${level}`)
      const parts = () =>
        board(page).evaluate((root) => {
          const area = root.getBoundingClientRect()
          const at = (selector: string) => root.querySelector(selector)!.getBoundingClientRect()
          const head = at('thead')
          const foot = at('tfoot')
          const first = at('tbody th')
          const corner = at('[data-corner]')
          return {
            head: Math.round(head.top - area.top),
            foot: Math.round(foot.bottom - area.top - root.clientHeight),
            first: Math.round(first.left - area.left),
            corner: Math.round(corner.left - area.left),
            total: Math.round(at('tfoot th').left - area.left),
            room: Math.round(foot.top - head.bottom),
          }
        })
      const calm = await parts()
      expect(calm).toMatchObject({ head: 0, first: 0, corner: 0, total: 0 })
      expect(calm.room, `${level}: место для строк`).toBeGreaterThan(130)
      const moved = await board(page).evaluate((root) => {
        root.scrollTo(400, 500)
        return [root.scrollLeft, root.scrollTop]
      })
      expect(moved[1]).toBeGreaterThan(0)
      if (level === 'position') expect(moved[0]).toBeGreaterThan(0)
      expect(await parts()).toEqual({ ...calm, foot: 0 })
      // закреплённое — поверх прокрученных букв
      await board(page).scrollIntoViewIfNeeded()
      const covered = await board(page).evaluate((root) => {
        const area = root.getBoundingClientRect()
        const over = (selector: string, x: number, y: number) =>
          document.elementFromPoint(area.left + x, y)?.closest(selector) != null
        const top = area.top + 12
        const bottom = area.top + root.clientHeight - 12
        return [over('thead', 12, top), over('tfoot', 12, bottom), over('thead', 400, top)]
      })
      expect(covered).toEqual([true, true, true])
      await noPageScroll(page)
    }
  })

for (const width of [768, 1024, 1440, 1920])
  test(`${width}: заголовки столбцов — внутри своих ячеек, обрезанное — с подсказкой`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    for (const level of ['block', 'direction', 'position']) {
      await open(page, width, 900, `?level=${level}`)
      const problems = await board(page).evaluate((root) => {
        const out: string[] = []
        for (const th of root.querySelectorAll<HTMLElement>('thead th, tbody th, tfoot td')) {
          const cell = th.getBoundingClientRect()
          for (const el of th.querySelectorAll<HTMLElement>('span')) {
            const b = el.getBoundingClientRect()
            if (b.right > cell.right + 1 || b.bottom > cell.bottom + 1 || b.left < cell.left - 1)
              out.push(`за краем: ${el.textContent}`)
            if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
              out.push(`шире: ${el.textContent}`)
            if (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) {
              const full = el.closest('[title]')?.getAttribute('title') ?? ''
              if (!full.includes(el.textContent!)) out.push(`без подсказки: ${el.textContent}`)
            }
          }
        }
        return out
      })
      expect(problems).toEqual([])
    }
  })

test('наведение и фокус отмечают строку и столбец без сдвига', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440)
  const layout = () =>
    board(page).evaluate((root) =>
      [...root.querySelectorAll('th, td')].slice(0, 400).map((el) => {
        const b = el.getBoundingClientRect()
        return [b.left, b.top, b.width, b.height].map(Math.round).join()
      }),
    )
  const before = await layout()
  const cell = page.locator('tbody td > button').first()
  await cell.hover()
  const column = await cell.evaluate((el) => (el.parentElement as HTMLTableCellElement).cellIndex)
  const hot = board(page).locator('[data-hot]')
  await expect(hot).toHaveAttribute('data-column', String(column - 1))
  const back = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).backgroundColor)
  const calm = await back(page.locator('tbody tr').nth(5).locator('th'))
  expect(await back(cell.locator('xpath=ancestor::tr'))).not.toBe(calm)
  expect(await back(page.locator('col[class*="hot"]'))).not.toBe('rgba(0, 0, 0, 0)')
  expect(await layout()).toEqual(before)
  await page.mouse.move(0, 0)
  await expect(hot).toHaveCount(0)
  await cell.focus()
  await expect(hot).toHaveCount(1)
  expect(await layout()).toEqual(before)
})

test('буквы различаются видом, контраст текста — не ниже 4,5:1', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440, 900, `?level=block`)
  const looks = await board(page).evaluate((root) => {
    const out: Record<string, string> = {}
    for (const el of root.querySelectorAll<HTMLElement>('[data-letter]')) {
      const c = getComputedStyle(el)
      out[el.dataset.letter!] = `${c.backgroundColor}|${c.borderTopStyle}`
    }
    return out
  })
  expect(Object.keys(looks).sort()).toEqual(['A', 'C', 'I', 'R'])
  expect(new Set(Object.values(looks)).size).toBe(4)
  for (const extra of ['', '&sel=4.1.2', pos(2)]) {
    await open(page, 1440, 900, `?level=position${extra}`)
    await page.locator('tbody td > button').first().hover()
    const worst = await board(page).evaluate((root) => {
      const light = (color: string) => {
        const [r, g, b] = color
          .match(/\d+/g)!
          .map((v) => Number(v) / 255)
          .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const back = (el: Element): string => {
        const own = getComputedStyle(el).backgroundColor
        return own === 'rgba(0, 0, 0, 0)' ? back(el.parentElement!) : own
      }
      let min = 21
      for (const el of root.querySelectorAll('span, b, tfoot th')) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue
        const [a, b] = [light(getComputedStyle(el).color), light(back(el))].sort((x, y) => y - x)
        min = Math.min(min, (a + 0.05) / (b + 0.05))
      }
      return min
    })
    expect(worst).toBeGreaterThanOrEqual(4.5)
  }
})

test('выбранный процесс и должность из адреса — на виду; нажатие мышью таблицу не сдвигает', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  const clear = (selector: string) =>
    board(page).evaluate((root, s) => {
      const b = root.querySelector(s)!.getBoundingClientRect()
      const area = root.getBoundingClientRect()
      const at = (q: string) => root.querySelector(q)!.getBoundingClientRect()
      return (
        b.top >= at('thead').bottom - 1 &&
        b.bottom <= at('tfoot').top + 1 &&
        b.left >= at('[data-corner]').right - 1 &&
        b.right <= area.left + root.clientWidth + 1
      )
    }, selector)
  await open(page, 1440, 900, `?level=position&sel=5.2.2`)
  await expect(page.getByRole('complementary', { name: 'Процесс 5.2.2' })).toBeVisible()
  await expect.poll(() => clear('td > [data-process="5.2.2"]')).toBe(true)
  await open(page, 1440, 900, `?level=position${pos(30)}`)
  await expect(page.getByRole('complementary', { name: 'Паспорт должности' })).toBeVisible()
  await expect(board(page).locator('[aria-pressed="true"]')).toBeInViewport({ ratio: 1 })

  await open(page, 1440)
  await board(page).evaluate((root) => root.scrollTo(300, 200))
  const row = board(page).locator('tbody th button[data-process="2.1"]')
  await row.scrollIntoViewIfNeeded()
  const before = await board(page).evaluate((el) => [el.scrollLeft, el.scrollTop])
  await row.click()
  await expect(page.getByRole('complementary', { name: 'Процесс 2.1' })).toBeVisible()
  await page.waitForTimeout(200)
  expect(await board(page).evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
})

for (const width of [375, 768, 1024, 1440, 1920])
  test(`ширина ${width}: выбор не меняет высоту строки пояснения`, async ({ page }) => {
    await mockStageGrid(page, { structure: true })
    const heights: number[] = []
    for (const chosen of ['', '&sel=4.1.2', '&sel=5.3', pos(14)]) {
      await open(page, width, 900, `?level=position${chosen}`)
      heights.push(Math.round((await box(page.locator('[data-explain]').locator('..'))).height))
    }
    expect(new Set(heights).size, heights.join(', ')).toBe(1)
  })

test('прежняя ссылка и история: «Назад» возвращает матрицу; сценарий и процесс сохранены, ФИО в адресе нет', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/developer/process-model?view=raci&level=direction&sc=2&sel=2.1')
  await expect(page).toHaveURL(/\/developer\/raci\?[^?]*$/)
  await expect(page.getByRole('complementary', { name: 'Процесс 2.1' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Направление' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  expect(new URL(page.url()).searchParams.has('view')).toBe(false)
  const rows = await page.locator('tbody tr').count()
  await page.getByRole('link', { name: 'Процессная модель' }).click()
  await expect(page.locator('g[data-process]').first()).toBeVisible()
  await expect(
    page.getByRole('tablist', { name: 'Вид процессной модели' }).getByRole('tab'),
  ).toHaveText(['Граф связей', 'Этапы и гейты'])
  expect(new URL(page.url()).search).toBe('')
  await page.goBack()
  await expect(page.locator('tbody tr')).toHaveCount(rows)
  expect(new URL(page.url()).searchParams.get('sc')).toBe('2')
  // второй сценарий убирает 4.1.1, 5.2 и вложенные в них
  await expect(page.locator('tbody [data-row="4.1.1"]')).toHaveCount(0)
  await page.getByRole('button', { name: /^Сбросить: Сценарий/ }).click()
  await expect(page.locator('tbody [data-row="4.1.1"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Должность' }).click()
  await page.locator('thead button').first().click()
  await expect.poll(() => new URL(page.url()).searchParams.get('pos')).toBeTruthy()
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  )
  expect(decodeURIComponent(page.url()) + stored).not.toMatch(/Иван|И\.И\./)
})

test('выгрузка: файл с именем сервера при том же уровне и сценарии; ошибка — уведомлением', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true, role: 'viewer' })
  const seen: string[] = []
  await page.route('**/api/v1/process-model/raci.xlsx?*', (route) => {
    seen.push(new URL(route.request().url()).search)
    return seen.length === 1
      ? route.fulfill({
          body: 'xlsx',
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Матрица_RACI-Синт-28122026.xlsx')}`,
          },
        })
      : route.fulfill({
          status: 404,
          contentType: 'application/problem+json',
          body: JSON.stringify({ title: 'Not Found', status: 404, detail: 'Сценарий не найден' }),
        })
  })
  await open(page, 1440, 900, `?level=block&sc=2`)
  const button = page.getByRole('button', { name: 'Выгрузить в Excel' })
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
  expect(download.suggestedFilename()).toBe('Матрица_RACI-Синт-28122026.xlsx')
  await button.click()
  await expect(page.getByText(/^Сценарий удалён/)).toBeVisible()
  expect(seen).toEqual(Array(2).fill('?level=block&scenario_id=2'))
})

test.describe('телефон', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('375: список без горизонтальной прокрутки, должности по ролям, паспорта', async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    for (const level of ['block', 'direction', 'position']) {
      await open(page, 375, 667, `?level=${level}`)
      const list = page.getByRole('list', { name: 'Матрица RACI по процессам' })
      await expect(list).toBeVisible()
      await expect(page.getByRole('table')).toHaveCount(0)
      await noPageScroll(page)
      const outside = await list
        .locator('*')
        .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().right > 375).length)
      expect(outside).toBe(0)
    }
    const small = await page
      .locator('[data-explain] ~ *, ul button')
      .evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).length)
    expect(small).toBe(0)
    const person = page
      .getByRole('list', { name: 'Матрица RACI по процессам' })
      .getByRole('button', { name: /^Синт-Должность 12 / })
      .first()
    await person.click()
    const panel = page.getByRole('complementary', { name: 'Паспорт должности' })
    await expect(panel.getByRole('heading', { level: 3 })).toBeInViewport()
    await noPageScroll(page)
    await panel.getByRole('button', { name: 'Закрыть панель' }).click()
    await expect(person).toBeFocused()
    await expect(person).toBeInViewport()
  })
})

for (const width of [375, 768, 1024, 1440, 1920])
  test(`${width}: панель настроек — внутри карточки, без наложений`, async ({ page }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, width, 900)
    for (const full of [false, true]) {
      if (full) await page.getByRole('button', { name: 'Во весь экран' }).click()
      const items = await page.getByRole('button', { name: 'Выгрузить в Excel' }).evaluate((el) => {
        const root = el.closest('[aria-label="Настройки схемы"]')!.parentElement!
        const area = root.getBoundingClientRect()
        const boxes = [
          ...root.querySelectorAll('input, button:not([role="tab"]), [role="tablist"]'),
        ]
          .map((x) => x.getBoundingClientRect())
          .filter((b) => b.width > 0)
        const out: string[] = []
        boxes.forEach((a, i) => {
          if (a.right > area.right + 1 || a.left < area.left - 1) out.push(`за краем ${i}`)
          for (const b of boxes.slice(i + 1))
            if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
              out.push(`наложение ${i}`)
        })
        return out
      })
      expect(items).toEqual([])
      if (full) await expect(page.locator('[data-letter]').first()).toBeVisible()
    }
  })

/** Оргструктура из одного блока, ролей в нём ни у кого нет: владельцы и исполнители — вне структуры. */
const strange = (page: Page, direction = 'Синт-Другое') =>
  page.route('**/api/v1/process-model/structure', (route) =>
    route.fulfill({
      json: {
        import: null,
        blocks: [
          {
            id: 'Синт-Другой',
            name: 'Синт-Другой',
            directions: [
              {
                id: direction,
                name: direction,
                positions: [position(`Синт-Другой|${direction}|Синт-Никто`)],
              },
            ],
          },
        ],
      },
    }),
  )

for (const width of [375, 1024, 1440])
  test(`${width}: ролей в структуре нет — процессы на месте, без прокрутки вбок`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    await strange(page)
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${PATH}?level=position`)
    await expect(
      page.getByText('У этих процессов нет ролей в оргструктуре', { exact: true }),
    ).toBeVisible()
    const row = page.locator('[data-raci-board] tbody button, ul[aria-label^="Матрица"] button')
    await expect(row.first()).toContainText('вне структуры')
    expect(await row.count()).toBeGreaterThan(30)
    await noPageScroll(page)
    if (width > 400) {
      // первый столбец — на всю ширину
      const [table, area] = [await box(page.getByRole('table')), await box(board(page))]
      expect(table.width).toBeGreaterThan(area.width - 24)
    }
  })

test('длинное направление над одним столбцом — до трёх строк, целиком', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  const name = 'Инвестиционно-юридическое направление'
  await strange(page, name)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${PATH}?level=position`)
  await page.getByRole('button', { name: /^Скрыто пустых столбцов/ }).click()
  await page.getByRole('checkbox', { name: 'Показывать пустые столбцы' }).check()
  await page.keyboard.press('Escape')
  const band = board(page).locator(`th[title="${name}"] > span`)
  await expect(band).toBeVisible()
  // узкая группа: место одного столбца
  await band.evaluate((el) => (el.style.width = '116px'))
  expect(await band.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
})

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
])
  test(`${width}: выбранный по ссылке процесс виден целиком и после загрузки шрифта`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true, names: true })
    await page.setViewportSize({ width, height })
    let release = () => {}
    const wait = new Promise<void>((resolve) => (release = resolve))
    // шрифт приходит позже таблицы: названия переносятся иначе, строки становятся выше
    await page.route('**/*.woff2', async (route) => {
      await wait
      await route.continue()
    })
    await page.goto(`${PATH}?level=position&sc=2&sel=2.1`)
    await expect(board(page).locator('[data-row="2.1"]')).toBeVisible()
    await page.waitForTimeout(300)
    release()
    await page.evaluate(() => document.fonts.ready)
    await expect
      .poll(() =>
        board(page).evaluate((root) => {
          const at = (s: string) => root.querySelector(s)!.getBoundingClientRect()
          const row = at('[data-row="2.1"]')
          return {
            underHead: row.top < at('thead').bottom - 1,
            underFoot: row.bottom > at('tfoot').top + 1,
            offPage: row.bottom > window.innerHeight,
          }
        }),
      )
      .toEqual({ underHead: false, underFoot: false, offPage: false })
  })

/** Участники в адресе: должность и целый блок. */
const BLOCK = 'Синт-Блок проектирования и строительства'
const DIRECTOR = `p:${ownerKey(4)}`
const whoSearch = (...ids: string[]) => ids.map((id) => `&who=${encodeURIComponent(id)}`).join('')
const PAIR = whoSearch(DIRECTOR, `b:${BLOCK}`)
const inUrl = (page: Page) => new URL(page.url()).searchParams.getAll('who').sort()
const columns = (page: Page) => board(page).locator('thead [data-column]')
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Участники' })

test('участники мышью: два столбца, уровень раскрывает только блок, процессы возвращаются; ФИО в адресе нет', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true, names: true })
  await open(page, 1440, 900, '?level=block')
  const rows = page.locator('tbody tr')
  const total = await rows.count()
  await page.getByRole('button', { name: 'Участники', exact: true }).click()
  const dialog = dialogOf(page)
  await dialog.getByRole('searchbox').fill('Верхнекамско')
  await dialog.getByRole('treeitem', { name: /^Синт-Должность 4 / }).click()
  await dialog.getByRole('searchbox').fill('')
  await dialog.getByRole('treeitem', { name: BLOCK }).click()
  await expect(dialog.getByText('Выбрано: 2 из 30')).toBeVisible()
  await dialog.getByRole('button', { name: 'Применить' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Участники · 2' })).toBeFocused()
  await expect(columns(page)).toHaveCount(2)
  await expect.poll(() => inUrl(page)).toEqual([`b:${BLOCK}`, DIRECTOR])

  const shown = await rows.count()
  expect(shown).toBeLessThan(total)
  await page.getByRole('button', { name: `Скрыто процессов без участия: ${total - shown}` }).click()
  await page.getByRole('checkbox', { name: 'Показывать все процессы' }).click()
  await expect(rows).toHaveCount(total)
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'Направление' }).click()
  await expect(columns(page)).toHaveCount(4)
  await expect(columns(page).filter({ hasText: 'Синт-Должность 4' })).toHaveCount(1)

  // та же ссылка — та же матрица
  await expect.poll(() => new URL(page.url()).searchParams.get('all')).toBe('1')
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  )
  expect(decodeURIComponent(page.url())).not.toContain('Верхнекамско')
  expect(stored).not.toMatch(/Верхнекамско|синт-должность/i)
  await page.reload()
  await expect(columns(page)).toHaveCount(4)
  await expect(rows).toHaveCount(total)
  await page.getByRole('button', { name: 'Сбросить всё' }).click()
  await expect(page.getByRole('button', { name: 'Участники', exact: true })).toBeVisible()
  await expect.poll(() => inUrl(page)).toEqual([])
})

test('участники с клавиатуры: раскрыть, отметить, применить, отменить', async ({ page }) => {
  await mockStageGrid(page, { structure: true, names: true })
  await open(page, 1440, 900, '?level=block')
  const button = page.getByRole('button', { name: /^Участники/ })
  await button.focus()
  await page.keyboard.press('Enter')
  const dialog = dialogOf(page)
  await dialog.getByRole('searchbox').focus()
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowDown'])
    await page.keyboard.press(key)
  const first = dialog.getByRole('treeitem', { name: /^Синт-Должность 1 / })
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport({ ratio: 1 })
  expect(await first.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')
  await page.keyboard.press(' ')
  await expect(first).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Home')
  await page.keyboard.press(' ')
  await expect(dialog.getByText('Выбрано: 2 из 30')).toBeVisible()
  for (const name of ['Снять все', 'Отмена', 'Применить']) {
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name })).toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(button).toBeFocused()
  await expect(button).toHaveText('Участники · 2')
  await expect(columns(page)).toHaveCount(2)
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Снять все' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button).toHaveText('Участники · 2')
})

test('гость выбирает участников и выгружает их: запрос с who и all_rows', async ({ page }) => {
  await mockStageGrid(page, { structure: true, role: 'viewer' })
  const seen: URLSearchParams[] = []
  await page.route('**/api/v1/process-model/raci.xlsx?*', (route) => {
    seen.push(new URL(route.request().url()).searchParams)
    return route.fulfill({
      body: 'xlsx',
      headers: { 'Content-Disposition': 'attachment; filename="raci.xlsx"' },
    })
  })
  await open(page, 1440, 900, `?level=block&all=1${whoSearch(DIRECTOR)}`)
  await page.getByRole('button', { name: 'Участники · 1' }).click()
  await dialogOf(page).getByRole('treeitem', { name: BLOCK }).click()
  await dialogOf(page).getByRole('button', { name: 'Применить' }).click()
  await expect(columns(page)).toHaveCount(2)
  await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Выгрузить в Excel' }).click(),
  ])
  expect(seen).toHaveLength(1)
  expect(seen[0].getAll('who').sort()).toEqual([`b:${BLOCK}`, DIRECTOR])
  expect(seen[0].get('all_rows')).toBe('true')
  expect(seen[0].get('level')).toBe('block')
})

for (const width of [375, 768, 1024, 1440, 1920])
  test(`${width}: участники — без прокрутки страницы вбок, окно и шапка целы`, async ({ page }) => {
    await mockStageGrid(page, { structure: true, names: true })
    for (const level of ['block', 'direction', 'position']) {
      await open(page, width, 900, `?level=${level}${PAIR}`)
      await noPageScroll(page)
      if (width < 768) continue
      // ячейки шапки не накладываются, столбцы доходят до её низа, тексты внутри
      const problems = await board(page).evaluate((root) => {
        const out: string[] = []
        const head = root.querySelector('thead')!.getBoundingClientRect()
        const cells = [...root.querySelectorAll<HTMLElement>('thead th')]
        const boxes = cells.map((th) => th.getBoundingClientRect())
        cells.forEach((th, i) => {
          const a = boxes[i]
          if (th.matches('[data-column]') && Math.abs(a.bottom - head.bottom) > 1)
            out.push(`не до низа: ${th.textContent}`)
          for (const el of th.querySelectorAll('span')) {
            const b = el.getBoundingClientRect()
            if (b.right > a.right + 1 || b.bottom > a.bottom + 1)
              out.push(`за краем: ${el.textContent}`)
          }
          for (const b of boxes.slice(i + 1))
            if (
              a.left < b.right - 1 &&
              b.left < a.right - 1 &&
              a.top < b.bottom - 1 &&
              b.top < a.bottom - 1
            )
              out.push(`наложение: ${th.textContent}`)
        })
        return out
      })
      expect(problems, level).toEqual([])
    }
    await page.getByRole('button', { name: /^Участники · 2/ }).click()
    const dialog = dialogOf(page)
    await expect(dialog.getByRole('button', { name: 'Применить' })).toBeInViewport({ ratio: 1 })
    await noPageScroll(page)
    expect(
      await dialog.evaluate((el) =>
        [el, ...el.querySelectorAll('[role="tree"], [role="treeitem"]')].every(
          (x) => x.scrollWidth <= x.clientWidth + 1,
        ),
      ),
    ).toBe(true)
  })

// ---------- этапы и гейты (спринт 65) ----------

const GATES = 'level=block&rows=gates'
const query = (page: Page, name: string) => new URL(page.url()).searchParams.get(name)

test('строки мышью: этапы, гейты и документы, повторы процесса, паспорта, один этап; адрес — та же матрица', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true, names: true })
  await open(page, 1440, 900, '?level=block')
  const totals = board(page).locator('tfoot')
  const before = await totals.innerText()
  await page.getByRole('tab', { name: 'По этапам' }).click()
  await expect(board(page).locator('[data-stage-row]')).toHaveCount(9)
  await expect(board(page).locator('[data-gate]')).toHaveCount(0)
  // два интервала: 2–3 и 5
  await expect(board(page).locator('[data-row="5.1"]')).toHaveCount(3)
  expect(await totals.innerText()).toBe(before)

  await page.getByRole('tab', { name: 'Этапы и гейты' }).click()
  await expect(board(page).locator('[data-gate]')).toHaveCount(8)
  expect(await totals.innerText()).toBe(before)
  await expect.poll(() => query(page, 'rows')).toBe('gates')

  // нажатый повтор остаётся на месте, отмечены все
  const repeat = board(page).locator('[data-row="5.1"] button').last()
  await repeat.scrollIntoViewIfNeeded()
  const top = await board(page).evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(300)
  await repeat.click()
  await expect(page.getByRole('complementary', { name: 'Процесс 5.1' })).toBeVisible()
  await expect(board(page).locator('tr[class*="chosen"]:has([data-row="5.1"])')).toHaveCount(3)
  await expect(repeat).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(repeat).toBeFocused()

  await board(page).locator('[data-gate="4"]').click()
  await expect(page.getByRole('complementary', { name: 'Гейт G4' })).toBeVisible()
  await expect.poll(() => query(page, 'gate')).toBe('4')
  const document = board(page).locator('tr[data-document] th button[data-source="3.1"]')
  await document.click()
  await expect(page.getByRole('complementary', { name: 'Процесс 3.1' })).toBeVisible()
  await expect.poll(() => query(page, 'gate')).toBeNull()
  await page.keyboard.press('Escape')
  await expect(document).toBeFocused()

  await page.getByRole('combobox', { name: 'Этап' }).selectOption({ label: '4 · Синт-Этап 4' })
  await expect(board(page).locator('[data-stage-row]')).toHaveCount(1)
  await expect(board(page).locator('[data-gate]')).toHaveCount(1)
  await expect.poll(() => query(page, 'stage')).toBeTruthy()
  const rows = await board(page).locator('tbody tr').allInnerTexts()
  await page.reload()
  await expect(board(page).locator('tbody tr')).toHaveText(
    rows.map((r) => r.replace(/\s+/g, ' ')),
    {
      useInnerText: true,
    },
  )
  await page.getByRole('button', { name: 'Сбросить всё' }).click()
  await expect(board(page).locator('[data-stage-row]')).toHaveCount(9)
  expect(query(page, 'stage')).toBeNull()
})

test('поиск: документ — под своим гейтом и этапом, остальное скрыто', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 1440, 900, `?${GATES}`)
  await page.getByRole('searchbox').first().fill('Синт-Артефакт 3-1')
  await expect(board(page).locator('tr[data-document]')).toHaveCount(1)
  await expect(board(page).locator('[data-stage-row]')).toHaveText(['Этап 4 · Синт-Этап 4'])
  await expect(board(page).locator('[data-gate]')).toHaveCount(1)
  expect(page.url()).not.toContain(encodeURIComponent('Артефакт'))
})

test('запрос выгрузки: строки, этап, сценарий и участники — как на экране', async ({ page }) => {
  await mockStageGrid(page, { structure: true, role: 'viewer' })
  const seen: URLSearchParams[] = []
  await page.route('**/api/v1/process-model/raci.xlsx?*', (route) => {
    seen.push(new URL(route.request().url()).searchParams)
    return route.fulfill({
      body: 'xlsx',
      headers: { 'Content-Disposition': 'attachment; filename="raci.xlsx"' },
    })
  })
  await open(page, 1440, 900, `?${GATES}&sc=2${PAIR}`)
  await page.getByRole('combobox', { name: 'Этап' }).selectOption({ label: '4 · Синт-Этап 4' })
  await expect.poll(() => query(page, 'stage')).toBeTruthy()
  const stage = query(page, 'stage')
  const button = page.getByRole('button', { name: 'Выгрузить в Excel' })
  await Promise.all([page.waitForEvent('download'), button.click()])
  await page.getByRole('tab', { name: 'Процессы', exact: true }).click()
  await expect(board(page).locator('[data-stage-row]')).toHaveCount(0)
  await Promise.all([page.waitForEvent('download'), button.click()])
  expect(seen.map((q) => [q.get('rows'), q.get('stage'), q.get('scenario_id')])).toEqual([
    ['gates', stage, '2'],
    [null, null, '2'],
  ])
  expect(seen[0].getAll('who').sort()).toEqual([`b:${BLOCK}`, DIRECTOR])
})

for (const width of [375, 768, 1024, 1440, 1920])
  test(`${width}: этапы и гейты — без прокрутки страницы вбок, панель и пояснение на месте`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true, names: true })
    const heights: number[] = []
    for (const search of [GATES, `${GATES}&gate=4`, `${GATES}&sel=5.1`]) {
      await open(page, width, 900, `?${search}`)
      await noPageScroll(page)
      heights.push(Math.round((await box(page.locator('[data-explain]').locator('..'))).height))
    }
    expect(new Set(heights).size, heights.join(', ')).toBe(1)
    for (const search of [`${GATES}${PAIR}`, `level=position&rows=gates&stage=73&sc=2${PAIR}`]) {
      await open(page, width, 900, `?${search}`)
      await noPageScroll(page)
      const problems = await page
        .getByRole('button', { name: 'Выгрузить в Excel' })
        .evaluate((el) => {
          const root = el.closest('[aria-label="Настройки схемы"]')!.parentElement!
          const area = root.getBoundingClientRect()
          const boxes = [
            ...root.querySelectorAll('input, select, button:not([role="tab"]), [role="tablist"]'),
          ]
            .map((x) => ({ name: x.textContent, b: x.getBoundingClientRect() }))
            .filter(({ b }) => b.width > 0)
          const out: string[] = []
          boxes.forEach(({ name, b: a }, i) => {
            if (a.right > area.right + 1 || a.left < area.left - 1) out.push(`за краем: ${name}`)
            for (const { name: other, b } of boxes.slice(i + 1))
              if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
                out.push(`наложение: ${name} и ${other}`)
          })
          return out
        })
      expect(problems).toEqual([])
    }
    if (width < 768) return
    // название этапа и гейт остаются слева, когда столбцы прокручены
    await open(page, width, 900, '?level=position&rows=gates')
    const lefts = () =>
      board(page).evaluate((root) =>
        ['[data-stage-row] span', '[data-gate]'].map((s) =>
          Math.round(root.querySelector(s)!.getBoundingClientRect().left),
        ),
      )
    const calm = await lefts()
    expect(
      await board(page).evaluate((el) => (el.scrollTo(500, 0), el.scrollLeft)),
    ).toBeGreaterThan(0)
    expect(await lefts()).toEqual(calm)
  })

test.describe('телефон, этапы и гейты', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('375: список по этапам, гейт и документ открывают паспорта', async ({ page }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, 375, 667, '?level=direction')
    await page.getByRole('combobox', { name: 'Строки' }).selectOption({ label: 'Этапы и гейты' })
    const list = page.getByRole('group', { name: 'Матрица RACI по этапам' })
    await expect(list.getByRole('heading', { level: 3 })).toHaveCount(9)
    await expect(page.getByRole('table')).toHaveCount(0)
    await noPageScroll(page)
    const bad = await list.evaluate((root) => ({
      outside: [...root.querySelectorAll('*')].filter(
        (el) => el.getBoundingClientRect().right > 375,
      ).length,
      small: [...root.querySelectorAll('button')].filter(
        (el) => el.getBoundingClientRect().height < 44,
      ).length,
    }))
    expect(bad).toEqual({ outside: 0, small: 0 })
    const gate = list.locator('[data-gate="4"]')
    await gate.click()
    const panel = page.getByRole('complementary', { name: 'Гейт G4' })
    await expect(panel.getByRole('heading').first()).toBeInViewport()
    await panel.getByRole('button', { name: 'Закрыть панель' }).click()
    await expect(gate).toBeFocused()
    await list.locator('button[data-source="3.1"]').click()
    await expect(page.getByRole('complementary', { name: 'Процесс 3.1' })).toBeVisible()
    await noPageScroll(page)
  })
})
