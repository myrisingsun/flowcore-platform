import { expect, test, type Locator, type Page } from '@playwright/test'
import type { PositionsTree } from '../../src/api/processes'
import { canceledJob, doneJob, failedJob, jobFixture, runningJob } from '../fixtures/jobs'
import { output } from '../fixtures/processes'
import { TREE } from '../fixtures/riskExport'
import { inspectLayout, listRowAlignment, type LayoutReport } from './support/collisions'
import { mockApi, type MockedApi } from './support/mockApi'

/**
 * Автотест «нет коллизий» (спринты 23–24): горизонтальная прокрутка документа, перекрытия и
 * выход интерактивных элементов за край окна, молча обрезанный текст. Запускается во всех
 * проектах устройств (375, iPhone, 768, iPad, 1024); все маршруты приложения — строго.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } })
test.describe.configure({ mode: 'parallel' })

async function settle(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(150)
}

function summary(report: LayoutReport) {
  return {
    'горизонтальная прокрутка документа, px': Math.max(0, report.docOverflow),
    перекрытия: report.overlaps,
    'за правым краем': report.offscreen,
    ...(report.docOverflow > 0 ? { 'причина прокрутки': report.wide } : {}),
    'обрезанный текст': report.clipped,
  }
}

async function expectNoCollisions(page: Page) {
  await settle(page)
  const report = await inspectLayout(page)
  expect(summary(report)).toEqual({
    'горизонтальная прокрутка документа, px': 0,
    перекрытия: [],
    'за правым краем': [],
    'обрезанный текст': [],
  })
}

interface Screen {
  name: string
  path: string
  ready: (page: Page) => Promise<void>
  signedIn?: boolean
  act?: (page: Page) => Promise<void>
}

const heading = (name: string | RegExp) => async (page: Page) =>
  expect(page.getByRole('heading', { name }).first()).toBeVisible()

const SPRINT: Screen[] = [
  {
    name: 'главная Застройщика',
    path: '/developer',
    ready: async (page) => {
      await expect(page.getByRole('article', { name: 'Расчёт численности' })).toBeVisible()
    },
  },
  {
    name: 'главная УК',
    path: '/mc',
    ready: heading('Главная · Управляющая компания'),
  },
  {
    name: '«Начало работы» Застройщика',
    path: '/developer/guide#risks',
    ready: async (page) => {
      await expect(page.getByText(/^Заполнено 3 из 4/)).toBeVisible()
    },
  },
  {
    name: '«Начало работы» УК',
    path: '/mc/guide#admin',
    ready: async (page) => {
      await expect(page.getByText(/^Обязательные шаги выполнены/)).toBeVisible()
    },
  },
  {
    name: 'вход',
    path: '/login',
    signedIn: false,
    ready: async (page) => {
      await expect(page.getByRole('button', { name: 'Войти' })).toBeVisible()
    },
  },
  { name: 'мои задачи', path: '/mc/my-tasks', ready: heading(/задачи/i) },
  { name: 'карточка мероприятия', path: '/mc/risk-actions/M-0001', ready: heading(/M-0001/) },
  { name: 'карточка риска', path: '/mc/risks/R-01', ready: heading(/R-01/) },
  { name: 'уведомления', path: '/mc/risk-notifications', ready: heading(/Уведомления/) },
  { name: 'загрузки Застройщика', path: '/developer/imports', ready: heading(/Загрузк/) },
  {
    name: 'загрузки УК: отчёт импорта',
    path: '/mc/imports',
    ready: heading(/Загрузк/),
    act: async (page) => {
      await page.getByLabel('Файл: Матрица рисков v3').setInputFiles({
        name: 'матрица_v3.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from('PK'),
      })
      await expect(page.getByRole('region', { name: 'Отчёт импорта матрицы рисков' })).toBeVisible()
    },
  },
  { name: 'список запросов', path: '/developer/requests', ready: heading(/Запрос/) },
  {
    name: 'результат расчёта',
    path: '/developer/requests/7/result',
    ready: async (page) => {
      await expect(page.getByText('ЧС-2026-007').first()).toBeVisible()
    },
  },
  {
    name: 'карта процессов (компакт)',
    path: '/developer/processes',
    ready: heading(/процесс/i),
    act: async (page) => {
      await page.getByRole('tab', { name: 'Карта' }).click()
      await expect(page.getByRole('region', { name: /^Полоса/ }).first()).toBeVisible()
    },
  },
  {
    name: 'карта процессов («Развернуть всё»)',
    path: '/developer/processes?details=all',
    ready: async (page) => {
      await expect(page.locator('[data-details]').first()).toBeVisible()
    },
  },
  {
    name: 'карта процессов: карточка процесса',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
  },
  {
    name: 'карта процессов: правка процесса — выбор должности из структуры',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('button', { name: 'Выбрать из структуры: Владелец' }).click()
      const picker = page.getByRole('dialog', { name: 'Владелец: выбор должности' })
      await picker.getByRole('treeitem', { name: 'Технический надзор' }).click()
      await picker.getByRole('treeitem', { name: 'Блок А' }).click()
      await picker
        .getByRole('treeitem', { name: 'Руководитель направления — Синт-Орлов Б.В.' })
        .click()
      await expect(picker.getByRole('button', { name: 'Выбрать' })).toBeEnabled()
    },
  },
  {
    name: 'карта процессов: выбор должности поиском по сотруднику',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('button', { name: 'Выбрать из структуры: Менеджер' }).click()
      const picker = page.getByRole('dialog', { name: 'Менеджер: выбор должности' })
      await picker.getByRole('tab', { name: 'Поиск по сотруднику' }).click()
      await picker.getByRole('combobox', { name: 'Сотрудник' }).fill('Синт')
      await expect(picker.getByRole('listbox', { name: 'Сотрудники' })).toBeVisible()
    },
  },
  {
    name: 'карта процессов: новый подпроцесс — форма со всеми полями',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Добавить подпроцесс' }).click()
      const modal = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.2.1' })
      await expect(modal.getByLabel('Номер')).toHaveValue('2.2.1.9')
      await modal.getByRole('button', { name: 'Создать процесс' }).click()
      await expect(modal.getByText('Укажите название процесса')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: удаление ветки — числа связанных записей',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Удалить' }).click()
      const confirm = page.getByRole('dialog', { name: 'Удалить процесс?' })
      await expect(confirm.getByRole('list', { name: 'Останутся по номеру' })).toBeVisible()
    },
  },
  ...['Зрелость', 'ИТ'].map((tab): Screen => ({
    name: `карта процессов: карточка — вкладка «${tab}», оценка и форма рядом`,
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('tab', { name: tab }).click()
      await expect(card.getByRole('region', { name: /^История/ })).toBeVisible()
    },
  })),
  {
    name: 'карта процессов: правка процесса — форма сеткой',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await expect(card.getByRole('form', { name: 'Правка процесса' })).toBeVisible()
      // запуск процесса — вход из списка (спринт 35): текст триггера — уточнение
      await expect(card.getByLabel('Запуск процесса')).toHaveValue('1')
      await expect(card.getByLabel('Уточнение триггера')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: карточка — вкладка «Входы и выходы», распределение выходов',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await expect(
        card.getByRole('list', { name: 'Входы', exact: true }).locator(':scope > li'),
      ).toHaveCount(4)
      await expect(
        card.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li'),
      ).toHaveCount(2)
      // спринт 43: выходы × последователи — таблица, уже 640 px — список
      const matrix = card.getByRole('region', { name: 'Распределение выходов' })
      await expect(matrix.getByLabel('Выходы и последователи')).toBeVisible()
      await expect(matrix.getByRole('checkbox')).toHaveCount(2)
    },
  },
  {
    name: 'карта процессов: новый выход — получатели по умолчанию',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card.getByRole('button', { name: '+ Выход' }).click()
      const modal = page.getByRole('dialog', { name: 'Новый выход · 2.2.1' })
      // единственный последователь отмечен сразу
      await expect(
        modal.getByRole('group', { name: 'Последователи' }).getByRole('checkbox'),
      ).toBeChecked()
      await modal.getByRole('button', { name: 'Добавить' }).click()
      await expect(modal.getByLabel('Название')).toHaveAccessibleDescription(/./)
    },
  },
  {
    name: 'карта процессов: «Передать…» — последователи и внешние получатели выхода',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card
        .getByRole('button', { name: 'Передать выход «Отчёт технического надзора»' })
        .click()
      const modal = page.getByRole('dialog', { name: 'Передать выход · 2.2.1' })
      await expect(
        modal.getByRole('group', { name: 'Внешние получатели' }).getByRole('checkbox'),
      ).toBeChecked()
      await expect(modal.getByRole('combobox', { name: /^Другой процесс/ })).toBeVisible()
    },
  },
  {
    name: 'карта процессов: форма связи — новый последователь, ошибка выбора процесса',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card.getByRole('button', { name: '+ Последователь' }).click()
      const modal = page.getByRole('dialog', { name: 'Новый последователь · 2.2.1' })
      await modal.getByRole('button', { name: 'Добавить', exact: true }).click()
      await expect(
        modal.getByRole('combobox', { name: 'Процесс-получатель' }),
      ).toHaveAccessibleDescription('Выберите процесс')
    },
  },
  {
    name: 'карта процессов: форма связи — список процессов открыт при вводе',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card.getByRole('button', { name: '+ Последователь' }).click()
      const modal = page.getByRole('dialog', { name: 'Новый последователь · 2.2.1' })
      await modal.getByRole('combobox', { name: 'Процесс-получатель' }).fill('2.')
      await expect(modal.getByRole('listbox', { name: 'Процессы' })).toBeVisible()
    },
  },
  {
    name: 'карта процессов: набор связи — выходы, новый выход, снятие триггера',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card.getByRole('button', { name: /^Изменить набор связи с / }).click()
      const modal = page.getByRole('dialog', { name: 'Набор связи · 2.1.1 → 2.2.1' })
      await modal.getByRole('checkbox', { name: 'Градостроительный план участка' }).uncheck()
      await expect(modal.getByRole('status')).toContainText('триггер будет снят')
      await expect(modal.getByLabel('Новый выход предшественника')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: форма связи — правка входа от внешней стороны',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      await card
        .getByRole('button', { name: 'Изменить вход «Акт скрытых работ» от Синт-Подрядчик' })
        .click()
      const modal = page.getByRole('dialog', { name: 'Предшественник процесса · 2.2.1' })
      await expect(modal.getByLabel('Внешняя сторона')).toHaveValue('Синт-Подрядчик')
    },
  },
  {
    name: 'перечень процессов: «+» в строке типа — новый процесс в типе',
    path: '/developer/processes',
    ready: async (page) => {
      await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()
    },
    act: async (page) => {
      await page
        .getByRole('button', { name: 'Добавить процесс в тип «Основные бизнес-процессы»' })
        .click()
      const modal = page.getByRole('dialog', {
        name: 'Новый процесс в типе «Основные бизнес-процессы»',
      })
      await expect(modal.getByLabel('Код по карте')).toHaveValue('Б')
      await expect(modal.getByText('Свободная буква')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: «+» на карточке — новый подпроцесс',
    path: '/developer/processes',
    ready: heading(/процесс/i),
    act: async (page) => {
      await page.getByRole('tab', { name: 'Карта' }).click()
      await page
        .getByRole('button', { name: 'Добавить подпроцесс к Д.9* «Технический надзор»' })
        .click()
      const modal = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.2.1' })
      await expect(modal.getByLabel('Номер')).toHaveValue('2.2.1.9')
      await expect(modal.getByText('Код родителя не по схеме — укажите вручную')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: документы и схемы процесса',
    path: '/developer/processes?process=2.2.1',
    ready: async (page) => {
      await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
    },
    act: async (page) => {
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      // кнопки и формы вкладки — в режиме правки карточки (ADR-40)
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Документы' }).click()
      await expect(card.getByRole('form', { name: 'Добавить ссылку' })).toBeVisible()
    },
  },
]

/** Вкладка «Схема» карточки процесса (спринт 53): BPMN с кнопками масштаба и PDF. */
test.describe('схема процесса в карточке', () => {
  for (const kind of ['bpmn', 'pdf'] as const)
    test(`нет коллизий: вкладка «Схема» (${kind === 'bpmn' ? 'BPMN' : 'PDF'})`, async ({
      page,
    }) => {
      const api = await mockApi(page)
      api.diagram.kind = kind
      await page.goto('/developer/processes?process=2.2.1')
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await expect(card).toBeVisible()
      await card.getByRole('tab', { name: 'Схема' }).click()
      const panel = card.getByRole('tabpanel', { name: 'Схема' })
      if (kind === 'pdf') {
        await expect(panel.getByRole('button', { name: 'Открыть PDF' })).toBeVisible()
      } else {
        await expect(panel.locator('.djs-element').first()).toBeVisible()
        const box = await panel.boundingBox()
        for (const name of ['Уменьшить', 'Увеличить', 'Вписать', 'На весь экран']) {
          const button = await panel.getByRole('button', { name }).boundingBox()
          expect(button).not.toBeNull()
          expect(box).not.toBeNull()
          if (button && box) {
            expect(button.x).toBeGreaterThanOrEqual(box.x)
            expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width)
            expect(button.y).toBeGreaterThanOrEqual(box.y)
            expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height)
          }
        }
        // кнопки масштаба — внизу слева и не закрывают знак bpmn.io внизу справа
        const bar = await panel.getByRole('group', { name: 'Масштаб схемы' }).boundingBox()
        const logo = await panel.locator('.bjs-powered-by').boundingBox()
        expect(bar).not.toBeNull()
        expect(logo).not.toBeNull()
        if (bar && logo) expect(bar.x + bar.width).toBeLessThanOrEqual(logo.x)
      }
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })
})

