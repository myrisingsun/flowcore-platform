import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCallback, useMemo, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusableIn, trapTab } from '../src/components/ModalLayer'
import { Button, CardList, Input, Modal, Popover, type CardColumn } from '../src/components'
import RESPONSIVE_CSS from '../src/components/ResponsiveTable.module.css?raw'

/** Общие модальные слои и карточки строк (спринт 24, ревью): фокус, прокрутка, перерисовки. */

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.removeAttribute('style')
})

function ModalHarness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Открыть окно</Button>
      <Modal
        open={open}
        title="Окно"
        onClose={() => setOpen(false)}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Отмена</Button>
            <Button>Сохранить</Button>
          </>
        }
      >
        <input aria-label="Поле" />
      </Modal>
    </>
  )
}

describe('модальное окно: ловушка фокуса и блокировка прокрутки', () => {
  it('фокус внутри окна ходит по кругу Tab / Shift+Tab', async () => {
    render(<ModalHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Открыть окно' }))
    const dialog = screen.getByRole('dialog', { name: 'Окно' })
    expect(dialog).toHaveFocus()
    await userEvent.tab()
    expect(screen.getByLabelText('Поле')).toHaveFocus()
    await userEvent.tab()
    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveFocus()
    await userEvent.tab()
    expect(screen.getByLabelText('Поле')).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveFocus()
  })

  it('фон зафиксирован (position: fixed со сдвигом — iOS Safari), при закрытии — восстановлен; фокус — на кнопку', async () => {
    const scrollTo = vi.fn()
    vi.stubGlobal('scrollTo', scrollTo)
    vi.stubGlobal('scrollY', 300)
    render(<ModalHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Открыть окно' }))
    expect(document.body.style.position).toBe('fixed')
    expect(document.body.style.top).toBe('-300px')
    expect(document.body.style.overflow).toBe('hidden')
    await userEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(document.body.getAttribute('style')).toBeNull()
    expect(scrollTo).toHaveBeenCalledWith(0, 300)
    expect(screen.getByRole('button', { name: 'Открыть окно' })).toHaveFocus()
  })
})

interface Item {
  id: string
  name: string
}

const ITEMS: Item[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Запись ${id}` }))
const renders = new Map<string, number>()
const COLUMNS: CardColumn<Item>[] = [
  {
    key: 'name',
    header: 'Название',
    render: (row) => {
      renders.set(row.id, (renders.get(row.id) ?? 0) + 1)
      return row.name
    },
  },
  { key: 'id', header: 'Код', render: (row) => row.id },
]
const LAYOUT = { title: ['name'] }

function SelectableList() {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const onToggle = useCallback(
    (row: Item) =>
      setSelected((current) => {
        const next = new Set(current)
        if (next.has(row.id)) next.delete(row.id)
        else next.add(row.id)
        return next
      }),
    [],
  )
  const selection = useMemo(
    () => ({
      isSelected: (row: Item) => selected.has(row.id),
      onToggle,
      label: (row: Item) => `Выбрать ${row.id}`,
    }),
    [selected, onToggle],
  )
  return (
    <CardList
      columns={COLUMNS}
      rows={ITEMS}
      rowKey={(row) => row.id}
      card={LAYOUT}
      label="Записи"
      selection={selection}
    />
  )
}

describe('карточки строк: мемоизация', () => {
  it('отметка одной карточки перерисовывает только её', async () => {
    renders.clear()
    render(<SelectableList />)
    expect([...renders.values()]).toEqual([1, 1, 1, 1])
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать b' }))
    expect(screen.getByRole('checkbox', { name: 'Выбрать b' })).toBeChecked()
    expect(Object.fromEntries(renders)).toEqual({ a: 1, b: 2, c: 1, d: 1 })
  })

  it('чекбокс — внутри подписи-зоны касания; на сенсорном экране цели ≥ 44 px', () => {
    render(<SelectableList />)
    const check = screen.getByRole('checkbox', { name: 'Выбрать a' })
    expect(check.closest('label')).not.toBeNull()
    const coarse = RESPONSIVE_CSS.slice(RESPONSIVE_CSS.indexOf('@media (pointer: coarse)'))
    expect(coarse).toMatch(/\.checkTarget \{\s*width: 44px;\s*height: 44px;/)
    expect(coarse).toMatch(/\.more,[\s\S]*min-height: 44px/)
  })
})

describe('ловушка Tab: элементы SVG в слое (узлы схемы во весь экран)', () => {
  const setup = () => {
    const root = document.createElement('div')
    root.tabIndex = -1
    root.innerHTML =
      '<button id="first">Вид</button>' +
      '<svg><g id="n1" tabindex="0"></g><g id="n2" tabindex="0"></g></svg>' +
      '<button id="last">Выйти</button>'
    document.body.append(root)
    const el = (id: string) => root.querySelector<HTMLElement | SVGElement>(`[id="${id}"]`)!
    const press = (shiftKey = false) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, cancelable: true })
      trapTab(root, event)
      return event
    }
    return { root, el, press }
  }

  it('Tab с узла SVG не перехватывается — браузер идёт к следующему', () => {
    const { root, el, press } = setup()
    el('n1').focus()
    expect(document.activeElement).toBe(el('n1'))
    expect(press().defaultPrevented).toBe(false)
    expect(focusableIn(root)).toHaveLength(4)
    root.remove()
  })

  it('Tab с последнего — к первому, Shift+Tab с первого — к последнему', () => {
    const { root, el, press } = setup()
    el('last').focus()
    expect(press().defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el('first'))
    expect(press(true).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el('last'))
    root.remove()
  })

  it('последний в слое — узел SVG: Tab с него к первому элементу', () => {
    const { root, el, press } = setup()
    el('last').remove()
    el('n2').focus()
    expect(press().defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(el('first'))
    root.remove()
  })
})

function ClearableField() {
  const [value, setValue] = useState('')
  return (
    <Input
      label="Поиск"
      type="search"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onClear={() => setValue('')}
    />
  )
}

function ClearableModal() {
  const [open, setOpen] = useState(true)
  return (
    <Modal open={open} title="Окно" onClose={() => setOpen(false)}>
      <ClearableField />
    </Modal>
  )
}

describe('Esc в поле с крестиком (`Input onClear`)', () => {
  it.each([
    ['окно', () => <ClearableModal />],
    [
      'всплывающее окно',
      () => (
        <Popover label="Открыть" title="Окно">
          {() => <ClearableField />}
        </Popover>
      ),
    ],
  ])('%s: первое нажатие очищает поле, второе закрывает окно', async (_, ui) => {
    render(ui())
    const opener = screen.queryByRole('button', { name: 'Открыть' })
    if (opener) await userEvent.click(opener)
    const field = screen.getByRole('searchbox', { name: 'Поиск' })
    await userEvent.type(field, 'Синт')
    await userEvent.keyboard('{Escape}')
    expect(field).toHaveValue('')
    expect(field).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Окно' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
