import { expect, test, type Page } from '@playwright/test'
import { mockApi } from './support/mockApi'
import { pickProcess } from './support/pickProcess'

/**
 * Спринт 43 (ADR-33): выходы процесса в карточке — «Не используется» и «Передать…»,
 * распределение выходов между последователями одним запросом. Названия выходов — свободные
 * тексты («Синт-…»): не в адресе страницы, хранилищах браузера и консоли.
 */

test.use({ viewport: { width: 1440, height: 900 } })

/** Адрес, история и хранилища браузера — одной строкой для проверки на свободные тексты. */
const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i) as string)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join('\n')
    return [
      decodeURIComponent(location.href),
      JSON.stringify(history.state),
      dump(localStorage),
      dump(sessionStorage),
    ].join('\n')
  })

async function openTab(page: Page) {
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  // кнопки вкладки — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const panel = card.getByRole('tabpanel', { name: 'Входы и выходы' })
  await expect(panel.getByRole('heading', { name: 'Выходы · 2' })).toBeVisible()
  return { card, panel }
}

test('новый выход без получателей — «Не используется»; «Передать…» последователю — метка исчезает', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  const api = await mockApi(page)
  const { panel } = await openTab(page)

  // единственный последователь отмечен по умолчанию — снимаем: выход сразу «Не используется»
  await panel.getByRole('button', { name: '+ Выход' }).click()
  const form = page.getByRole('dialog', { name: 'Новый выход · 2.2.1' })
  await form.getByLabel('Название').fill('Синт-акт приёмки')
  // список записей справочника лежит поверх формы: Esc закрывает его, а не окно
  await page.keyboard.press('Escape')
  await expect(form.getByRole('listbox')).toHaveCount(0)
  const successor = form.getByRole('checkbox', { name: 'Ш.1 — Подбор персонала' })
  await expect(successor).toBeChecked()
  await successor.uncheck()
  await expect(form.getByRole('status')).toHaveText('Без получателей выход будет «Не используется»')
  await form.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Выход добавлен')).toBeVisible()
  await expect(form).toHaveCount(0)
  const row = panel
    .getByRole('list', { name: 'Выходы', exact: true })
    .getByRole('listitem')
    .filter({ hasText: 'Синт-акт приёмки' })
    .first()
  await expect(row.getByText('Не используется')).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Выходы · 3' })).toBeVisible()

  // «Передать…»: последователь — галочкой, сохранение — один PUT распределения
  await panel.getByRole('button', { name: 'Передать выход «Синт-акт приёмки»' }).click()
  const transfer = page.getByRole('dialog', { name: 'Передать выход · 2.2.1' })
  await transfer.getByRole('checkbox', { name: 'Ш.1 — Подбор персонала' }).check()
  await transfer.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Передачи выхода сохранены')).toBeVisible()
  await expect(panel.getByText('Не используется')).toHaveCount(0)
  await expect(panel.getByRole('list', { name: 'Получатели «Синт-акт приёмки»' })).toContainText(
    '→ Ш.1 — Подбор персонала',
  )

  const added = api.model.outputs.find((o) => o.name === 'Синт-акт приёмки')
  expect(added).toBeDefined()
  expect(api.model.calls).toEqual([
    {
      call: 'POST /process-model/outputs',
      body: { process_number: '2.2.1', name: 'Синт-акт приёмки' },
    },
    {
      call: 'PUT /process-model/processes/2.2.1/distribution',
      body: { links: [{ target: '3.1.1', output_ids: [12, added?.id] }] },
    },
  ])
  // название выхода — не в адресе, хранилищах и консоли
  expect(await stores(page)).not.toContain('Синт-акт')
  expect(logged.join('\n')).not.toContain('Синт-акт')
})