test.describe('экраны спринта 23', () => {
  for (const screen of SPRINT)
    test(`нет коллизий: ${screen.name}`, async ({ page }) => {
      const api = await mockApi(page, { signedIn: screen.signedIn ?? true })
      await page.goto(screen.path)
      await screen.ready(page)
      await screen.act?.(page)
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })

  test('выбор должности процесса: вложенное окно на весь экран телефона, кнопки на виду', async ({
    page,
  }) => {
    await mockApi(page)
    await page.goto('/developer/processes?process=2.2.1')
    const card = page.getByRole('dialog', { name: 'Технический надзор' })
    await card.getByRole('button', { name: 'Редактировать' }).click()
    await card.getByRole('button', { name: 'Выбрать из структуры: Владелец' }).click()
    const picker = page.getByRole('dialog', { name: 'Владелец: выбор должности' })
    await picker.getByRole('treeitem', { name: 'Технический надзор' }).click()
    await picker.getByRole('treeitem', { name: 'Руководство департамента' }).click()
    await picker.getByRole('treeitem', { name: 'Главный инженер — Синт-Петрова А.С.' }).click()
    const viewport = page.viewportSize()
    if (viewport && viewport.width < 480)
      await expect
        .poll(async () => {
          const box = await picker.boundingBox()
          return box && [Math.round(box.x), Math.round(box.y), Math.round(box.width)]
        })
        .toEqual([0, 0, viewport.width])
    const choose = picker.getByRole('button', { name: 'Выбрать' })
    await expect(choose).toBeInViewport()
    await expect(picker.getByRole('button', { name: 'Очистить роль' })).toBeInViewport()
    await expectNoCollisions(page)
    await choose.click()
    await expect(picker).toBeHidden()
    await expect(card.getByRole('group', { name: 'Владелец' })).toContainText(
      'Главный инженер — Синт-Петрова А.С.',
    )
  })

  test('выбор должности процесса: длинные строки дерева не наезжают друг на друга', async ({
    page,
  }) => {
    await mockApi(page)
    // длинные названия переносятся на телефоне, строк больше, чем помещается в окне дерева
    const pos = (i: number) => ({
      key: `syn-${i}`,
      keys: [`syn-${i}`],
      name: `Руководитель направления по организации публичной деятельности ${i}`,
      employees: [{ fio: `Синт-Сотрудников${i} Иван Петрович` }],
    })
    const tree: PositionsTree = {
      import: { id: 3, file_name: 'оргструктура.xlsx', structure_date: '2026-10-01' },
      departments: [
        {
          name: 'Синт-департамент развития и инвестиционно-юридического сопровождения',
          blocks: [
            {
              id: 'a',
              name: 'Инвестиционно-юридическое направление (предположительно)',
              positions: Array.from({ length: 12 }, (_, i) => pos(i + 1)),
            },
          ],
        },
      ],
    }
    await page.route('**/api/v1/orgchart/positions-tree', (route) => route.fulfill({ json: tree }))
    const picker = await openOwnerPicker(page)
    await picker.getByRole('searchbox', { name: 'Поиск по должности или ФИО' }).fill('Синт')
    await expect(picker.getByRole('treeitem')).toHaveCount(14)
    await expectRowsFit(picker.getByRole('treeitem'))
  })

  test('выбор должности процесса: длинные строки поиска по сотруднику не наезжают друг на друга', async ({
    page,
  }) => {
    await mockApi(page)
    const people = Array.from({ length: 10 }, (_, i) => ({
      id: 200 + i,
      key: `syn-${i}`,
      fio: `Синт-Сотрудников${i} Иван Петрович`,
      position: 'Руководитель направления по организации публичной деятельности',
      department: 'Синт-департамент развития и инвестиционно-юридического сопровождения',
      block: 'Инвестиционно-юридическое направление (предположительно)',
    }))
    await page.route(
      (url) => url.pathname === '/api/v1/orgchart/people',
      (route) => route.fulfill({ json: people }),
    )
    const picker = await openOwnerPicker(page)
    await picker.getByRole('tab', { name: 'Поиск по сотруднику' }).click()
    await picker.getByRole('combobox', { name: 'Сотрудник' }).fill('Синт')
    await expect(picker.getByRole('option')).toHaveCount(10)
    await expectRowsFit(picker.getByRole('option'))
  })

  test('нет коллизий: меню открыто (телефон — выдвижное)', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/my-tasks')
    await heading(/задачи/i)(page)
    const burger = page.getByRole('button', { name: 'Открыть меню' })
    if (!(await burger.isVisible())) {
      test.info().annotations.push({ type: 'skip-reason', description: 'бургер только < 768' })
      await expectNoCollisions(page)
      return
    }
    await burger.click()
    const drawer = page.getByRole('dialog', { name: 'Меню' })
    await expect(drawer).toBeVisible()
    await expectNoCollisions(page)
    // раскрыть все свёрнутые разделы — подпункты тоже без коллизий
    for (const toggle of await drawer.locator('button[aria-expanded="false"]').all())
      if (await toggle.isVisible()) await toggle.click()
    await expectNoCollisions(page)
  })
})

/** Спринт 24, численность: форма запроса по шагам, результат, реестры и структура — строго.
 * Шаг формы: пункт степпера → заголовок раздела. */
