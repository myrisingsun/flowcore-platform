import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeSummary } from '../src/api/home'
import {
  arrange,
  mergeLayout,
  mergeOrder,
  packRows,
  readLayout,
  type BlockWeight,
  type SectionSpec,
} from '../src/features/home/layout'
import {
  developerSummary,
  mcAdminSummary,
  mcNotLoadedSummary,
  mcViewerSummary,
} from './fixtures/home'
import { json, problem, renderApp, testUser } from './helpers'

const BOTH = testUser('admin', ['developer', 'mc'])
const KEY_MC = 'headcount.home.layout.mc'
const KEY_DEV = 'headcount.home.layout.developer'

function api(summary: HomeSummary, user: ReturnType<typeof testUser> = BOTH) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return json(user)
      if (url.endsWith('/home/summary')) return json(summary)
      return problem(404, 'Не найдено')
    }),
  )
}

/** matchMedia: ширина окна (по умолчанию 1440) и предпочтение «меньше движения». */
function media(reduce: boolean, width = 1440) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion')
      ? reduce
      : /min-width:\s*(\d+)px/.test(query)
        ? width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1])
        : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

/**
 * Геометрия для @dnd-kit в jsdom (там все прямоугольники нулевые): секции — столбиком,
 * карточки секции — в ряд, по порядку в DOM.
 */
function geometry() {
  const index = (el: Element) => Array.from(el.parentElement?.children ?? []).indexOf(el)
  const rect = (left: number, top: number, width: number, height: number) =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
    }) as DOMRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const section = this.closest('[data-section]')
    const top = section ? index(section) * 1000 : 0
    if (this.matches('[data-section]')) return rect(0, top, 1200, 900)
    if (this.matches('[data-testid="home-card"]'))
      return rect(index(this) * 300, top + 40, 280, 200)
    return rect(0, top, 0, 0)
  })
}

const sectionTitles = () =>
  Array.from(document.querySelectorAll('[data-section] > header h3')).map((h) => h.textContent)

function blocksOf(title: string): string[] {
  const section = screen.getByRole('region', { name: title })
  return within(section)
    .getAllByRole('article')
    .map((article) => within(article).getAllByRole('heading')[0]?.textContent ?? '')
}

const handle = (name: string) => screen.getByRole('button', { name: `Переместить ${name}` })

