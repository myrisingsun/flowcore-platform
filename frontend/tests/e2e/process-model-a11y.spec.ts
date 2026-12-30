import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { mockLargeModel } from './support/largeModelMock'
import { mockStageGrid } from './support/stageGridMock'

/**
 * Клавиатура и доступность «Этапов и гейтов» и «Матрицы RACI» (спринт 62, ADR-47, ADR-48): без мыши, на
 * 200 процессах, и автоматическая проверка WCAG уровня AA. API мокается; данные — «Синт-…».
 */

const PATH = '/developer/'
const OWNERS = 'process-model?view=stages&cut=owners'
const STRUCTURE = 'process-model?view=stages&cut=structure&level=position'
const MATRIX = 'raci?level=position'
const board = (page: Page) =>
  page.locator('[role="group"][aria-label^="Процессы по этапам и"], [data-raci-board]')
const focused = (page: Page) => page.locator(':focus')
const skip = (page: Page, side: 'over' | 'back') => page.locator(`[data-skip="${side}"]`)

async function open(page: Page, search: string, width = 1440, height = 900) {
  await page.setViewportSize({ width, height })
  await page.goto(PATH + search)
  await expect(page.locator('[data-card], [data-letter]').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** Элемент в фокусе виден: не под закреплённым, не за краем области и окна; рамка фокуса есть. */
const seen = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const root = el.closest('[role="group"][aria-label^="Процессы по"], [data-raci-board]')!
    const b = el.getBoundingClientRect()
    const area = root.getBoundingClientRect()
    const at = (s: string) => root.querySelector(s)?.getBoundingClientRect()
    const corner = at('[data-corner]')!
    const inHead = el.closest('[data-grid-head]') !== null
    const label =
      el.matches('[data-node], [data-position], [data-raci-board] tbody th *') && !inHead
    const problems: string[] = []
    if (!inHead && b.top < corner.bottom - 1) problems.push('под шапкой')
    if (!label && b.left < corner.right - 1 && b.width < area.width - 400)
      problems.push('под первым столбцом')
    if (b.bottom > (at('[data-grid-foot]')?.top ?? area.top + root.clientHeight) + 1)
      problems.push('под итогами или нижним краем')
    if (!label && b.right > area.left + root.clientWidth + 1 && b.width < area.width - 400)
      problems.push('за правым краем')
    if (b.top < 63 || b.bottom > window.innerHeight + 1) problems.push('за краем окна')
    if (getComputedStyle(el).outlineStyle !== 'solid') problems.push('нет рамки фокуса')
    return problems
  })

async function press(page: Page, keys: string[]) {
  for (const key of keys) {
    await page.keyboard.press(key)
    await expect.poll(() => seen(page), { message: key }).toEqual([])
  }
}

for (const [name, search] of [
  ['по владельцам', OWNERS],
  ['по структуре', STRUCTURE],
])
  test(`сетка ${name}, 200 процессов: обойти — Tab и Enter; внутри — стрелки`, async ({ page }) => {
    await mockLargeModel(page)
    await open(page, search, 1440, 900)
    const url = page.url()
    await page.getByRole('button', { name: 'Ещё' }).focus()
    // между панелью настроек и сеткой остановок немного, до самой сетки — «Пропустить сетку»
    for (
      let i = 0;
      i < 12 && !(await skip(page, 'over').evaluate((el) => el === document.activeElement));
      i++
    )
      await page.keyboard.press('Tab')
    await expect(skip(page, 'over')).toBeFocused()
    expect((await skip(page, 'over').boundingBox())!.height).toBeGreaterThanOrEqual(40)
    await page.keyboard.press('Enter')
    await expect(skip(page, 'back')).toBeFocused()
    await expect(skip(page, 'back')).toBeInViewport({ ratio: 1 })
    // и обратно, не проходя 200 карточек
    await page.keyboard.press('Enter')
    await expect(skip(page, 'over')).toBeFocused()
    expect(page.url()).toBe(url)

    await page.keyboard.press('Tab')
    await expect(focused(page)).toHaveText(/^1 · /)
    await press(page, ['ArrowRight', 'ArrowRight', 'ArrowDown'])
    await expect(focused(page)).toHaveAttribute('data-gate', '3')
    await press(page, Array(12).fill('ArrowDown'))
    await expect(focused(page)).toHaveAttribute('data-card', /./)
    await press(page, ['Control+End', 'ArrowUp', 'Home', 'End', 'ArrowUp', 'ArrowUp'])
    await press(page, ['Control+Home'])
    await expect(focused(page)).toHaveText(/^1 · /)
  })