const FORM_STEPS: Array<[string, string]> = [
  ['Реквизиты и основание', 'Реквизиты и основание'],
  ['Сведения об объекте', 'Сведения об объекте'],
  ['Базовые параметры P01–P26', 'Базовые параметры P01–P26'],
  ['Фазы и коэффициент одновременности', 'Фазы объекта'],
  ['Вехи КСГ', 'Вехи КСГ'],
  ['Особые условия', 'Особые условия'],
]

const step = (index: number) => async (page: Page) => {
  const [title, sectionHeading] = FORM_STEPS[index]
  await page.getByLabel('Разделы запроса').getByRole('button', { name: title }).click()
  await expect(page.getByRole('heading', { name: sectionHeading })).toBeInViewport()
}

const formReady = async (page: Page) => {
  await expect(page.getByRole('form', { name: 'Запрос на расчёт численности' })).toBeVisible()
}

const CALC: Screen[] = [
  ...FORM_STEPS.map((_, index): Screen => ({
    name: `новый запрос, шаг ${index + 1}`,
    path: '/developer/requests/new',
    ready: formReady,
    act: step(index),
  })),
  {
    name: 'новый запрос: добавлены вехи',
    path: '/developer/requests/new',
    ready: formReady,
    act: async (page) => {
      await step(4)(page)
      const add = page.getByRole('button', { name: '+ Добавить веху' })
      await add.click()
      await add.click()
      await expect(page.getByLabel('Окончание вехи 2')).toBeVisible()
    },
  },
  {
    name: 'редактирование запроса',
    path: '/developer/requests/7/edit',
    ready: formReady,
  },
  {
    name: 'редактирование запроса, последний шаг',
    path: '/developer/requests/7/edit',
    ready: formReady,
    act: step(5),
  },
  {
    name: 'версия расчёта',
    path: '/developer/versions/70',
    ready: async (page) => {
      await expect(page.getByText('ЧС-2026-007').first()).toBeVisible()
    },
  },
  {
    name: 'результат: срез по бизнес-юнитам',
    path: '/developer/requests/7/result',
    ready: async (page) => {
      await expect(page.getByText('ЧС-2026-007').first()).toBeVisible()
    },
    act: async (page) => {
      await page.getByRole('tab', { name: 'Бизнес-юнит' }).click()
      await page.getByRole('button', { name: 'Проектировщики' }).click()
    },
  },
  {
    name: 'сравнение',
    path: '/developer/compare?left_request=7&right_request=7',
    ready: heading('ЧС-2026-007 v1 и ЧС-2026-007 v2'),
  },
  { name: 'структура', path: '/developer/structure', ready: heading('Функциональная структура') },
  {
    name: 'структура: выбрана должность',
    path: '/developer/structure?position=energy-engineer',
    ready: heading('Инженер-энергетик'),
  },
  { name: 'драйверы', path: '/developer/drivers', ready: heading('Драйверы') },
  { name: 'журнал', path: '/developer/audit', ready: heading('Журнал изменений') },
  { name: 'ИТ-системы', path: '/developer/it-systems', ready: heading('ИТ-системы') },
]

test.describe('экраны спринта 24: численность', () => {
  for (const screen of CALC)
    test(`нет коллизий: ${screen.name}`, async ({ page }) => {
      const api = await mockApi(page)
      await page.goto(screen.path)
      await screen.ready(page)
      await screen.act?.(page)
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })

  test('структура: дерево → карточка → назад', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer/structure')
    const tree = page.getByRole('tree', { name: 'Функциональная структура' })
    await tree.getByRole('button', { name: /Эксплуатация/ }).click()
    await tree.getByRole('button', { name: /Служба главного инженера/ }).click()
    await tree.getByRole('button', { name: /Инженер-энергетик/ }).click()
    await expect(page.getByRole('heading', { name: 'Инженер-энергетик' })).toBeVisible()
    await expectNoCollisions(page)
    const back = page.getByRole('button', { name: '← Назад к структуре' })
    if (!(await back.isVisible())) return // ≥ 1024 — две панели, дерево рядом
    await expect(tree).toBeHidden()
    await back.click()
    await expect(tree).toBeVisible()
    await expect(tree.getByRole('button', { name: /Инженер-энергетик/ })).toBeVisible()
  })

  test('структура: должность не в расчёте — пометка в дереве, панель выбранных, карточка', async ({
    page,
  }) => {
    await mockApi(page)
    await page.route('**/api/v1/structure/tree', (route) =>
      route.fulfill({
        json: TREE.map((bu) => ({
          ...bu,
          subdivisions: bu.subdivisions.map((sub) => ({
            ...sub,
            positions: sub.positions.map((p) => ({
              ...p,
              name: `${p.name} по эксплуатации инженерных систем`,
              is_active: false,
            })),
          })),
        })),
      }),
    )
    await page.goto('/developer/structure')
    const tree = page.getByRole('tree', { name: 'Функциональная структура' })
    await tree.getByRole('button', { name: /Эксплуатация/ }).click()
    await tree.getByRole('button', { name: /Служба главного инженера/ }).click()
    await expect(tree.getByText('не в расчёте').first()).toBeVisible()
    await tree.getByRole('checkbox', { name: 'Выбрать всё: Служба главного инженера' }).check()
    await expect(page.getByLabel('Участие в расчёте')).toBeVisible()
    await expectNoCollisions(page)
    await tree.getByRole('button', { name: /Инженер-энергетик/ }).click()
    await expect(page.getByRole('checkbox', { name: 'Участвует в расчёте' })).toBeVisible()
    await expectNoCollisions(page)
  })
})

/** Реестры модуля рисков (спринт 24): < 768 — карточки, фильтры в панели, нижняя панель. */
const RISK: Array<[string, string]> = [
  ['/mc/risks', 'реестр рисков'],
  ['/mc/committee', 'комитет'],
  ['/mc/committee/1', 'заседание'],
  ['/mc/checklist', 'чек-лист'],
  ['/mc/grade-rules', 'правила грейдов'],
  ['/mc/flags', 'флаги качества'],
  ['/mc/questions', 'вопросы'],
  ['/mc/risk-exports', 'выгрузка и обратная загрузка'],
  ['/mc/linking', 'досопоставление'],
  ['/mc/risk-references', 'справочники рисков'],
  ['/mc/risk-processes', 'риски процессов'],
  ['/mc/risk-slices', 'срезы'],
  ['/mc/risk-actions', 'реестр исполнения'],
  ['/mc/risk-unassigned', 'неназначенные'],
]

const RISK_CARD_TABS = [
  'Описание',
  'Оценка и история',
  'Владелец и контроль',
  'Мероприятия',
  'KRI',
  'Чек-лист и грейды',
  'Процессы и юрлица',
  'Флаги и вопросы',
  'Журнал',
]

