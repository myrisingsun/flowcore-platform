import { expect, test } from '@playwright/test'
import { mockApi } from './support/mockApi'

/**
 * Юридические должности и ДИ (спринт 29), мок API: шаблон и файл связки, связь с
 * управленческой должностью, пакет ДИ по подразделению в PDF через очередь, колокольчик
 * (место в очереди → прогресс → готово) и скачивание результата. ФИО нет: управленческая
 * должность выбирается вакансией.
 */

const ENTITY = 'ООО «Синт-1»'
const SUBDIVISION = 'Синт-отдел проектирования'
const SCOPE_LABEL = `${ENTITY} · ${SUBDIVISION}`

test('шаблон и файл связки, связь, пакет ДИ по подразделению в PDF, колокольчик и скачивание', async ({
  page,
}) => {
  const api = await mockApi(page)
  await page.goto('/developer/legal')
  const table = page.getByRole('table', { name: 'Юридические должности' })
  await expect(
    table.getByRole('button', { name: 'Карточка должности Синт-Экономист' }),
  ).toBeVisible()

  // шаблон файла связки и загрузка заполненного файла
  const [template] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Скачать шаблон' }).click(),
  ])
  expect(template.suggestedFilename()).toBe('Шаблон_связки_должностей.xlsx')
  await page.getByLabel('Файл: Файл связки должностей').setInputFiles({
    name: 'связка.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const report = page.getByRole('region', { name: 'Отчёт загрузки файла связки' })
  await expect(report).toBeVisible()
  await expect(report).toContainText('Не найдены в оргструктуре')

  // связать должность с управленческой (вакансия) — «Без юридических» уменьшается
  await expect(page.getByRole('tab', { name: 'Без юридических (4)' })).toBeVisible()
  await table.getByRole('button', { name: 'Карточка должности Синт-Экономист' }).click()
  const card = page.getByRole('dialog', { name: 'Синт-Экономист' })
  await card.getByRole('button', { name: 'Выбрать управленческую' }).click()
  const picker = page.getByRole('dialog', { name: 'Управленческая должность: выбор должности' })
  await picker.getByRole('treeitem', { name: 'Технический надзор' }).click()
  await picker.getByRole('treeitem', { name: 'Блок А' }).click()
  await picker.getByRole('treeitem', { name: 'Инспектор — вакансия' }).click()
  await picker.getByRole('button', { name: 'Выбрать' }).click()
  await expect(picker).toBeHidden()
  await expect(card.getByText('Технический надзор · Блок А')).toBeVisible()
  await card.getByRole('button', { name: 'Закрыть карточку должности' }).click()
  await expect(card).toBeHidden()
  const unlinkedTab = page.getByRole('tab', { name: 'Без юридических (3)' })
  await expect(unlinkedTab).toBeVisible()
  await unlinkedTab.click()
  await expect(page.getByText('Управленческих должностей без юридических: 3')).toBeVisible()
  await page.getByRole('tab', { name: 'Юридические должности', exact: true }).click()

  // пакет ДИ по подразделению юрлица в PDF
  await page.getByRole('combobox', { name: 'Юридическое лицо' }).selectOption({ label: ENTITY })
  await page.getByRole('combobox', { name: 'Подразделение' }).selectOption({ label: SUBDIVISION })
  await page.getByRole('button', { name: 'ДИ подразделения' }).click()
  const dialog = page.getByRole('dialog', { name: 'Сформировать ДИ' })
  await expect(dialog).toContainText(SCOPE_LABEL)
  await expect(dialog).toContainText('Должностей: 3')
  await dialog.getByRole('radio', { name: 'PDF' }).check()
  await dialog.getByRole('button', { name: 'Сформировать' }).click()
  await expect(dialog).toBeHidden()
  expect(api.legal.jobPosts).toEqual([
    {
      kind: 'jd',
      scope: { kind: 'subdivision', legal_entity: ENTITY, subdivision: SUBDIVISION },
      format: 'pdf',
    },
  ])
  const toast = page.getByText('Задание поставлено в очередь')
  await expect(toast).toBeVisible()
  await expect(toast.getByRole('link', { name: 'Задания' })).toHaveAttribute(
    'href',
    '/developer/jobs',
  )

  // колокольчик: место в очереди → прогресс «1 из 3» → готово → скачивание
  await page.getByRole('button', { name: 'Уведомления', exact: true }).click()
  const feed = page.getByRole('dialog', { name: 'Лента уведомлений' })
  const running = feed.getByRole('list', { name: 'Задания в работе' })
  await expect(running).toContainText(SCOPE_LABEL)
  await expect(running).toContainText('PDF · В очереди: 1-е')

  api.legal.runJob(1)
  const bar = running.getByRole('progressbar', { name: `Сформировано ДИ: ${SCOPE_LABEL}` })
  await expect(bar).toHaveAttribute('aria-valuenow', '1', { timeout: 10_000 })
  await expect(bar).toHaveAttribute('aria-valuemax', '3')
  await expect(running).toContainText('1 из 3')

  api.legal.finishJob()
  await expect(page.getByRole('button', { name: 'Уведомления: непрочитанных 1' })).toBeVisible({
    timeout: 10_000,
  })
  await expect(running).toBeHidden()
  const notes = feed.getByRole('list', { name: 'Уведомления о заданиях' })
  await expect(notes).toContainText('ДИ сформированы: 3')
  await expect(notes).toContainText(`${SCOPE_LABEL}, PDF`)
  const [pack] = await Promise.all([
    page.waitForEvent('download'),
    notes.getByRole('button', { name: 'Скачать: ДИ сформированы: 3' }).click(),
  ])
  expect(pack.suggestedFilename()).toBe('ДИ_пакет_2026-11-02.zip')

  // «Все задания» — страница «Задания»: готовое задание скачивается и там
  await feed.getByRole('link', { name: 'Все задания' }).click()
  await expect(page.getByRole('heading', { name: 'Задания', level: 2 })).toBeVisible()
  const jobs = page.getByRole('table', { name: 'Задания' })
  await expect(jobs).toContainText('Готово')
  await expect(jobs.getByRole('button', { name: `Скачать: ${SCOPE_LABEL}` })).toBeVisible()
  expect(api.missed).toEqual([])
})