beforeEach(() => geometry())

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('смысловые группы главной', () => {
  it('Застройщик: расчёт, организация, процессы и ИТ, изменения', async () => {
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Расчёт численности' })
    expect(sectionTitles()).toEqual([
      'Расчёт численности',
      'Организация',
      'Процессы и ИТ',
      'Изменения',
    ])
    expect(blocksOf('Расчёт численности')).toEqual(['Расчёт численности'])
    expect(blocksOf('Организация')).toEqual(['Оргструктура'])
    expect(blocksOf('Процессы и ИТ')).toEqual(['Процессы', 'ИТ-системы'])
    expect(blocksOf('Изменения')).toEqual(['Последние изменения'])
  })

  it('УК admin: риски, исполнение и контроль, организация и процессы, изменения', async () => {
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    expect(sectionTitles()).toEqual([
      'Риски',
      'Исполнение и контроль',
      'Организация и процессы',
      'Изменения',
    ])
    expect(blocksOf('Риски')).toEqual(['Риски', 'Тепловая карта', 'Без плана', 'Флаги и вопросы'])
    expect(blocksOf('Исполнение и контроль')).toEqual([
      'Исполнение',
      'Мои задачи',
      'Комитет',
      'Уведомления',
    ])
    expect(blocksOf('Организация и процессы')).toEqual([
      'Оргструктура',
      'Процессы',
      'ИТ-системы',
      'Досопоставление',
    ])
    expect(blocksOf('Изменения')).toEqual(['Последние изменения'])
  })

  it('УК не admin: секций рисков и контроля нет, досопоставления нет', async () => {
    api(mcViewerSummary(), testUser('viewer', ['mc']))
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Оргструктура' })
    expect(sectionTitles()).toEqual(['Организация и процессы', 'Изменения'])
    expect(blocksOf('Организация и процессы')).toEqual(['Оргструктура', 'Процессы', 'ИТ-системы'])
  })

  it('УК, книга не загружена: в «Рисках» — пустое состояние, контроля нет', async () => {
    api(mcNotLoadedSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Книга рисков не загружена' })
    expect(sectionTitles()).toEqual(['Риски', 'Организация и процессы', 'Изменения'])
    expect(blocksOf('Риски')).toEqual(['Книга рисков не загружена'])
  })
})

describe('перестановка блоков и секций', () => {
  it('клавиатура: пробел — взять, стрелка — переместить, пробел — положить; порядок сохранён', async () => {
    media(true)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })

    handle('блок «Тепловая карта»').focus()
    await userEvent.keyboard(' ')
    expect(
      await screen.findByText(/Блок «Тепловая карта» взят, позиция 2 из 4/),
    ).toBeInTheDocument()
    await userEvent.keyboard('{ArrowLeft}')
    await userEvent.keyboard(' ')

    await waitFor(() =>
      expect(blocksOf('Риски')).toEqual([
        'Тепловая карта',
        'Риски',
        'Без плана',
        'Флаги и вопросы',
      ]),
    )
    expect(
      screen.getByText(/Блок «Тепловая карта» перемещён на позиции 1 из 4/),
    ).toBeInTheDocument()
    const saved = JSON.parse(localStorage.getItem(KEY_MC) ?? 'null')
    expect(saved.blocks.risks).toEqual(['heatmap', 'risks', 'no-plan', 'flags'])
    expect(saved.sections).toEqual(['risks', 'control', 'org', 'changes'])
    // Только id блоков и секций — без данных сводки
    expect(localStorage.getItem(KEY_MC)).not.toMatch(/51|Риски/)
    // Другой контур не затронут
    expect(localStorage.getItem(KEY_DEV)).toBeNull()
  })

  it('Escape отменяет перемещение: порядок и хранилище не меняются', async () => {
    media(true)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    handle('блок «Риски»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard('{ArrowRight}')
    await userEvent.keyboard('{Escape}')
    expect(await screen.findByText(/Перемещение отменено/)).toBeInTheDocument()
    expect(blocksOf('Риски')).toEqual(['Риски', 'Тепловая карта', 'Без плана', 'Флаги и вопросы'])
    expect(localStorage.getItem(KEY_MC)).toBeNull()
  })

  it('секция переставляется за ручку в заголовке', async () => {
    media(true)
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Расчёт численности' })
    handle('раздел «Изменения»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.keyboard(' ')
    await waitFor(() =>
      expect(sectionTitles()).toEqual([
        'Расчёт численности',
        'Организация',
        'Изменения',
        'Процессы и ИТ',
      ]),
    )
    // скрытые сейчас секции рисков (risks = null) остаются на своих местах (ADR-39)
    expect(JSON.parse(localStorage.getItem(KEY_DEV) ?? 'null').sections).toEqual([
      'calc',
      'risks',
      'control',
      'org',
      'changes',
      'processes',
    ])
  })

  it('сохранённый порядок восстанавливается; неизвестные id пропускаются, новые — в конец', async () => {
    localStorage.setItem(
      KEY_MC,
      JSON.stringify({
        sections: ['changes', 'removed-section', 'risks'],
        blocks: { risks: ['flags', 'removed-block', 'risks'], org: ['linking'] },
      }),
    )
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    expect(sectionTitles()).toEqual([
      'Изменения',
      'Риски',
      'Исполнение и контроль',
      'Организация и процессы',
    ])
    expect(blocksOf('Риски')).toEqual(['Флаги и вопросы', 'Риски', 'Тепловая карта', 'Без плана'])
    expect(blocksOf('Организация и процессы')).toEqual([
      'Досопоставление',
      'Оргструктура',
      'Процессы',
      'ИТ-системы',
    ])
  })

  it('блоки, которых нет у роли, пропускаются из сохранённого порядка', async () => {
    localStorage.setItem(
      KEY_MC,
      JSON.stringify({
        sections: ['risks', 'changes', 'org'],
        blocks: { org: ['linking', 'it-systems'] },
      }),
    )
    api(mcViewerSummary(), testUser('viewer', ['mc']))
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Оргструктура' })
    expect(sectionTitles()).toEqual(['Изменения', 'Организация и процессы'])
    expect(blocksOf('Организация и процессы')).toEqual(['ИТ-системы', 'Оргструктура', 'Процессы'])
  })

  it('повреждённое хранилище — смысловой порядок', async () => {
    localStorage.setItem(KEY_DEV, '{не json')
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Расчёт численности' })
    expect(sectionTitles()[0]).toBe('Расчёт численности')
    expect(screen.getByRole('button', { name: 'Сбросить расположение' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('«Сбросить расположение» возвращает смысловой порядок и очищает хранилище', async () => {
    localStorage.setItem(
      KEY_DEV,
      JSON.stringify({ sections: ['changes'], blocks: { processes: ['it-systems', 'processes'] } }),
    )
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Расчёт численности' })
    expect(sectionTitles()[0]).toBe('Изменения')
    expect(blocksOf('Процессы и ИТ')).toEqual(['ИТ-системы', 'Процессы'])

    const reset = screen.getByRole('button', { name: 'Сбросить расположение' })
    expect(reset).toHaveAttribute('aria-disabled', 'false')
    await userEvent.click(reset)
    expect(sectionTitles()).toEqual([
      'Расчёт численности',
      'Организация',
      'Процессы и ИТ',
      'Изменения',
    ])
    expect(blocksOf('Процессы и ИТ')).toEqual(['Процессы', 'ИТ-системы'])
    expect(localStorage.getItem(KEY_DEV)).toBeNull()
    // Кнопка неактивна, но фокус на ней остаётся; диктору — объявление
    expect(reset).toHaveAttribute('aria-disabled', 'true')
    expect(reset).toHaveFocus()
    expect(screen.getByText('Расположение сброшено')).toHaveAttribute('role', 'status')
  })

  it('«Сбросить расположение» неактивна, если сохранённый порядок совпадает со смысловым', async () => {
    localStorage.setItem(
      KEY_DEV,
      JSON.stringify({
        sections: ['calc', 'org', 'processes', 'changes'],
        blocks: { processes: ['processes', 'it-systems'] },
      }),
    )
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Расчёт численности' })
    const reset = screen.getByRole('button', { name: 'Сбросить расположение' })
    expect(reset).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(reset)
    expect(localStorage.getItem(KEY_DEV)).not.toBeNull()
    expect(screen.queryByText('Расположение сброшено')).toBeNull()
  })

  it('отпущен на старом месте — «оставлен на позиции N», порядок и хранилище без изменений', async () => {
    media(true)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    handle('блок «Без плана»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard(' ')
    expect(
      await screen.findByText(/Блок «Без плана» оставлен на позиции 3 из 4/),
    ).toBeInTheDocument()
    expect(blocksOf('Риски')).toEqual(['Риски', 'Тепловая карта', 'Без плана', 'Флаги и вопросы'])
  })

  it('скрытые сейчас блоки и секции сохраняют места: книга не загружена → перестановка → книга вернулась', async () => {
    media(true)
    // Ранее пользователь переставил риски (книга была загружена)
    localStorage.setItem(
      KEY_MC,
      JSON.stringify({
        sections: ['risks', 'control', 'org', 'changes'],
        blocks: {
          risks: ['flags', 'risks', 'heatmap', 'no-plan'],
          control: ['my-tasks', 'execution'],
        },
      }),
    )
    api(mcNotLoadedSummary())
    const first = renderApp('/mc')
    await screen.findByRole('article', { name: 'Книга рисков не загружена' })
    expect(sectionTitles()).toEqual(['Риски', 'Организация и процессы', 'Изменения'])
    // «Организация и процессы» — наверх
    handle('раздел «Организация и процессы»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.keyboard(' ')
    await waitFor(() =>
      expect(sectionTitles()).toEqual(['Организация и процессы', 'Риски', 'Изменения']),
    )
    first.unmount()

    // Книга вернулась: порядок рисков прежний, «Исполнение и контроль» — сразу за «Рисками»
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Тепловая карта' })
    expect(sectionTitles()).toEqual([
      'Организация и процессы',
      'Риски',
      'Исполнение и контроль',
      'Изменения',
    ])
    expect(blocksOf('Риски')).toEqual(['Флаги и вопросы', 'Риски', 'Тепловая карта', 'Без плана'])
    expect(blocksOf('Исполнение и контроль').slice(0, 2)).toEqual(['Мои задачи', 'Исполнение'])
  })

  it('клик по карточке ведёт в раздел и не начинает перетаскивание; клик по ручке — не переход', async () => {
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'ИТ-системы' })
    // Ручка — отдельная кнопка: клик по ней не уводит с главной
    await userEvent.click(handle('блок «ИТ-системы»'))
    expect(screen.getByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
    expect(handle('блок «ИТ-системы»')).not.toHaveAttribute('aria-pressed', 'true')
    // Нажатие и протяжка по самой карточке — не перетаскивание
    const card = screen.getByRole('article', { name: 'ИТ-системы' })
    await userEvent.pointer([
      { keys: '[MouseLeft>]', target: card, coords: { clientX: 10, clientY: 10 } },
      { target: card, coords: { clientX: 200, clientY: 10 } },
      { keys: '[/MouseLeft]', target: card },
    ])
    expect(card.style.transform).toBe('')
    expect(screen.queryByText(/взят/)).toBeNull()

    await userEvent.click(screen.getByRole('link', { name: 'ИТ-системы: открыть справочник' }))
    expect(await screen.findByRole('heading', { name: 'ИТ-системы', level: 1 })).toBeVisible()
    expect(localStorage.getItem(KEY_DEV)).toBeNull()
  })

  it('ручки подписаны и описаны для диктора', async () => {
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Процессы' })
    const button = handle('блок «Процессы»')
    expect(button).toHaveAttribute('aria-roledescription', 'перемещаемый блок')
    expect(button).toHaveAccessibleDescription(/пробел или Enter/)
    expect(handle('раздел «Организация»')).toHaveAttribute(
      'aria-roledescription',
      'перемещаемый раздел',
    )
  })
})

describe('предпросмотр и движение при перестановке', () => {
  async function takeNoPlan() {
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    handle('блок «Без плана»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard('{ArrowLeft}')
  }
  const spansIn = (title: string) =>
    within(screen.getByRole('region', { name: title }))
      .getAllByRole('article')
      .map((a) => a.style.gridColumn)

  it('во время перетаскивания порядок и ширины = результат; соседи без трансформа; под указателем — копия', async () => {
    media(true)
    await takeNoPlan()
    // Предпросмотр до отпускания: «Без плана» встал на вторую позицию, ширины пересчитаны
    await waitFor(() =>
      expect(blocksOf('Риски')).toEqual([
        'Риски',
        'Без плана',
        'Тепловая карта',
        'Флаги и вопросы',
      ]),
    )
    const preview = spansIn('Риски')
    expect(preview).toEqual(['span 2', 'span 2', 'span 2', 'span 2'])
    for (const article of within(screen.getByRole('region', { name: 'Риски' })).getAllByRole(
      'article',
    ))
      expect(article.style.transform).toBe('')
    // Копия карточки — вне дерева доступности
    expect(screen.getByTestId('home-overlay')).toHaveAttribute('aria-hidden', 'true')
    await userEvent.keyboard(' ')
    await waitFor(() => expect(screen.queryByTestId('home-overlay')).toBeNull())
    expect(blocksOf('Риски')).toEqual(['Риски', 'Без плана', 'Тепловая карта', 'Флаги и вопросы'])
    expect(spansIn('Риски')).toEqual(preview)
  })

  it('reduced-motion: перестановка без анимации', async () => {
    media(true)
    await takeNoPlan()
    await waitFor(() => expect(blocksOf('Риски')[1]).toBe('Без плана'))
    for (const article of within(screen.getByRole('region', { name: 'Риски' })).getAllByRole(
      'article',
    ))
      expect(article.style.transition).toBe('')
    await userEvent.keyboard('{Escape}')
    expect(blocksOf('Риски')).toEqual(['Риски', 'Тепловая карта', 'Без плана', 'Флаги и вопросы'])
  })

  it('появление карточек — только при первом показе: после перестановки не повторяется', async () => {
    media(false)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    const grids = () => Array.from(document.querySelectorAll('[data-columns]'))
    expect(grids().every((g) => g.getAttribute('data-intro') === 'on')).toBe(true)
    handle('раздел «Изменения»').focus()
    await userEvent.keyboard(' ')
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.keyboard(' ')
    await waitFor(() => expect(sectionTitles()[2]).toBe('Изменения'))
    expect(grids().every((g) => g.getAttribute('data-intro') === 'off')).toBe(true)
  })

  it('без перестановки появление снимается само после первого показа', async () => {
    media(false)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api(developerSummary())
    renderApp('/developer')
    await screen.findByRole('article', { name: 'Процессы' })
    expect(document.querySelector('[data-columns]')).toHaveAttribute('data-intro', 'on')
    await vi.advanceTimersByTimeAsync(2000)
    expect(document.querySelector('[data-columns]')).toHaveAttribute('data-intro', 'off')
    vi.useRealTimers()
  })
})

describe('arrange / readLayout', () => {
  const specs: SectionSpec<null>[] = [
    {
      id: 'a',
      title: 'А',
      blocks: [
        { id: 'a1', item: null },
        { id: 'a2', item: null },
      ],
    },
    { id: 'b', title: 'Б', blocks: [{ id: 'b1', item: null }] },
  ]
  const ids = (list: SectionSpec<null>[]) => list.map((s) => [s.id, s.blocks.map((b) => b.id)])

  it('без сохранённого — смысловой порядок', () => {
    expect(ids(arrange(specs, null))).toEqual([
      ['a', ['a1', 'a2']],
      ['b', ['b1']],
    ])
  })

  it('сохранённый порядок, новые блоки секции — в конец', () => {
    expect(ids(arrange(specs, { sections: ['b', 'x'], blocks: { a: ['a2', 'zz'] } }))).toEqual([
      ['b', ['b1']],
      ['a', ['a2', 'a1']],
    ])
  })

  it('недоступное хранилище и чужой формат — null', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('доступ запрещён')
    })
    expect(readLayout('mc')).toBeNull()
    vi.restoreAllMocks()
    localStorage.setItem(KEY_MC, JSON.stringify({ sections: 'a', blocks: {} }))
    expect(readLayout('mc')).toBeNull()
    localStorage.setItem(KEY_MC, JSON.stringify({ sections: ['a'], blocks: ['b1'] }))
    expect(readLayout('mc')).toBeNull()
    localStorage.setItem(KEY_MC, JSON.stringify({ sections: ['a'], blocks: { a: [1], b: ['b1'] } }))
    expect(readLayout('mc')).toEqual({ sections: ['a'], blocks: { b: ['b1'] } })
  })
})

describe('packRows: строки секции без пустых ячеек', () => {
  /** Строки по ширинам: автоматическое размещение сетки без dense, по порядку. */
  function rows(spans: number[], columns: number): number[][] {
    const out: number[][] = [[]]
    let used = 0
    for (const span of spans) {
      if (used + span > columns) {
        out.push([])
        used = 0
      }
      out[out.length - 1].push(span)
      used += span
    }
    return out
  }

  it.each([
    [4, [2, 2, 1, 1], [2, 2, 2, 2]],
    [4, [1, 1, 1, 1], [1, 1, 1, 1]],
    [4, [1, 2, 1, 1], [1, 2, 1, 4]],
    [4, ['full'], [4]],
    [3, [2, 2, 1, 1], [3, 2, 1, 3]],
    [3, [1, 2, 1, 1], [1, 2, 1, 2]],
    [2, [2, 1, 1, 1], [2, 1, 1, 2]],
    [2, [2, 2], [2, 2]],
    [1, [2, 1, 'full'], [1, 1, 1]],
  ] as [number, BlockWeight[], number[]][])(
    '%i колонки, веса %j → %j',
    (columns, weights, spans) => {
      expect(packRows(weights, columns)).toEqual(spans)
    },
  )

  it('любой порядок весов на 2/3/4 колонках: каждая строка заполнена', () => {
    const sets: BlockWeight[][] = [
      [2, 2, 1, 1],
      [1, 1, 2, 2],
      [1, 2, 1, 2, 1],
      [1, 1, 1, 1, 1],
      [2, 'full', 1],
      [1],
      [2],
      [1, 2, 1, 1, 2, 1, 1],
    ]
    // все перестановки каждого набора (как после перетаскивания)
    const permutations = <T,>(list: T[]): T[][] =>
      list.length <= 1
        ? [list]
        : list.flatMap((item, i) =>
            permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [
              item,
              ...rest,
            ]),
          )
    for (const columns of [2, 3, 4])
      for (const set of sets)
        for (const order of permutations(set)) {
          const spans = packRows(order, columns)
          expect(spans).toHaveLength(order.length)
          for (const row of rows(spans, columns))
            expect(row.reduce((a, b) => a + b, 0)).toBe(columns)
          // блок не уже своего веса
          order.forEach((w, i) =>
            expect(spans[i]).toBeGreaterThanOrEqual(w === 'full' ? columns : Math.min(w, columns)),
          )
        }
  })
})

describe('сетка: ширина блоков по раскладке строк (УК)', () => {
  const spans = (title: string) =>
    within(screen.getByRole('region', { name: title }))
      .getAllByRole('article')
      .map((a) => a.style.gridColumn)

  it.each([
    [
      1440,
      '4',
      ['span 2', 'span 2', 'span 2', 'span 2'],
      ['span 1', 'span 2', 'span 1', 'span 4'],
      'span 4',
    ],
    [
      1100,
      '3',
      ['span 3', 'span 2', 'span 1', 'span 3'],
      ['span 1', 'span 2', 'span 1', 'span 2'],
      'span 3',
    ],
    [
      800,
      '2',
      ['span 2', 'span 2', 'span 1', 'span 1'],
      ['span 2', 'span 2', 'span 1', 'span 1'],
      'span 2',
    ],
  ])('%i px — %s колонки', async (width, columns, risks, org, audit) => {
    media(true, width)
    api(mcAdminSummary())
    renderApp('/mc')
    await screen.findByRole('article', { name: 'Риски' })
    expect(document.querySelector('[data-columns]')).toHaveAttribute('data-columns', columns)
    expect(spans('Риски')).toEqual(risks)
    expect(spans('Организация и процессы')).toEqual(org)
    expect(spans('Изменения')).toEqual([audit])
  })
})

describe('mergeOrder / mergeLayout', () => {
  it('скрытые id остаются за прежним соседом', () => {
    expect(mergeOrder(['risks', 'control', 'org', 'changes'], ['org', 'risks', 'changes'])).toEqual(
      ['org', 'risks', 'control', 'changes'],
    )
    expect(mergeOrder(['a', 'b', 'c'], ['c', 'b'])).toEqual(['a', 'c', 'b'])
    expect(mergeOrder([], ['x'])).toEqual(['x'])
  })

  it('блоки скрытых секций сохраняются', () => {
    expect(
      mergeLayout(
        { sections: ['r', 'c'], blocks: { r: ['r2', 'r1'], c: ['c1'] } },
        { sections: ['c'], blocks: { c: ['c1'] } },
      ),
    ).toEqual({ sections: ['r', 'c'], blocks: { r: ['r2', 'r1'], c: ['c1'] } })
  })
})