test('дерево: стрелкой к подписи, Enter раскрывает узел и открывает паспорт, Esc возвращает фокус', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, 'process-model?view=stages&cut=structure&level=block', 1024, 768)
  await page.locator('[data-card]').first().focus()
  await press(page, ['ArrowLeft'])
  await expect(focused(page)).toHaveAttribute('data-node', /./)
  await page.keyboard.press('Enter')
  await expect(focused(page)).toHaveAttribute('aria-expanded', 'true')
  await press(page, ['ArrowDown', 'Enter', 'ArrowDown'])
  await expect(focused(page)).toHaveAttribute('data-position', /./)
  const key = await focused(page).getAttribute('data-position')
  await page.keyboard.press('Space')
  const panel = page.getByRole('complementary', { name: 'Паспорт должности' })
  await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(focused(page)).toHaveAttribute('data-position', key!)
  expect(await seen(page)).toEqual([])
})

test('Tab проходит подписи строк, гейты и карточки: ничего не остаётся под закреплённым', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, STRUCTURE, 1024, 768)
  await skip(page, 'over').focus()
  await press(page, Array(45).fill('Tab'))
  await press(page, Array(12).fill('Shift+Tab'))
})

for (const [width, height] of [
  [1024, 768],
  [1440, 900],
])
  test(`матрица ${width}, 200 процессов: одна остановка Tab, фокус не уходит под закреплённое`, async ({
    page,
  }) => {
    await mockLargeModel(page)
    await open(page, MATRIX, width, height)
    await expect(board(page).locator('button[tabindex="0"]')).toHaveCount(1)
    await page.getByRole('button', { name: /^Проверка модели · / }).focus()
    await page.keyboard.press('Tab')
    await expect(focused(page)).toHaveAttribute('data-process', /./)
    expect(await board(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await press(page, ['ArrowRight', 'ArrowRight', 'End', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
    await press(page, ['Home', 'Control+End', 'Home', 'ArrowUp', 'End'])
    await press(page, ['Control+Home', 'ArrowUp'])
    // должности в шапке — тоже стрелками, до последней
    await expect(focused(page)).toHaveAttribute('data-position', /./)
    await press(page, ['ArrowRight', 'End', 'ArrowDown', 'ArrowUp'])
    await expect(focused(page)).toHaveAttribute('data-position', /./)
    await press(page, ['ArrowDown'])
    const at = await focused(page).evaluate((el) => {
      const cell = el.parentElement as HTMLTableCellElement
      return [(cell.parentElement as HTMLTableRowElement).rowIndex, cell.cellIndex]
    })
    await page.keyboard.press('Enter')
    const panel = page.getByRole('complementary', { name: /^Процесс / })
    await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    expect(
      await focused(page).evaluate((el) => {
        const cell = el.parentElement as HTMLTableCellElement
        return [(cell.parentElement as HTMLTableRowElement).rowIndex, cell.cellIndex]
      }),
    ).toEqual(at)
    await expect.poll(() => seen(page)).toEqual([])
    // из таблицы — одним нажатием
    await page.keyboard.press('Shift+Tab')
    await expect(page.getByRole('button', { name: /^Проверка модели · / })).toBeFocused()
  })

test('диктор: имя буквы не повторяет шапок, описаний-двойников нет; роль и состояние карточки названы', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  const cdp = await page.context().newCDPSession(page)
  const names = async (selector: string) => {
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector })
    const out: { name: string; description: string }[] = []
    for (const nodeId of nodeIds.slice(0, 25)) {
      const { nodes } = await cdp.send('Accessibility.getPartialAXTree', {
        nodeId,
        fetchRelatives: false,
      })
      out.push({
        name: String(nodes[0].name?.value ?? ''),
        description: String(nodes[0].description?.value ?? ''),
      })
    }
    return out
  }
  await open(page, `${MATRIX}&sc=2`)
  const letters = await names('td > button')
  expect(letters.length).toBe(25)
  for (const { name, description } of letters) {
    expect(['Владеет', 'Исполняет', 'Участвует', 'Информируется']).toContain(name)
    expect(description).toBe('')
  }
  await open(page, `${STRUCTURE}&sc=2`)
  const cards = await names('[data-card]')
  for (const { name, description } of cards) {
    expect(name).toMatch(/владеет|исполняет|участвует|информируется/i)
    expect(description).toBe('')
  }
  const off = await names('[data-card][class*="struck"]')
  expect(off.length).toBeGreaterThan(0)
  for (const { name } of off) expect(name).toContain('Не действует в выбранном сценарии')
})

// ---------- WCAG, уровень AA ----------

/** Контраст — и у одной буквы: роль в матрице, числа итогов. Параметр есть в axe, но не в его типах. */
const LETTERS: object = { checks: { 'color-contrast': { options: { ignoreLength: true } } } }
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

/**
 * Вид на время проверки контраста: ничто не лежит поверх текста и не обрезает его. Иначе axe контраст не
 * считает, а откладывает в `incomplete`. Цвета и фон не меняются; страница потом открывается заново.
 * - `data-tip` — слой подсказки поверх кнопки; `data-more` — затухание у края; линии — под карточками;
 * - закреплённое (`sticky`) встаёт на своё место, прокручиваемое раскрывается целиком.
 */
async function lay(page: Page, dialog: boolean) {
  const style = await page.addStyleTag({
    content:
      '[data-tip], [data-more], [data-links] path { display: none }' +
      // под окном — страница: axe сравнивает и то, что за непрозрачным фоном окна
      (dialog ? 'body { visibility: hidden } [role="dialog"] { visibility: visible }' : ''),
  })
  const back = await page.evaluateHandle(() => {
    // прокрученная страница уходит под верхнюю панель сервиса
    window.scrollTo(0, 0)
    const saved: [HTMLElement, string | null][] = []
    const set = (el: HTMLElement, css: Partial<CSSStyleDeclaration>) => {
      saved.push([el, el.getAttribute('style')])
      Object.assign(el.style, css)
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      'main *, [role="dialog"], [role="dialog"] *',
    )) {
      const css = getComputedStyle(el)
      const { position, maxHeight } = css
      const clips = css.overflowX + css.overflowY
      // обрезанные по строкам подписи и скрытый текст для диктора — как есть
      const own =
        css.webkitLineClamp !== 'none' || css.textOverflow === 'ellipsis' || el.clientWidth <= 1
      if (position === 'sticky') set(el, { position: 'relative', inset: 'auto' })
      if (/auto|scroll/.test(clips) || (/hidden|clip/.test(clips) && !own))
        set(el, { overflow: 'visible', height: 'auto', contain: 'none', flexWrap: 'wrap' })
      if (maxHeight !== 'none') set(el, { maxHeight: 'none' })
    }
    // край страницы не проходит под текстом раскрытой сетки; панель — ниже неё, а не под ней
    const board = document
      .querySelector('[data-grid-head]')
      ?.closest<HTMLElement>('[role="group"], [data-raci-board]')
    if (board) {
      const { scrollWidth: width, scrollHeight: height } = board
      for (let el: HTMLElement | null = board; el; el = el.parentElement)
        set(el, {
          minWidth: `${width + (el === board ? 0 : 400)}px`,
          minHeight: `${height + (el === board ? 0 : 400)}px`,
        })
      const panel = document.querySelector<HTMLElement>('main [role="complementary"]')
      if (panel) set(panel, { transform: `translateY(${height + 800}px)` })
    }
    return saved.reverse()
  })
  return async () => {
    await back.evaluate((saved) => {
      for (const [el, css] of saved)
        if (css === null) el.removeAttribute('style')
        else el.setAttribute('style', css)
    })
    await style.evaluate((el) => (el as Element).remove())
  }
}