test.describe('экраны спринта 24: реестры рисков', () => {
  for (const [path, name] of RISK)
    test(`нет коллизий: ${name}`, async ({ page }) => {
      const api = await mockApi(page)
      await page.goto(path)
      await expect(page.getByRole('heading').first()).toBeVisible()
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })

  test('реестр рисков: открыты фильтры', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risks?zone=red')
    await expect(page.getByRole('heading', { name: 'Реестр рисков' }).first()).toBeVisible()
    const open = page.getByRole('button', { name: /^Фильтры/ })
    if (!(await open.isVisible())) {
      // ≥ 768 — фильтры карточкой на странице
      await expect(page.getByRole('search', { name: 'Фильтры реестра' })).toBeVisible()
      await expectNoCollisions(page)
      return
    }
    await expect(open).toHaveText('Фильтры (1)')
    await open.click()
    const sheet = page.getByRole('dialog', { name: 'Фильтры' })
    await expect(sheet).toBeVisible()
    await expectNoCollisions(page)
    await sheet.getByRole('button', { name: 'Жёлтая' }).first().click()
    await sheet.getByRole('button', { name: 'Применить' }).click()
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(/zone=red/)
    await expect(page).toHaveURL(/zone=yellow/)
  })

  test('реестр рисков: выбраны 2 карточки — нижняя панель', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risks')
    await page.getByRole('checkbox', { name: 'Выбрать R-01' }).check()
    await page.getByRole('checkbox', { name: 'Выбрать R-02' }).check()
    const bar = page.getByRole('region', { name: 'Массовые операции' })
    await expect(bar).toContainText('Выбрано: 2')
    await expect(bar.getByRole('button', { name: 'Сменить владельца' })).toBeInViewport()
    await expectNoCollisions(page)
  })

  test('реестр рисков: открыта панель «Столбцы»', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risks')
    await expect(page.getByRole('heading', { name: 'Реестр рисков' }).first()).toBeVisible()
    await page.getByRole('button', { name: /^Столбцы/ }).click()
    const panel = page.getByRole('dialog', { name: 'Столбцы' })
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('searchbox', { name: 'Найти столбец' })).toBeVisible()
    await expectNoCollisions(page)
    await panel.getByRole('checkbox', { name: 'Источник' }).uncheck()
    await expect(page.getByRole('button', { name: /^Столбцы/ })).toContainText('Скрыто: 1')
    await expectNoCollisions(page)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expectNoCollisions(page)
  })

  test('реестр рисков: сохранённые узкие и широкие столбцы', async ({ page }) => {
    const api = await mockApi(page)
    api.prefs.set('table:risk.register', {
      hidden: ['scenario', 'legal_basis'],
      widths: { code: 48, name: 420, owner_position: 64, zone: 56, target_due: 56 },
    })
    await page.goto('/mc/risks')
    await expect(page.getByRole('heading', { name: 'Реестр рисков' }).first()).toBeVisible()
    await expectNoCollisions(page)
  })

  test('аналитика: панель «Столбцы» поверх окна рисков ячейки', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risk-analytics')
    await expect(page.getByRole('heading', { name: 'Аналитика рисков' }).first()).toBeVisible()
    await page.getByRole('tab', { name: 'Дашборд', exact: true }).click()
    // владелец без должности в реестре — список рисков в окне
    await page.getByRole('button', { name: /^Риски владельца «Технический директор»/ }).click()
    const modal = page.getByRole('dialog', { name: /Технический директор/ })
    await expect(modal.getByRole('button', { name: /^Столбцы/ })).toBeVisible()
    await modal.getByRole('button', { name: /^Столбцы/ }).click()
    const panel = page.getByRole('dialog', { name: 'Столбцы' })
    await expect(panel).toBeVisible()
    await expectNoCollisions(page)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(modal).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
  })

  test('перечень процессов: открыта панель «Столбцы»', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer/processes')
    await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()
    await page.getByRole('button', { name: /^Столбцы/ }).click()
    await expect(page.getByRole('dialog', { name: 'Столбцы' })).toBeVisible()
    await expectNoCollisions(page)
  })

  test('список запросов: открыта панель «Столбцы»', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer/requests')
    await expect(page.getByRole('heading', { name: /Запрос/ }).first()).toBeVisible()
    await page.getByRole('button', { name: /^Столбцы/ }).click()
    await expect(page.getByRole('dialog', { name: 'Столбцы' })).toBeVisible()
    await expectNoCollisions(page)
  })

  test('карточка риска: все вкладки', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risks/R-01')
    await expect(page.getByRole('heading', { name: /R-01/ }).first()).toBeVisible()
    for (const name of RISK_CARD_TABS) {
      await page.getByRole('tab', { name }).click()
      await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
      await expectNoCollisions(page)
    }
  })

  test('аналитика: фильтры среза — в выдвижной панели на телефоне', async ({ page }) => {
    await mockApi(page)
    await page.goto('/mc/risk-analytics')
    await expect(page.getByRole('heading', { name: 'Аналитика рисков' }).first()).toBeVisible()
    const open = page.getByRole('button', { name: /^Фильтры/ })
    if (!(await open.isVisible())) {
      await expect(page.getByRole('search', { name: 'Фильтры среза' })).toBeVisible()
      return
    }
    await expect(page.getByRole('search', { name: 'Фильтры среза' })).toHaveCount(0)
    await open.click()
    const sheet = page.getByRole('dialog', { name: 'Фильтры' })
    await expect(sheet.getByRole('search', { name: 'Фильтры среза' })).toBeVisible()
    await expectNoCollisions(page)
    await sheet.getByRole('button', { name: 'Красная' }).first().click()
    await sheet.getByRole('button', { name: 'Применить' }).click()
    await expect(page).toHaveURL(/zone=red/)
    await expect(page.getByRole('button', { name: 'Фильтры (1)' })).toBeVisible()
  })
})

/** Спринт 24, схемы и аналитика: органиграмма, карта процессов, аналитика и методология рисков,
 * зрелость и ИТ-зрелость (подписи осей радара — тоже цели касания) — строго. */
const tab = (name: string) => async (page: Page) => {
  await page.getByRole('tab', { name, exact: true }).click()
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
}

/**
 * Окно должности (спринт 27): должность руководителя блока «Проектирование» в шапке карточки
 * (у прямоугольника его должности, где ещё двое, кнопка названия — с другим именем).
 */
async function openPosition(page: Page) {
  await page
    .getByRole('button', {
      name: 'Руководитель блока, должность Главный инженер проекта: процессы и риски',
    })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Главный инженер проекта' })
  await expect(dialog.getByRole('region', { name: 'Отвечает за результат' })).toBeVisible()
  await expect(
    dialog.getByRole('region', { name: 'Подчинение' }).getByText('Матричное:'),
  ).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Открыть карточку должности' })).toBeVisible()
  return dialog
}

/** Окно «Владелец: выбор должности» из правки процесса 2.2.1. */
async function openOwnerPicker(page: Page) {
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('button', { name: 'Выбрать из структуры: Владелец' }).click()
  return page.getByRole('dialog', { name: 'Владелец: выбор должности' })
}

/**
 * Строки прокручиваемого списка не сжаты ниже своего текста и не наезжают друг на друга
 * (длинные названия на телефоне переносятся на две строки).
 */
async function expectRowsFit(rows: Locator) {
  const boxes = await rows.evaluateAll((items) =>
    items.map((el) => {
      const box = el.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, client: el.clientHeight, content: el.scrollHeight }
    }),
  )
  boxes.forEach((row, i) => {
    expect(row.content, `строка ${i + 1}: текст выходит за строку`).toBeLessThanOrEqual(row.client)
    if (i > 0)
      expect(row.top, `строка ${i + 1} наезжает на предыдущую`).toBeGreaterThanOrEqual(
        boxes[i - 1].bottom - 0.5,
      )
  })
}

/**
 * Процесс из списка «Не связаны» (спринт 42): на узком телефоне список свёрнут — сначала
 * раскрыть его; выбор строки открывает панель процесса.
 */
async function openUnlinked(page: Page, number: string) {
  const list = page.getByRole('region', { name: 'Не связаны' })
  const head = list.getByRole('button', { name: /^Не связаны · \d+$/ })
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
  await list.locator(`[data-unlinked="${number}"]`).click()
  await expect(page.getByRole('complementary', { name: `Процесс ${number}` })).toBeVisible()
}