test('распределение: 1 предшественник → 2 последователя с пересечением наборов — один PUT', async ({
  page,
}) => {
  const api = await mockApi(page)
  const { card, panel } = await openTab(page)

  // второй последователь: связь без выходов
  await panel.getByRole('button', { name: '+ Последователь' }).click()
  const link = page.getByRole('dialog', { name: 'Новый последователь · 2.2.1' })
  await pickProcess(link, 'Процесс-получатель', '1.1.1')
  for (const name of ['Предписание об устранении', 'Отчёт технического надзора'])
    await link.getByRole('checkbox', { name }).uncheck()
  await link.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Последователь добавлен')).toBeVisible()

  // у 2.2.1 предшественник 2.1.1 и последователи Ш.1 (набор: предписание) и А.1.1 (пусто)
  await expect(
    panel.getByRole('list', { name: 'Входы', exact: true }).getByRole('button', {
      name: 'Д.1.1 — Поиск земельных участков',
      exact: true,
    }),
  ).toBeVisible()
  const matrix = card.getByRole('region', { name: 'Распределение выходов' })
  const table = matrix.getByRole('table', { name: 'Выходы и последователи' })
  await expect(table.getByRole('columnheader')).toHaveText(['Выход', 'Ш.1', 'А.1.1', 'Внешние'])
  const box = (name: string) => table.getByRole('checkbox', { name })
  await expect(box('Предписание об устранении → Ш.1')).toBeChecked()
  await expect(box('Отчёт технического надзора → А.1.1')).not.toBeChecked()

  // Ш.1 — предписание и отчёт, А.1.1 — предписание: наборы пересекаются
  await box('Отчёт технического надзора → Ш.1').check()
  await box('Предписание об устранении → А.1.1').check()
  const before = api.model.calls.length
  await matrix.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Распределение сохранено')).toBeVisible()
  await expect(matrix.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  expect(api.model.calls.slice(before)).toEqual([
    {
      call: 'PUT /process-model/processes/2.2.1/distribution',
      body: {
        links: [
          { target: '3.1.1', output_ids: [12, 13] },
          { target: '1.1.1', output_ids: [12] },
        ],
      },
    },
  ])
  await expect(
    panel.getByRole('list', { name: 'Получатели «Предписание об устранении»' }),
  ).toContainText('→ А.1.1 — Разработка стратегии')
  await expect(
    panel.getByRole('list', { name: 'Получатели «Отчёт технического надзора»' }),
  ).toContainText('→ Ш.1 — Подбор персонала')
})

test('выход из справочника и новая запись из карточки', async ({ page }) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  const api = await mockApi(page)

  // 1. первый выход «Синт-Акт» у процесса 2.2.1 — запись справочника создаётся сервером
  const { panel } = await openTab(page)
  await panel.getByRole('button', { name: '+ Выход' }).click()
  const first = page.getByRole('dialog', { name: 'Новый выход · 2.2.1' })
  await first.getByLabel('Название').fill('Синт-Акт')
  await first.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Выход добавлен')).toBeVisible()
  await expect(first).toHaveCount(0)

  // 2. у второго процесса «синт-ак» предлагает запись; выбор подставляет её написание
  await page.goto('/developer/processes?process=1.1.1')
  const card = page.getByRole('dialog', { name: 'Разработка стратегии' })
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const second = card.getByRole('tabpanel', { name: 'Входы и выходы' })
  await second.getByRole('button', { name: '+ Выход' }).click()
  const form = page.getByRole('dialog', { name: 'Новый выход · 1.1.1' })
  const name = form.getByLabel('Название')
  await name.pressSequentially('синт-ак')
  await form.getByRole('option', { name: 'Синт-Акт' }).click()
  await expect(name).toHaveValue('Синт-Акт')
  await form.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Выход добавлен')).toBeVisible()

  // 3. новое название — строка «Добавить…», запись появляется в справочнике
  await second.getByRole('button', { name: '+ Выход' }).click()
  const third = page.getByRole('dialog', { name: 'Новый выход · 1.1.1' })
  await third.getByLabel('Название').pressSequentially('Синт-Счёт')
  await third.getByRole('option', { name: 'Добавить «Синт-Счёт» в справочник' }).click()
  await expect(third.getByLabel('Название')).toHaveValue('Синт-Счёт')
  await third.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Выход добавлен')).toBeVisible()

  // 4. справочник: обе записи по одному разу
  // запрос из страницы — через мок API (`page.request` в обход перехвата)
  const model = await page.evaluate(async () => {
    const response = await fetch('/api/v1/process-model', { headers: { 'X-Contour': 'developer' } })
    return (await response.json()) as { artifacts: Array<{ name: string }> }
  })
  const names = model.artifacts.map((a) => a.name)
  expect(names.filter((n) => n === 'Синт-Акт')).toHaveLength(1)
  expect(names.filter((n) => n === 'Синт-Счёт')).toHaveLength(1)
  expect(api.model.calls.map((c) => c.call)).toEqual(Array(3).fill('POST /process-model/outputs'))

  // названия — не в адресе, хранилищах и консоли
  expect(await stores(page)).not.toContain('Синт-')
  expect(logged.join('\n')).not.toContain('Синт-')
})