/**
 * Раздел (`main`) и открытое окно; меню и верхняя панель — общие части сервиса. Надзаголовок страницы
 * («Процессы») — тоже: он один на все разделы. Два прохода: все правила — на странице как есть (прокрутка
 * и размеры настоящие), затем только контраст — в раскрытом виде `lay`; контраст, который axe и там
 * посчитать не смог, — тоже ошибка.
 */
async function violations(page: Page, dialog = false) {
  // анимация появления меняет цвета: проверяется готовый вид
  await page.waitForTimeout(400)
  const axe = () =>
    new AxeBuilder({ page })
      .include(dialog ? '[role="dialog"]' : 'main')
      .exclude('main span.label:has(+ h2)')
  const asIs = await axe().withTags(AA).analyze()
  const restore = await lay(page, dialog)
  const contrast = await axe()
    .options({ runOnly: { type: 'rule', values: ['color-contrast'] }, ...LETTERS })
    .analyze()
  await restore()
  const unsure = contrast.incomplete
    .flatMap((v) => v.nodes)
    // метка «если …» — текст в SVG: axe его не считает, контраст — отдельной проверкой ниже
    .filter((n) => !/^<text/.test(n.html))
    .map((n) => {
      const { messageKey } = (n.any[0]?.data ?? {}) as { messageKey?: string }
      return `не проверено, ${messageKey}: ${n.target.join(' ')} — ${n.html.slice(0, 140)}`
    })
  const found = [...asIs.violations, ...contrast.violations].flatMap((v) =>
    v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} — ${n.failureSummary?.split('\n')[1]}`),
  )
  // бледный текст могут найти оба прохода
  return [...new Set([...found, ...unsure])]
}

for (const width of [375, 1440])
  for (const [name, search, legend] of [
    ['сетка по владельцам', OWNERS, 'Как читать сетку'],
    ['сетка по структуре', STRUCTURE, 'Как читать сетку'],
    ['матрица', MATRIX, 'Как читать матрицу'],
  ])
    test(`AA, ${width}: ${name}`, async ({ page }) => {
      test.setTimeout(120_000)
      await mockStageGrid(page, { structure: true, names: true })
      await open(page, search, width)
      expect.soft(await violations(page), 'без выбора').toEqual([])
      await page.getByRole('button', { name: 'Как читать' }).click()
      await expect(page.getByRole('dialog', { name: legend })).toBeVisible()
      expect.soft(await violations(page, true), 'Как читать').toEqual([])
      await page.keyboard.press('Escape')
      await open(page, `${search}&sc=2&sel=2.1`, width)
      await expect(page.getByRole('complementary', { name: 'Процесс 2.1' })).toBeVisible()
      expect.soft(await violations(page), 'сценарий и паспорт процесса').toEqual([])
      if (search !== MATRIX) {
        await open(page, `${search}&sc=2&gate=4`, width)
        await expect(page.getByRole('complementary', { name: 'Гейт G4' })).toBeVisible()
        expect.soft(await violations(page), 'паспорт гейта').toEqual([])
      }
      await page.getByRole('button', { name: /^Проверка модели · / }).click()
      await expect(page.getByRole('complementary', { name: 'Проверка модели' })).toBeVisible()
      expect.soft(await violations(page), 'проверка модели').toEqual([])
      await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
      await expect(page.getByRole('complementary', { name: 'Сценарий' })).toBeVisible()
      expect.soft(await violations(page), 'сценарий').toEqual([])
    })

for (const width of [375, 1440])
  test(`AA, ${width}: участники матрицы — окно и шапка разной глубины`, async ({ page }) => {
    await mockStageGrid(page, { structure: true, names: true })
    const who = [
      'p:Синт-Департамент||синт-должность 4',
      'b:Синт-Блок проектирования и строительства',
    ]
      .map((id) => `&who=${encodeURIComponent(id)}`)
      .join('')
    for (const level of ['block', 'direction']) {
      // на 900 px нижний край окна проходит по строке первой карточки: axe её не дочитывает
      await open(page, `raci?level=${level}${who}`, width, 1000)
      expect.soft(await violations(page), level).toEqual([])
    }
    await page.getByRole('button', { name: 'Участники · 2' }).click()
    await expect(page.getByRole('dialog', { name: 'Участники' })).toBeVisible()
    expect.soft(await violations(page, true), 'окно').toEqual([])
    await page
      .getByRole('searchbox', { name: 'Подразделение, должность или ФИО' })
      .fill('нет такого')
    await expect(page.getByText('Ничего не найдено')).toBeVisible()
    expect.soft(await violations(page, true), 'ничего не найдено').toEqual([])
  })

test('участники: стрелки по шапке разной глубины — фокус на виду', async ({ page }) => {
  await mockStageGrid(page, { structure: true, names: true })
  const who = ['p:Синт-Департамент||синт-должность 4', 'b:Синт-Блок проектирования и строительства']
    .map((id) => `&who=${encodeURIComponent(id)}`)
    .join('')
  await open(page, `raci?level=position${who}`)
  await board(page).locator('tbody button').first().focus()
  await press(page, ['ArrowDown', 'ArrowRight', 'ArrowDown', 'End', 'Home', 'Control+End'])
  await press(page, ['Control+Home', 'ArrowRight', 'End'])
})

for (const width of [375, 1440])
  test(`AA, ${width}: матрица по этапам и гейтам`, async ({ page }) => {
    test.setTimeout(120_000)
    await mockStageGrid(page, { structure: true, names: true })
    for (const [name, search] of [
      ['по этапам', 'raci?level=block&rows=stages'],
      ['этапы и гейты', 'raci?level=direction&rows=gates'],
      ['сценарий и один этап', 'raci?level=block&rows=gates&stage=73&sc=2'],
    ]) {
      await open(page, search, width)
      expect.soft(await violations(page), name).toEqual([])
    }
    await open(page, 'raci?level=block&rows=gates&gate=4', width)
    await expect(page.getByRole('complementary', { name: 'Гейт G4' })).toBeVisible()
    expect.soft(await violations(page), 'паспорт гейта').toEqual([])
  })

test('матрица по этапам и гейтам: стрелки проходят группы, гейты и документы; Enter и Esc', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true, names: true })
  await open(page, 'raci?level=position&rows=gates')
  await board(page).locator('tbody button').first().focus()
  // до первого документа третьего этапа — через заголовки двух этапов и три гейта
  const met = new Set<string>()
  for (let i = 0; i < 60; i++) {
    await press(page, ['ArrowDown'])
    const gate = await focused(page).getAttribute('data-gate')
    if (gate) met.add(`гейт ${gate}`)
    if (await focused(page).evaluate((el) => el.closest('[data-document]') !== null))
      met.add('документ')
    if (met.has('гейт 3')) break
  }
  expect([...met]).toEqual(['гейт 1', 'документ', 'гейт 2', 'гейт 3'])
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: 'Гейт G3' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: 'Гейт G3' })).toHaveCount(0)
  await expect(focused(page)).toHaveAttribute('data-gate', '3')
  await press(page, ['ArrowDown', 'End', 'Home'])
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /^Процесс / })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await focused(page).evaluate((el) => el.closest('[data-document]') !== null)).toBe(true)
  await press(page, ['ArrowUp', 'ArrowUp', 'Control+End', 'ArrowUp', 'Control+Home'])
})

test('проверка AA видит бледный текст под подсказкой мыши', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, OWNERS)
  await page.addStyleTag({ content: '[data-card] * { color: var(--grey-300) !important }' })
  expect(
    (await violations(page)).filter((v) => v.startsWith('color-contrast')).length,
  ).toBeGreaterThan(20)
})

test('проверка AA видит прокручиваемое окно, недоступное с клавиатуры', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await open(page, OWNERS)
  await page.getByRole('button', { name: 'Как читать' }).click()
  const dialog = page.getByRole('dialog', { name: 'Как читать сетку' })
  await expect(dialog).toBeVisible()
  expect(await violations(page, true)).toEqual([])
  await dialog.locator('dl').evaluate((el) => el.removeAttribute('tabindex'))
  expect((await violations(page, true)).join()).toContain('scrollable-region-focusable')
})

test('буквы ролей и метки «если …»: видны, контраст не ниже 4,5', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  /** Наименьший контраст текста (или `::before`) с ближайшим непрозрачным фоном. */
  const lowest = (selector: string, pseudo?: string) =>
    page.locator(selector).evaluateAll((els, before) => {
      const rgb = (color: string) => color.match(/[\d.]+/g)!.map(Number)
      const light = (color: string) => {
        const [r, g, b] = rgb(color).map((v) => {
          const c = v / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const back = (el: Element): string => {
        const rect = el.parentElement?.querySelector(':scope > rect')
        if (rect) return getComputedStyle(rect).fill
        for (let at: Element | null = el; at; at = at.parentElement) {
          const color = getComputedStyle(at).backgroundColor
          if ((rgb(color)[3] ?? 1) === 1) return color
        }
        return 'rgb(255, 255, 255)'
      }
      return Math.min(
        ...els.map((el) => {
          const css = getComputedStyle(el, before)
          const text = light(el instanceof SVGElement ? css.fill : css.color)
          const [a, b] = [text, light(back(el))].sort((x, y) => y - x)
          return (a + 0.05) / (b + 0.05)
        }),
      )
    }, pseudo ?? null)
  await open(page, `${STRUCTURE}&sc=2&sel=2.1`)
  const marks = page.locator('[data-card][data-role] [data-glyph]')
  const letters = await marks.evaluateAll((els) =>
    els.map((el) => [
      getComputedStyle(el, '::before').content,
      el.closest<HTMLElement>('[data-role]')!.dataset.role,
    ]),
  )
  const expected: Record<string, string> = {
    owner: '"В"',
    executor: '"И"',
    participant: '"У"',
    informed: '"Инф."',
  }
  const roles = letters.filter(([content]) => content !== '"усл."')
  expect(new Set(roles.map(([, role]) => role)).size).toBe(4)
  for (const [content, role] of roles) expect(content).toBe(expected[role!])
  expect(await lowest('[data-card] [data-glyph]', '::before')).toBeGreaterThanOrEqual(4.5)
  await open(page, OWNERS)
  await expect(page.locator('[data-link-tag] text').first()).toBeVisible()
  expect(await lowest('[data-link-tag] text')).toBeGreaterThanOrEqual(4.5)
})

/** Нажать кнопку без мыши: фокус на ней, Enter. */
async function enter(page: Page, name: string | RegExp) {
  const button = page.getByRole('button', { name })
  await button.focus()
  await page.keyboard.press('Enter')
  return button
}
/** Фокус не потерян: он на видимом элементе, а не на странице. */
const keepsFocus = async (page: Page) => {
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName ?? 'BODY'))
    .not.toBe('BODY')
  await expect(focused(page)).toBeVisible()
}

test('клавиатура: «К исполнителю» ведёт к исполнителям по очереди, «Снять выбор» снимает его', async ({
  page,
}) => {
  await mockStageGrid(page, { structure: true })
  await open(page, `${STRUCTURE}&sel=4.1.2`)
  // номер карточки один и тот же в обеих строках — различаются они местом в сетке
  const executors = page.locator('[data-card="4.1.2:1"][data-executes]')
  await expect(executors).toHaveCount(2)
  const visited: number[] = []
  for (let i = 0; i < 2; i++) {
    await enter(page, 'К исполнителю')
    await expect(focused(page)).toHaveAttribute('data-process', '4.1.2')
    await expect(focused(page)).toHaveAttribute('data-executes', /.*/)
    await expect(focused(page)).toBeInViewport()
    visited.push(
      await executors.evaluateAll((els) => els.findIndex((el) => el === document.activeElement)),
    )
  }
  expect(visited.sort()).toEqual([0, 1])
  await enter(page, 'Снять выбор')
  await expect.poll(() => new URL(page.url()).searchParams.get('sel')).toBeNull()
  await expect(page.getByRole('button', { name: 'Снять выбор' })).toHaveCount(0)
  await keepsFocus(page)
})

for (const [name, search] of [
  ['по владельцам', OWNERS],
  ['по структуре', STRUCTURE],
])
  test(`клавиатура, ${name}: «Без этапа» раскрывается, процесс из списка открывается`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, search)
    const toggle = await enter(page, /^Без этапа · 2/)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(focused(page)).toHaveAttribute('data-process', '8.2')
    await page.keyboard.press('Enter')
    const panel = page.getByRole('complementary', { name: 'Процесс 8.2' })
    await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(focused(page)).toHaveAttribute('data-process', '8.2')
    await toggle.focus()
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toBeFocused()
  })

for (const [what, search, items, button, shown, option] of [
  [
    'строки',
    STRUCTURE,
    '[data-owner-row]',
    /^Скрыто без ролей: /,
    /^Показано без ролей: /,
    'Показывать строки без ролей',
  ],
  [
    'столбцы',
    MATRIX,
    'thead [data-position]',
    /^Скрыто пустых столбцов: /,
    /^Показано пустых столбцов: /,
    'Показывать пустые столбцы',
  ],
] as const)
  test(`клавиатура: пустые ${what} показать и скрыть, фокус возвращается на кнопку`, async ({
    page,
  }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, search)
    const list = page.locator(items)
    const before = await list.count()
    for (const [from, to, on] of [
      [button, shown, true],
      [shown, button, false],
    ] as const) {
      const hidden = Number((await (await enter(page, from)).textContent())!.match(/\d+/)![0])
      const box = page.getByRole('checkbox', { name: option })
      await box.focus()
      await page.keyboard.press('Space')
      await expect(box).toBeChecked({ checked: on })
      await expect(box).toBeFocused()
      await expect(list).toHaveCount(on ? before + hidden : before)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: to })).toBeFocused()
    }
  })

for (const [name, search] of [
  ['сетка', OWNERS],
  ['матрица', MATRIX],
])
  test(`клавиатура, ${name}: PDF выгружается, фокус возвращается на кнопку`, async ({ page }) => {
    await mockStageGrid(page, { structure: true })
    await open(page, search)
    const button = await enter(page, 'Выгрузить PDF')
    const dialog = page.getByRole('dialog', { name: 'Выгрузить PDF' })
    const run = dialog.getByRole('button', { name: 'Выгрузить', exact: true })
    for (let i = 0; i < 6 && !(await run.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab')
    await expect(run).toBeFocused()
    const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')])
    expect(file.suggestedFilename()).toMatch(/\.pdf$/)
    await expect(page.getByRole('status').filter({ hasText: 'Файл PDF готов' })).toBeAttached()
    await expect(button).toBeFocused()
  })

test('клавиатура: Excel матрицы выгружается, фокус остаётся на кнопке', async ({ page }) => {
  await mockStageGrid(page, { structure: true })
  await page.route('**/api/v1/process-model/raci.xlsx?*', (route) =>
    route.fulfill({
      body: 'xlsx',
      headers: { 'Content-Disposition': 'attachment; filename="synt.xlsx"' },
    }),
  )
  await open(page, MATRIX)
  const wait = page.waitForEvent('download')
  const button = await enter(page, 'Выгрузить в Excel')
  expect((await wait).suggestedFilename()).toBe('synt.xlsx')
  await expect(page.getByRole('status').filter({ hasText: 'Файл Excel готов' })).toBeAttached()
  await expect(button).toBeFocused()
})