const SCHEMES: Screen[] = [
  {
    name: 'органиграмма',
    path: '/developer/orgchart',
    ready: async (page) => {
      await expect(page.getByRole('group', { name: /^Корень/ })).toBeVisible()
    },
  },
  {
    name: 'органиграмма: параметры схемы',
    path: '/developer/orgchart',
    ready: heading('Органиграмма'),
    act: async (page) => {
      const toggle = page.getByRole('button', { name: 'Параметры' })
      if (await toggle.isVisible()) await toggle.click()
      await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeVisible()
    },
  },
  {
    name: 'органиграмма: вся компания с переносом (?cols=2)',
    path: '/developer/orgchart?cols=2',
    ready: async (page) => {
      await expect(page.getByRole('group', { name: /^Корень/ })).toBeVisible()
    },
    act: async (page) => {
      // три департамента по два в ряд: второй ряд ниже первого
      const y = (name: string) =>
        page
          .getByRole('group', { name: `Департамент «Департамент ${name}»` })
          .locator('rect')
          .first()
          .getAttribute('y')
      expect(await y('клиентского сервиса')).toBe(await y('проектирования'))
      expect(Number(await y('закупок'))).toBeGreaterThan(Number(await y('проектирования')))
    },
  },
  {
    name: 'органиграмма: «В ряд» в параметрах',
    path: '/developer/orgchart',
    ready: heading('Органиграмма'),
    act: async (page) => {
      const toggle = page.getByRole('button', { name: 'Параметры' })
      const phone = await toggle.isVisible()
      if (phone) await toggle.click()
      await page.getByLabel('В ряд').selectOption('3')
      await expect(page).toHaveURL(/cols=3/)
      if (phone) await expect(page.getByRole('button', { name: 'Параметры (1)' })).toBeVisible()
    },
  },
  {
    name: 'органиграмма: ФИО и контакты',
    path: '/developer/orgchart',
    ready: heading('Органиграмма'),
    act: async (page) => {
      const toggle = page.getByRole('button', { name: 'Параметры' })
      const phone = await toggle.isVisible()
      if (phone) await toggle.click()
      const contacts = page.getByRole('switch', { name: 'Контакты' })
      await expect(contacts).toBeDisabled()
      await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
      await contacts.check()
      if (phone) await expect(page.getByRole('button', { name: 'Параметры (2)' })).toBeVisible()
      const card = page.getByRole('group', { name: 'Блок «Клиентский сервис»' })
      await expect(
        card.getByRole('link', { name: 'Написать: synt-002@example.invalid' }),
      ).toHaveAttribute('href', 'mailto:synt-002@example.invalid')
      await expect(card.getByRole('link', { name: 'Позвонить: +7 000 000-00-02' })).toHaveAttribute(
        'href',
        'tel:+70000000002',
      )
      expect(page.url()).not.toContain('with_contacts')
      expect(await page.evaluate(() => localStorage.length)).toBe(0)
    },
  },
  {
    name: 'органиграмма: окно должности',
    path: '/developer/orgchart',
    ready: async (page) => {
      await expect(page.getByRole('group', { name: 'Блок «Проектирование»' })).toBeVisible()
    },
    act: async (page) => {
      await openPosition(page)
    },
  },
  {
    name: 'органиграмма УК: окно должности, вкладка «Риски»',
    path: '/mc/orgchart',
    ready: async (page) => {
      await expect(page.getByRole('group', { name: 'Блок «Проектирование»' })).toBeVisible()
    },
    act: async (page) => {
      const dialog = await openPosition(page)
      await dialog.getByRole('tab', { name: 'Риски' }).click()
      await expect(dialog.getByText('Срыв сроков ввода объекта в эксплуатацию')).toBeVisible()
    },
  },
  {
    name: 'карта процессов: фильтры',
    path: '/developer/processes',
    ready: heading(/процесс/i),
    act: async (page) => {
      await page.getByRole('tab', { name: 'Карта' }).click()
      const toggle = page.getByRole('button', { name: 'Фильтры' })
      if (await toggle.isVisible()) await toggle.click()
      await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeVisible()
    },
  },
  {
    name: 'процессная модель',
    path: '/developer/process-model',
    ready: async (page) => {
      // спринт 42: узлы — связанные процессы любого уровня, рядом — список «Не связаны»
      await expect(page.locator('g[data-process]')).toHaveCount(5)
      await expect(page.getByRole('region', { name: 'Не связаны' })).toBeVisible()
    },
  },
  {
    name: 'процессная модель: поиск',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('надзор')
      await expect(page.getByText('Найдено на схеме: 1')).toBeVisible()
    },
  },
  // спринт 37: боковая панель узла, стрелки и владельца, поля на схеме
  {
    name: 'процессная модель: панель узла и трассировка',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      // узел — с клавиатуры: на телефоне он может быть за краем холста
      await page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }).press('Enter')
      const side = page.getByRole('complementary', { name: 'Процесс 2.2.1' })
      await expect(side.getByRole('region', { name: 'Входы' })).toContainText('Акт скрытых работ')
      await side.getByRole('button', { name: 'Проследить' }).click()
      await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
    },
  },
  {
    name: 'процессная модель: во весь экран',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Во весь экран' }).click()
      const layer = page.getByRole('group', { name: 'Схема во весь экран' })
      await expect(layer).toBeVisible()
      // малая панель не перекрывает кнопки масштаба
      const bar = (await layer.getByRole('button', { name: 'Вид' }).boundingBox())!
      const exit = (await layer.getByRole('button', { name: 'Выйти' }).boundingBox())!
      for (const name of ['Отдалить', 'Приблизить', 'Вписать в экран']) {
        const zoom = (await layer.getByRole('button', { name }).boundingBox())!
        for (const small of [bar, exit])
          expect(
            small.x + small.width <= zoom.x ||
              zoom.x + zoom.width <= small.x ||
              small.y + small.height <= zoom.y ||
              zoom.y + zoom.height <= small.y,
            `«${name}» пересекается с малой панелью`,
          ).toBe(true)
      }
      // панель узла открывается и в этом режиме
      await page.locator('g[data-process="2.2.1"]').first().press('Enter')
      await expect(page.getByRole('complementary', { name: 'Процесс 2.2.1' })).toBeVisible()
      const doc = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }))
      expect(doc.scroll).toBeLessThanOrEqual(doc.client)
    },
  },
  {
    name: 'процессная модель: панель стрелки',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      // стрелка — с клавиатуры: на телефоне её середина может быть за краем холста
      await page.getByRole('button', { name: /^Связи Д\.1\.1 → / }).press('Enter')
      await expect(page.getByRole('complementary', { name: /^Связи Д\.1\.1 → / })).toContainText(
        'Градостроительный план участка',
      )
    },
  },
  {
    name: 'процессная модель: поля на схеме и подсветка по владельцу',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      // галочки — только в расширенном виде (спринт 44)
      await page.getByRole('radio', { name: 'Расширенный' }).check()
      for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
        await page.getByRole('checkbox', { name }).check()
      await page.getByRole('combobox', { name: 'Подсветка' }).selectOption('owner')
      await page.getByRole('combobox', { name: 'Владелец' }).selectOption({ index: 1 })
      await expect(page.getByRole('complementary', { name: 'Процессы владельца' })).toBeVisible()
      await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
    },
  },
  // спринт 38: контрольные точки — панель точек, справочник, раздел карточки процесса
  {
    name: 'процессная модель: панель контрольных точек и подсветка',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Панель точек' }).click()
      const side = page.getByRole('complementary', { name: 'Контрольные точки' })
      await expect(side.getByRole('region', { name: 'Синт-Решение о запуске' })).toBeVisible()
      await side.getByRole('button', { name: 'Подсветить' }).first().click()
      await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
    },
  },
  {
    name: 'процессная модель: справочник контрольных точек',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Справочник точек' }).click()
      await expect(
        page.getByRole('dialog', { name: 'Справочник контрольных точек' }),
      ).toContainText('Синт-Веха участка')
    },
  },
  // спринт 39: панель «Сценарий» (сохранённый сценарий применён) и справочник условий
  {
    name: 'процессная модель: панель сценария',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
      const side = page.getByRole('complementary', { name: 'Сценарий' })
      await side
        .getByRole('region', { name: 'Сохранённые сценарии' })
        .getByRole('button', { name: /^Синт-Сценарий собственный/ })
        .click()
      await expect(side.getByRole('status')).toContainText('Синт-Сценарий собственный')
      await expect(page.locator('g[data-process][data-inactive]').first()).toBeAttached()
    },
  },
  {
    name: 'процессная модель: справочник условий',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Условия', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Условия' })).toContainText('Синт-Генподряд')
    },
  },
  // спринт 40: панель «Проверка модели» и окно «Выгрузить PDF»
  {
    name: 'процессная модель: проверка модели',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Проверка модели' }).click()
      const side = page.getByRole('complementary', { name: 'Проверка модели' })
      await expect(side.getByRole('region', { name: 'Замечания' })).toBeVisible()
    },
  },
  {
    name: 'процессная модель: окно «Выгрузить PDF»',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
      await expect(
        page.getByRole('dialog', { name: 'Выгрузить PDF' }).getByRole('checkbox', {
          name: 'Приложения',
        }),
      ).toBeChecked()
    },
  },
  // спринт 42: список «Не связаны», панель процесса без связей и форма «+ Последователь»
  {
    name: 'процессная модель: процесс из списка «Не связаны»',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await openUnlinked(page, '2.1')
      await expect(
        page
          .getByRole('complementary', { name: 'Процесс 2.1' })
          .getByRole('button', { name: '+ Последователь' }),
      ).toBeVisible()
    },
  },
  {
    name: 'процессная модель: форма «+ Последователь»',
    path: '/developer/process-model',
    ready: heading('Процессная модель'),
    act: async (page) => {
      await openUnlinked(page, '2.1')
      await page
        .getByRole('complementary', { name: 'Процесс 2.1' })
        .getByRole('button', { name: '+ Последователь' })
        .click()
      await expect(
        page
          .getByRole('dialog', { name: 'Новый последователь · 2.1' })
          .getByRole('combobox', { name: 'Процесс-получатель' }),
      ).toBeVisible()
    },
  },
  ...['Тепловая карта', 'Сводная', 'Дашборд', 'Сравнение снимков', 'Профили'].map(
    (name): Screen => ({
      name: `аналитика: ${name.toLowerCase()}`,
      path: '/mc/risk-analytics',
      ready: heading('Аналитика рисков'),
      act: tab(name),
    }),
  ),
  ...[
    'Карта зон',
    'Шкалы',
    'Зоны',
    'Грейды и правила',
    'Параметры рейтинга',
    'Справочники',
    'Версии и сравнение',
  ].map((name): Screen => ({
    name: `методология рисков: ${name.toLowerCase()}`,
    path: '/mc/methodology',
    ready: heading('Методология'),
    act: tab(name),
  })),
  {
    name: 'зрелость',
    path: '/developer/maturity',
    ready: async (page) => {
      await expect(page.locator('[data-view="radar"]')).toBeVisible()
    },
  },
  {
    name: 'ИТ-зрелость',
    path: '/developer/it-maturity',
    ready: async (page) => {
      await expect(page.locator('[data-view="radar"]')).toBeVisible()
    },
  },
  {
    name: 'ИТ-зрелость: методология раскрыта',
    path: '/developer/it-maturity',
    ready: heading('ИТ-зрелость'),
    act: async (page) => {
      await page.getByText(/^Методология оценки:/).click()
      await expect(page.getByText('Наличие систем').first()).toBeVisible()
    },
  },
  // спринт 46: справочники процессов — таблица (≥ 768) или карточки (375), окно загрузки с ошибками
  {
    name: 'справочники процессов',
    path: '/developer/process-dictionaries',
    ready: heading('Справочники процессов'),
    act: async (page) => {
      const label = 'Документы и информация'
      const phone = page.viewportSize()!.width < 768
      await expect(page.getByRole(phone ? 'list' : 'table', { name: label })).toBeVisible()
      await expect(page.getByRole(phone ? 'table' : 'list', { name: label })).toHaveCount(0)
    },
  },
  {
    name: 'справочники процессов: окно загрузки с ошибками строк',
    path: '/developer/process-dictionaries?tab=parties',
    ready: heading('Справочники процессов'),
    act: async (page) => {
      await page.route('**/api/v1/process-model/dictionaries/parties/import*', (route) =>
        route.fulfill({
          status: 200,
          json: {
            kind: 'parties',
            created: 1,
            updated: 0,
            unchanged: 2,
            errors: [
              { row: 3, code: 'empty_name' },
              { row: 5, code: 'conflict' },
            ],
          },
        }),
      )
      await page.getByRole('button', { name: 'Загрузить из Excel' }).click()
      const dialog = page.getByRole('dialog', { name: 'Загрузка: Внешние стороны' })
      await dialog.getByLabel(/^Файл:/).setInputFiles({
        name: 'справочник.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from('PK'),
      })
      await expect(
        dialog.getByText('Строка 5: у записи в разных строках разные значения'),
      ).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Применить' })).toBeDisabled()
    },
  },
]

/** Масштаб содержимого холста (атрибут transform у <g> внутри SVG). */
const canvasScale = (page: Page, label: string) =>
  page
    .getByRole('group', { name: label })
    .locator('> g')
    .evaluate((g) => Number(/scale\(([\d.]+)\)/.exec(g.getAttribute('transform') ?? '')?.[1] ?? 1))

test.describe('экраны спринта 24: схемы и аналитика', () => {
  for (const screen of SCHEMES)
    test(`нет коллизий: ${screen.name}`, async ({ page }) => {
      const api = await mockApi(page)
      await page.goto(screen.path)
      await screen.ready(page)
      await screen.act?.(page)
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })

  test('органиграмма: щипок двумя пальцами (CDP) и кнопки масштаба', async ({ page, hasTouch }) => {
    await mockApi(page)
    await page.goto('/developer/orgchart')
    const label = 'Схема управленческой структуры'
    await expect(page.getByRole('group', { name: /^Корень/ })).toBeVisible()
    await settle(page)
    const before = await canvasScale(page, label)
    if (hasTouch) {
      const surface = page.getByRole('group', { name: label })
      await surface.scrollIntoViewIfNeeded()
      const box = (await surface.boundingBox())!
      const cx = box.x + box.width / 2
      // середина видимой части холста (холст может быть выше окна)
      const cy =
        (Math.max(box.y, 0) + Math.min(box.y + box.height, page.viewportSize()!.height)) / 2
      const cdp = await page.context().newCDPSession(page)
      const points = (d: number) => [
        { x: cx - d, y: cy, id: 1 },
        { x: cx + d, y: cy, id: 2 },
      ]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(30) })
      for (const d of [45, 60, 75, 90])
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(d) })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => canvasScale(page, label)).toBeGreaterThan(before * 2)
    }
    await page.getByRole('button', { name: 'Вписать в экран' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(before, 3)
    await page.getByRole('button', { name: 'Приблизить' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(before * 1.5, 3)
    await page.getByRole('button', { name: 'Отдалить' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(before, 3)
    // цели касания кнопок масштаба — не меньше 44 px на сенсорных экранах
    if (hasTouch) {
      const zoomIn = (await page.getByRole('button', { name: 'Приблизить' }).boundingBox())!
      expect(Math.min(zoomIn.width, zoomIn.height)).toBeGreaterThanOrEqual(44)
    }
  })

  test('карта процессов: кнопки масштаба', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer/processes')
    await page.getByRole('tab', { name: 'Карта' }).click()
    const label = 'Карта ключевых бизнес-процессов'
    await expect(page.getByRole('region', { name: /^Полоса/ }).first()).toBeVisible()
    await settle(page)
    const before = await canvasScale(page, label)
    await page.getByRole('button', { name: 'Приблизить' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(before * 1.5, 3)
    await page.getByRole('button', { name: 'Вписать в экран' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(before, 3)
  })
})

test.describe('экраны спринтов 36 и 42: процессная модель', () => {
  test('список «Не связаны», панель с поиском, легенда и кнопки масштаба не накладываются', async ({
    page,
  }) => {
    await mockApi(page)
    await page.goto('/developer/process-model')
    const label = 'Схема процессной модели'
    await expect(page.locator('g[data-process]')).toHaveCount(5)
    await settle(page)

    const box = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!
    const search = await box(page.getByRole('searchbox', { name: 'Поиск процесса' }))
    const legend = await box(page.getByRole('list', { name: 'Легенда схемы' }))
    const canvas = await box(page.getByRole('group', { name: label }))
    const zoom = await box(page.getByRole('group', { name: 'Масштаб схемы' }))
    // спринт 42: список «Не связаны» — слева от холста (≥ 1280 px) или блоком над ним
    const list = await box(page.getByRole('region', { name: 'Не связаны' }))
    const apart = (a: typeof search, b: typeof search) =>
      a.x + a.width <= b.x + 1 ||
      b.x + b.width <= a.x + 1 ||
      a.y + a.height <= b.y + 1 ||
      b.y + b.height <= a.y + 1
    // управление схемой (спринт 37): «Подсветка» и «Показывать на схеме» — в той же панели
    const mode = await box(page.getByRole('combobox', { name: 'Подсветка' }))
    const fields = await box(page.getByRole('group', { name: 'Показывать на схеме' }))
    // контрольные точки (спринт 38): кнопки панели точек и справочника — в той же панели
    const points = await box(page.getByRole('button', { name: 'Панель точек' }))
    const dictionary = await box(page.getByRole('button', { name: 'Справочник точек' }))
    // условия и сценарии (спринт 39): кнопки «Сценарий» и «Условия» — в той же панели
    const scenario = await box(page.getByRole('button', { name: 'Сценарий', exact: true }))
    const conditions = await box(page.getByRole('button', { name: 'Условия', exact: true }))
    for (const [name, other] of [
      ['поиск', search],
      ['подсветка', mode],
      ['поля схемы', fields],
      ['легенда', legend],
      ['холст', canvas],
      ['список «Не связаны»', list],
    ] as const) {
      expect(apart(points, other), `панель точек × ${name}`).toBe(true)
      expect(apart(dictionary, other), `справочник точек × ${name}`).toBe(true)
      expect(apart(scenario, other), `сценарий × ${name}`).toBe(true)
      expect(apart(conditions, other), `условия × ${name}`).toBe(true)
    }
    expect(apart(points, dictionary), 'панель точек × справочник точек').toBe(true)
    for (const [name, other] of [
      ['панель точек', points],
      ['справочник точек', dictionary],
    ] as const) {
      expect(apart(scenario, other), `сценарий × ${name}`).toBe(true)
      expect(apart(conditions, other), `условия × ${name}`).toBe(true)
    }
    expect(apart(scenario, conditions), 'сценарий × условия').toBe(true)
    expect(apart(search, mode), 'поиск × подсветка').toBe(true)
    expect(apart(mode, fields), 'подсветка × поля схемы').toBe(true)
    expect(apart(fields, legend), 'поля схемы × легенда').toBe(true)
    expect(apart(fields, canvas), 'поля схемы × холст').toBe(true)
    expect(apart(search, legend), 'поиск × легенда').toBe(true)
    expect(apart(legend, canvas), 'легенда × холст').toBe(true)
    expect(apart(search, canvas), 'поиск × холст').toBe(true)
    expect(apart(legend, zoom), 'легенда × кнопки масштаба').toBe(true)
    for (const [name, other] of [
      ['поиск', search],
      ['поля схемы', fields],
      ['легенда', legend],
      ['холст', canvas],
      ['кнопки масштаба', zoom],
    ] as const)
      expect(apart(list, other), `список «Не связаны» × ${name}`).toBe(true)
    // кнопки масштаба — внутри холста; легенда, список и поиск — в пределах окна
    const width = page.viewportSize()!.width
    expect(zoom.x).toBeGreaterThanOrEqual(canvas.x)
    expect(zoom.y + zoom.height).toBeLessThanOrEqual(canvas.y + canvas.height + 1)
    for (const item of [
      search,
      legend,
      zoom,
      list,
      mode,
      fields,
      points,
      dictionary,
      scenario,
      conditions,
    ]) {
      expect(item.x).toBeGreaterThanOrEqual(0)
      expect(item.x + item.width).toBeLessThanOrEqual(width + 1)
    }
    // образцы легенды не налезают друг на друга: три типа процессов и образцы схемы
    const legendList = page.getByRole('list', { name: 'Легенда схемы' })
    for (const type of [
      'Процессы управления и развития',
      'Основные бизнес-процессы',
      'Обеспечивающие бизнес-процессы',
    ])
      await expect(legendList).toContainText(type)
    const items = await legendList.getByRole('listitem').evaluateAll((list) =>
      list.map((li) => {
        const r = li.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height }
      }),
    )
    expect(items.length).toBeGreaterThanOrEqual(5)
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++)
        expect(apart(items[i], items[j]), `легенда: образцы ${i + 1} и ${j + 1}`).toBe(true)

    // первый вид — масштаб 1, верхний узел первой колонки целиком на холсте
    expect(await canvasScale(page, label)).toBe(1)
    const first = page.getByRole('button', { name: 'Процесс 2.1.1 «Поиск земельных участков»' })
    const node = await box(first)
    expect(node.x).toBeGreaterThanOrEqual(canvas.x)
    expect(node.x + node.width).toBeLessThanOrEqual(canvas.x + canvas.width)
    expect(node.y).toBeGreaterThanOrEqual(canvas.y)
    expect(node.y + node.height).toBeLessThanOrEqual(canvas.y + canvas.height)
    await first.scrollIntoViewIfNeeded()
    await expect(first).toBeInViewport({ ratio: 1 })
    // кнопки масштаба работают, «Вписать» показывает всю схему
    await page.getByRole('button', { name: 'Приблизить' }).click()
    await expect.poll(() => canvasScale(page, label)).toBeCloseTo(1.5, 3)
    await page.getByRole('button', { name: 'Вписать в экран' }).click()
    // вся схема на холсте: крайние узлы слева, справа, сверху и снизу — в его пределах, и ни один
    // узел не под кнопками масштаба
    const fitted = () =>
      page.evaluate((name) => {
        const svg = document.querySelector(`svg[aria-label="${name}"]`)
        const bar = document.querySelector('[role="group"][aria-label="Масштаб схемы"]')
        if (!svg || !bar) return null
        const area = svg.getBoundingClientRect()
        const zoomBox = bar.getBoundingClientRect()
        const nodes = [
          ...svg.querySelectorAll('g[data-process] > rect:not([data-code-plate])'),
        ].map((r) => r.getBoundingClientRect())
        const under = nodes.some(
          (n) =>
            n.right > zoomBox.left &&
            n.left < zoomBox.right &&
            n.bottom > zoomBox.top &&
            n.top < zoomBox.bottom,
        )
        return {
          count: nodes.length,
          inside:
            Math.min(...nodes.map((n) => n.left)) >= area.left - 0.5 &&
            Math.max(...nodes.map((n) => n.right)) <= area.right + 0.5 &&
            Math.min(...nodes.map((n) => n.top)) >= area.top - 0.5 &&
            Math.max(...nodes.map((n) => n.bottom)) <= area.bottom + 0.5,
          under,
        }
      }, label)
    await expect.poll(fitted).toEqual({ count: 5, inside: true, under: false })
    for (const number of ['1.1.2', '3.1.1'])
      await expect(page.locator(`g[data-process="${number}"]`)).toBeInViewport()
  })

  test('боковая панель: справа от холста на широком экране, под ним — на узком; вид меняется, только чтобы показать выбранный узел', async ({
    page,
  }) => {
    await mockApi(page)
    await page.goto('/developer/process-model')
    const canvas = page.getByRole('group', { name: 'Схема процессной модели' })
    await expect(page.locator('g[data-process]')).toHaveCount(5)
    await settle(page)
    const transform = () => canvas.locator('> g').getAttribute('transform')
    const before = await transform()
    const wide = (await canvas.boundingBox())!
    const first = page.getByRole('button', { name: 'Процесс 2.1.1 «Поиск земельных участков»' })
    const box = (await first.boundingBox())!

    await first.click()
    const side = page.getByRole('complementary', { name: 'Процесс 2.1.1' })
    await expect(side).toBeVisible()
    await settle(page)
    const now = (await canvas.boundingBox())!
    const panel = (await side.boundingBox())!
    const width = page.viewportSize()!.width
    if (width >= 1024) {
      expect(panel.x).toBeGreaterThanOrEqual(now.x + now.width)
      expect(Math.abs(panel.y - now.y)).toBeLessThanOrEqual(2)
      expect(now.width).toBeLessThan(wide.width)
    } else {
      expect(panel.y).toBeGreaterThanOrEqual(now.y + now.height)
      expect(now.width).toBe(wide.width)
      // панель под холстом: при открытии страница прокручена к ней
      await expect(side).toBeInViewport()
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    }
    expect(panel.x).toBeGreaterThanOrEqual(0)
    expect(panel.x + panel.width).toBeLessThanOrEqual(width + 1)
    // узел целиком на холсте и после открытия панели — вид прежний; холст стал уже и узел
    // обрезан — схема сдвигается к нему, масштаб не меняется
    const fits =
      box.x >= wide.x &&
      box.x + box.width <= wide.x + now.width &&
      box.y >= wide.y &&
      box.y + box.height <= wide.y + now.height
    if (fits) expect(await transform()).toBe(before)
    else {
      await expect
        .poll(async () => {
          const node = (await first.boundingBox())!
          const area = (await canvas.boundingBox())!
          return (
            node.x >= area.x &&
            node.x + node.width <= area.x + area.width &&
            node.y >= area.y &&
            node.y + node.height <= area.y + area.height
          )
        })
        .toBe(true)
      expect(await transform()).toMatch(/scale\(1\)$/)
    }
    // кнопки ввода связей — в панели, в пределах окна
    for (const name of ['+ Предшественник', '+ Последователь']) {
      const button = (await side.getByRole('button', { name }).boundingBox())!
      expect(button.x).toBeGreaterThanOrEqual(0)
      expect(button.x + button.width).toBeLessThanOrEqual(width + 1)
    }

    // процесс из списка «Не связаны» — та же панель на том же месте; декомпозиции нет
    await expect(side.getByRole('button', { name: 'Раскрыть' })).toHaveCount(0)
    await openUnlinked(page, '2.2')
    const free = page.getByRole('complementary', { name: 'Процесс 2.2' })
    await expect(free.getByRole('button', { name: '+ Последователь' })).toBeVisible()
    const freeBox = (await free.boundingBox())!
    expect(freeBox.x).toBeGreaterThanOrEqual(0)
    expect(freeBox.x + freeBox.width).toBeLessThanOrEqual(width + 1)
    await expect(page.getByRole('navigation', { name: 'Уровень схемы' })).toHaveCount(0)
  })
})

test.describe('экраны спринта 43: выходы процесса на схеме', () => {
  test('маркер «⚠ N» в рамке узла; панель узла с разделом «Выходы» в пределах окна, без коллизий', async ({
    page,
  }) => {
    const api = await mockApi(page)
    // неиспользуемый выход у 2.2.1: маркер на узле и метка «Не используется» в панели
    api.model.outputs.push(output(16, '2.2.1', 'Синт-акт без получателя'))
    await page.goto('/developer/process-model')
    await expect(page.locator('g[data-process]')).toHaveCount(5)
    await settle(page)
    const width = page.viewportSize()!.width

    // маркер и его число — внутри рамки узла, рядом с кодом, не поверх него
    const marker = page.locator('g[data-process="2.2.1"] [data-unused]')
    await expect(marker).toHaveAttribute('data-unused', '1')
    const parts = await page.evaluate(() => {
      const node = document.querySelector('g[data-process="2.2.1"]') as SVGGElement
      const box = (el: Element) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      }
      const unused = node.querySelector('[data-unused]') as SVGGElement
      return {
        frame: box(node.querySelector('rect') as SVGRectElement),
        shape: box(unused.querySelector('[data-marker="unused"]') as SVGGElement),
        count: box(unused.querySelector('text') as SVGTextElement),
        code: box(node.querySelector('text') as SVGTextElement),
      }
    })
    for (const part of [parts.shape, parts.count]) {
      expect(part.left).toBeGreaterThanOrEqual(parts.frame.left)
      expect(part.right).toBeLessThanOrEqual(parts.frame.right + 0.5)
      expect(part.top).toBeGreaterThanOrEqual(parts.frame.top)
      expect(part.bottom).toBeLessThanOrEqual(parts.frame.bottom + 0.5)
    }
    expect(parts.code.right).toBeLessThanOrEqual(parts.shape.left)

    // панель узла — с клавиатуры: на телефоне узел может быть за краем холста
    await page
      .getByRole('button', {
        name: 'Процесс 2.2.1 «Технический надзор» — неиспользуемых выходов: 1',
      })
      .press('Enter')
    const side = page.getByRole('complementary', { name: 'Процесс 2.2.1' })
    const outputs = side.getByRole('region', { name: 'Выходы' })
    await expect(outputs).toContainText('Синт-акт без получателя')
    await expect(outputs.getByText('Не используется')).toBeVisible()
    const transfer = outputs.getByRole('button', {
      name: 'Передать выход «Синт-акт без получателя»',
    })
    await transfer.scrollIntoViewIfNeeded()
    await expect(transfer).toBeInViewport()
    const button = (await transfer.boundingBox())!
    expect(button.x).toBeGreaterThanOrEqual(0)
    expect(button.x + button.width).toBeLessThanOrEqual(width + 1)
    await expectNoCollisions(page)
  })
})

/**
 * Спринт 51: «Входы и выходы» в режиме правки карточки. От 1024 — колонки рядом, кнопки шапок
 * обеих колонок на одной линии с заголовками; на телефоне — колонки столбцом, кнопки под
 * заголовком. Кнопки шапок и строк действий — в пределах окна, без коллизий.
 */
const FLOW_WIDTHS: Array<{ width: number; project: string }> = [
  { width: 375, project: 'mobile-375' },
  { width: 1024, project: 'tablet-1024' },
  { width: 1440, project: 'tablet-1024' },
]

test.describe('спринт 51: «Входы и выходы» в правке', () => {
  for (const { width, project } of FLOW_WIDTHS)
    test(`ширина ${width}: кнопки шапок колонок и строки действий`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== project, `ширина ${width} — в проекте ${project}`)
      if (page.viewportSize()?.width !== width) await page.setViewportSize({ width, height: 900 })
      const box = async (locator: Locator) => (await locator.boundingBox())!
      await mockApi(page)
      await page.goto('/developer/processes?process=2.2.1')
      const card = page.getByRole('dialog', { name: 'Технический надзор' })
      await card.getByRole('button', { name: 'Редактировать' }).click()
      await card.getByRole('tab', { name: 'Входы и выходы' }).click()
      const region = card.getByRole('region', { name: 'Входы и выходы' })
      await expect(region.getByRole('button', { name: '+ Последователь' })).toBeVisible()

      const heads = await Promise.all(
        ['+ Предшественник', '+ От внешней стороны', '+ Выход', '+ Последователь'].map((name) =>
          box(region.getByRole('button', { name, exact: true })),
        ),
      )
      const [inputs, outputs] = await Promise.all(
        [/^Входы · \d+$/, /^Выходы · \d+$/].map((name) =>
          box(region.getByRole('heading', { name })),
        ),
      )
      const middle = (b: { y: number; height: number }) => b.y + b.height / 2
      if (width >= 1024) {
        // колонки рядом, кнопки шапок — одной линией с заголовками
        for (const b of heads) expect(Math.abs(b.y - heads[0].y)).toBeLessThanOrEqual(1)
        expect(Math.abs(middle(heads[0]) - middle(inputs))).toBeLessThanOrEqual(1)
        expect(Math.abs(inputs.y - outputs.y)).toBeLessThanOrEqual(1)
        expect(outputs.x).toBeGreaterThan(inputs.x + inputs.width)
      } else {
        // колонки столбцом: «Выходы» — под списком входов; кнопки — под своим заголовком
        const list = await box(region.getByRole('list', { name: 'Входы', exact: true }))
        expect(outputs.y).toBeGreaterThanOrEqual(list.y + list.height)
        expect(heads[0].y).toBeGreaterThanOrEqual(inputs.y + inputs.height)
        expect(heads[2].y).toBeGreaterThanOrEqual(outputs.y + outputs.height)
      }
      // кнопки шапок и строк действий не выходят за окно карточки
      const dialog = await box(card)
      for (const button of await region.getByRole('button').all()) {
        const b = await box(button)
        expect(b.x).toBeGreaterThanOrEqual(dialog.x - 1)
        expect(b.x + b.width).toBeLessThanOrEqual(dialog.x + dialog.width + 1)
      }
      await expectNoCollisions(page)
    })
})

/**
 * Спринт 52: линия переключателей органиграммы на телефоне переносится ровно — переключатели
 * в окне, не больше двух строк, каждая строка начинается с одного левого края.
 */
test.describe('спринт 52: переключатели органиграммы', () => {
  test('375: переключатели переносятся ровно', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-375', 'ширина 375 — в проекте mobile-375')
    await mockApi(page)
    await page.goto('/developer/orgchart')
    await expect(page.getByRole('heading', { name: 'Органиграмма', level: 2 })).toBeVisible()
    const toggle = page.getByRole('button', { name: 'Параметры' })
    if (await toggle.isVisible()) await toggle.click()
    const switches = page.getByRole('switch')
    await expect(switches).toHaveCount(3)
    const width = page.viewportSize()!.width
    const boxes: Array<{ x: number; y: number; width: number; height: number }> = []
    for (const control of await switches.all()) {
      // подпись переключателя — его родитель-label: он и занимает место в линии
      const box = (await control.locator('xpath=..').boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      boxes.push(box)
    }
    const rows = [...new Set(boxes.map((b) => Math.round(b.y)))]
    expect(rows.length).toBeLessThanOrEqual(2)
    // строки переключателей — вплотную, без лишнего промежутка между ними
    if (rows.length === 2)
      expect(Math.abs(rows[1] - rows[0] - boxes[0].height)).toBeLessThanOrEqual(1)
    const starts = rows.map((y) =>
      Math.min(...boxes.filter((b) => Math.round(b.y) === y).map((b) => b.x)),
    )
    for (const x of starts) expect(Math.abs(x - starts[0])).toBeLessThanOrEqual(1)
    // текстовые кнопки — под переключателями, а не в хвосте их строки
    const lastBottom = Math.max(...boxes.map((b) => b.y + b.height))
    for (const name of ['Свернуть департаменты', 'Развернуть всё'])
      expect((await page.getByRole('button', { name }).boundingBox())!.y).toBeGreaterThanOrEqual(
        lastBottom - 1,
      )
    await expectNoCollisions(page)
  })
})

/** Спринт 29: юридические должности, окно формирования ДИ, «Задания», колокольчик — строго. */
const QUEUE = () => [
  jobFixture({ queue_position: 2 }),
  runningJob(),
  doneJob(),
  failedJob(),
  canceledJob(),
]

const LEGAL: Array<Screen & { seed?: (api: MockedApi) => void }> = [
  {
    name: 'юридические должности',
    path: '/developer/legal',
    ready: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'Юридические должности', level: 2 }),
      ).toBeVisible()
      await expect(page.getByText('Синт-Инженер-конструктор').first()).toBeVisible()
    },
  },
  {
    name: 'юридические должности: окно «Сформировать ДИ»',
    path: '/developer/legal',
    ready: async (page) => {
      await expect(page.getByText('Синт-Инженер-конструктор').first()).toBeVisible()
    },
    act: async (page) => {
      await page.getByRole('button', { name: 'Все ДИ' }).click()
      await expect(page.getByRole('dialog', { name: 'Сформировать ДИ' })).toBeVisible()
    },
  },
  {
    name: 'задания',
    path: '/developer/jobs',
    seed: (api) => api.legal.seedJobs(QUEUE()),
    ready: async (page) => {
      await expect(page.getByRole('heading', { name: 'Задания', level: 2 })).toBeVisible()
      await expect(page.getByText('Не удалось сформировать PDF').first()).toBeVisible()
    },
  },
  {
    name: 'колокольчик: задания и лента рисков (УК)',
    path: '/mc/jobs',
    seed: (api) => api.legal.seedJobs(QUEUE()),
    ready: heading('Задания'),
    act: async (page) => {
      await page.getByRole('button', { name: /^Уведомления/ }).click()
      const feed = page.getByRole('dialog', { name: 'Лента уведомлений' })
      await expect(feed.getByRole('list', { name: 'Задания в работе' })).toBeVisible()
      await expect(feed.getByRole('region', { name: 'Уведомления по рискам' })).toBeVisible()
      // лента целиком в окне: на телефоне колокольчик не у правого края шапки
      const box = (await feed.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    },
  },
]

test.describe('экраны спринта 29: юридические должности и задания', () => {
  for (const screen of LEGAL)
    test(`нет коллизий: ${screen.name}`, async ({ page }) => {
      const api = await mockApi(page)
      screen.seed?.(api)
      await page.goto(screen.path)
      await screen.ready(page)
      await screen.act?.(page)
      await expectNoCollisions(page)
      expect.soft(api.missed, 'адреса API без мока').toEqual([])
    })
})

/**
 * Спринт 50: «Владельцы процессов» — белая поверхность, группа «департамент › блок» отдельной
 * карточкой; перечень процессов — разворот и «+» на одной линии с названием, размеры шрифта —
 * токены, столбцы «Входы» и «Выходы»; без коллизий и горизонтальной прокрутки документа.
 */
test.describe('спринт 50: владельцы процессов и перечень', () => {
  test('владельцы процессов: карточки на белой поверхности, группа выделена', async ({ page }) => {
    await mockApi(page)
    await page.goto('/developer/process-owners')
    await expect(page.getByText('Синт-Иванов И.И.').first()).toBeVisible()
    await expectNoCollisions(page)
    const surfaces = await page.evaluate(() => {
      const target = Array.from(document.querySelectorAll('table, ul[aria-label]')).find(
        (el) => el.getAttribute('aria-label') === 'Владельцы процессов',
      ) as HTMLElement
      const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : '')
      let surface: HTMLElement | null = target.parentElement
      while (surface && bg(surface) === 'rgba(0, 0, 0, 0)') surface = surface.parentElement
      const group = Array.from(target.querySelectorAll('li, tr')).find((el) =>
        el.textContent?.includes('Синт-Департамент › Синт-Блок'),
      )
      const groupBg = group?.tagName === 'TR' ? bg(group.querySelector('td')) : bg(group ?? null)
      return { surface: bg(surface), page: bg(document.body), group: groupBg }
    })
    expect(surfaces.surface).toBe('rgb(255, 255, 255)')
    expect(surfaces.page).not.toBe(surfaces.surface)
    expect(surfaces.group).not.toBe(surfaces.surface)
    expect(surfaces.group).not.toBe('rgba(0, 0, 0, 0)')
  })

  test('перечень процессов: разворот и «+» на линии названия, шрифты — токены', async ({
    page,
  }) => {
    await mockApi(page)
    await page.goto('/developer/processes')
    const table = page.getByRole('table', { name: 'Перечень бизнес-процессов' })
    await expect(table).toBeVisible()
    const filters = page.getByRole('button', { name: /^Фильтры/ })
    if (await filters.isVisible()) await filters.click()
    await page.getByRole('button', { name: 'Развернуть всё' }).click()
    if (await filters.isVisible()) await filters.click()
    await expect(table.getByText('Технический надзор')).toBeVisible()
    await expectNoCollisions(page)

    const rows = await listRowAlignment(page)
    expect(rows.length).toBeGreaterThan(10)
    for (const row of rows) {
      expect(row.offsets.length, row.number).toBeGreaterThan(0)
      for (const offset of row.offsets) expect(offset, row.number).toBeLessThanOrEqual(1)
    }
    // один вид строки (тип / процесс) и столбец, один элемент — один размер во всех строках
    const sizes = new Map<string, Set<string>>()
    for (const row of rows)
      for (const t of row.texts) {
        const key = `${row.level === 0 ? 'тип' : 'процесс'} · ${t.column} · ${t.element}`
        sizes.set(key, (sizes.get(key) ?? new Set()).add(t.size))
      }
    const mixed = [...sizes]
      .filter(([, set]) => set.size > 1)
      .map(([key, set]) => key + ': ' + [...set].join(', '))
    expect(mixed).toEqual([])
    // размеры — токены: строка процесса — --fs-table, строка типа и чипы — --fs-caption,
    // метка «требует уточнения» — --fs-label
    const expected = (key: string) =>
      key.startsWith('тип') || key.endsWith('.chip')
        ? '12px'
        : key.endsWith('.clarifyTag')
          ? '11px'
          : '13px'
    for (const [key, set] of sizes) expect([...set], key).toEqual([expected(key)])
    // широкая таблица на телефоне: браузер не увеличивает текст отдельных ячеек
    expect(
      await table.evaluate((el) =>
        getComputedStyle(el.parentElement as Element).getPropertyValue('text-size-adjust'),
      ),
    ).toBe('100%')

    // «Входы» и «Выходы» — в строке процесса (прокрутка внутри карточки таблицы)
    const tn = table.getByRole('row').filter({ hasText: 'Технический надзор' })
    await expect(tn.getByText('Градостроительный план участка')).toBeAttached()
    await expect(table.getByRole('columnheader', { name: 'Входы' })).toBeAttached()
    await expect(table.getByRole('columnheader', { name: 'Выходы' })).toBeAttached()
  })
})
