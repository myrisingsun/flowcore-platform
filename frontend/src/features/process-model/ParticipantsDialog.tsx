import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import { Button, Input, Modal } from '../../components'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { shortFio } from '../processes/model'
import tree from '../processes/Processes.module.css'
import styles from './ParticipantsDialog.module.css'
import { participantIds, PARTICIPANTS_MAX } from './raci'
import type { StructureNode } from './structure'

/**
 * Окно «Участники» матрицы RACI (спринт 64, ADR-49): дерево «блок → направление → должность и ФИО» с
 * флажками у всех уровней. Данные — структура, которую страница уже загрузила: доступна и гостю. Поиск —
 * в браузере; его строка и отметки до «Применить» — только состояние окна.
 */

interface Item {
  node: StructureNode
  /** строка участника */
  id: string
  /** узлы выше */
  above: string[]
  label: string
  /** кто на должности */
  people: string | null
}

const norm = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

/** Узлы сверху вниз; группа «Не сопоставлены» не выбирается. */
function itemsOf(nodes: readonly StructureNode[]): Item[] {
  const ids = participantIds(nodes)
  const visit = (node: StructureNode, above: string[]): Item[] => {
    const id = ids.get(node.id)?.[0]
    if (id === undefined) return []
    const people = node.position
      ? node.position.employees.map(shortFio).join(', ') || 'Вакансия'
      : null
    return [
      { node, id, above, label: people ? `${node.name} ${people}` : node.name, people },
      ...node.children.flatMap((child) => visit(child, [...above, node.id])),
    ]
  }
  return nodes.flatMap((node) => visit(node, []))
}

const hits = ({ node }: Item, q: string) =>
  [node.name, ...(node.position?.employees ?? [])].some((text) => norm(text).includes(q))

export function ParticipantsDialog({
  nodes,
  value,
  onApply,
  onClose,
}: {
  nodes: readonly StructureNode[]
  /** строки выбранных участников в основном виде */
  value: readonly string[]
  onApply: (who: string[]) => void
  onClose: () => void
}) {
  const baseId = useId()
  const all = useMemo(() => itemsOf(nodes), [nodes])
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(value))
  const [query, setQuery] = useState('')
  /** раскрытое: сразу — путь к отмеченным узлам */
  const [opened, setOpened] = useState<ReadonlySet<string>>(
    () => new Set(all.filter((i) => value.includes(i.id)).flatMap((i) => i.above)),
  )
  /** раскрытое и свёрнутое нажатием, пока введён поиск */
  const [found, setFound] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [focusId, setFocusId] = useState<string | null>(null)

  const q = norm(query.trim())
  const { items, isOpen } = useMemo(() => {
    const hit = new Set(q ? all.filter((i) => hits(i, q)).map((i) => i.node.id) : [])
    /** узлы, внутри которых что-то найдено */
    const holds = new Set(all.filter((i) => hit.has(i.node.id)).flatMap((i) => i.above))
    const isOpen = (id: string) => (q ? (found.get(id) ?? holds.has(id)) : opened.has(id))
    return {
      isOpen,
      items: all.filter(
        ({ node, above }) =>
          above.every(isOpen) &&
          (!q || hit.has(node.id) || holds.has(node.id) || above.some((id) => hit.has(id))),
      ),
    }
  }, [all, q, found, opened])

  const focused = items.find((i) => i.node.id === focusId) ?? items[0]
  const full = chosen.size >= PARTICIPANTS_MAX
  const domId = (item: Item) => `${baseId}-${all.indexOf(item)}`

  const moveTo = (item: Item | undefined) => {
    if (!item) return
    setFocusId(item.node.id)
    const el = document.getElementById(domId(item))
    el?.focus()
    el?.scrollIntoView?.({ block: 'nearest' })
  }
  const toggle = ({ node }: Item) => {
    if (q) return setFound(new Map(found).set(node.id, !isOpen(node.id)))
    const next = new Set(opened)
    if (!next.delete(node.id)) next.add(node.id)
    setOpened(next)
  }
  const mark = ({ id }: Item) => {
    const next = new Set(chosen)
    if (!next.delete(id)) {
      if (full) return
      next.add(id)
    }
    setChosen(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, item: Item) => {
    const at = items.indexOf(item)
    const group = item.node.children.length > 0
    const open = group && isOpen(item.node.id)
    switch (event.key) {
      case 'ArrowDown':
        moveTo(items[at + 1])
        break
      case 'ArrowUp':
        moveTo(items[at - 1])
        break
      case 'Home':
        moveTo(items[0])
        break
      case 'End':
        moveTo(items.at(-1))
        break
      case 'ArrowRight':
        if (group && !open) toggle(item)
        else if (open) moveTo(items[at + 1])
        break
      case 'ArrowLeft':
        if (open) toggle(item)
        else moveTo(items.find((i) => i.node.id === item.above.at(-1)))
        break
      case ' ':
        mark(item)
        break
      case 'Enter':
        if (group) toggle(item)
        else mark(item)
        break
      default:
        return
    }
    event.preventDefault()
    // Esc и Tab — окну; остальные клавиши дерева не всплывают
    event.stopPropagation()
  }

  return (
    <Modal
      open
      wide
      title="Участники"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button onClick={() => onApply([...chosen])}>Применить</Button>
        </>
      }
    >
      <div className={styles.body}>
        <p className={styles.note}>
          Каждый отмеченный узел — отдельный столбец: подчинённые вместе с блоком не отмечаются.
        </p>
        <Input
          label="Подразделение, должность или ФИО"
          type="search"
          value={query}
          maxLength={200}
          autoComplete="off"
          placeholder="Начните вводить"
          onChange={(event) => {
            setQuery(event.target.value)
            setFound(new Map())
          }}
          onClear={() => {
            setQuery('')
            setFound(new Map())
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' || !focused) return
            event.preventDefault()
            moveTo(focused)
          }}
        />
        {items.length === 0 ? (
          <p className={styles.note} role="status">
            Ничего не найдено
          </p>
        ) : (
          <div
            className={tree.posTree}
            role="tree"
            aria-label="Оргструктура"
            aria-multiselectable="true"
          >
            {items.map((item) => {
              const { node, id, above, label, people } = item
              const checked = chosen.has(id)
              const blocked = full && !checked
              const group = node.children.length > 0
              return (
                <div
                  key={node.id}
                  id={domId(item)}
                  role="treeitem"
                  aria-label={label}
                  aria-level={above.length + 1}
                  aria-expanded={group ? isOpen(node.id) : undefined}
                  aria-checked={checked}
                  aria-disabled={blocked || undefined}
                  tabIndex={item === focused ? 0 : -1}
                  className={cx(
                    tree.posTreeItem,
                    tree[`posTreeLevel${above.length + 1}`],
                    styles.item,
                    checked && tree.posTreeSelected,
                    blocked && styles.blocked,
                  )}
                  onKeyDown={(event) => onKeyDown(event, item)}
                  onFocus={() => setFocusId(node.id)}
                  onClick={() => {
                    setFocusId(node.id)
                    mark(item)
                  }}
                >
                  <span
                    className={cx(styles.toggle, !group && styles.leaf)}
                    data-toggle={group ? '' : undefined}
                    onClick={(event) => {
                      if (!group) return
                      event.stopPropagation()
                      setFocusId(node.id)
                      toggle(item)
                    }}
                  >
                    {group ? (
                      <span
                        className={cx(
                          tree.posTreeChevron,
                          !isOpen(node.id) && tree.posTreeChevronClosed,
                        )}
                      >
                        <IconChevron />
                      </span>
                    ) : null}
                  </span>
                  {/* состояние называет строка дерева (`aria-checked`) */}
                  <input
                    type="checkbox"
                    className={styles.box}
                    tabIndex={-1}
                    aria-hidden="true"
                    readOnly
                    checked={checked}
                    disabled={blocked}
                  />
                  <span className={styles.text}>
                    <span>{node.name}</span>{' '}
                    {people ? <span className={styles.people}>{people}</span> : null}
                  </span>
                </div>
              )
            })}
          </div>
        )}
        <div className={styles.foot}>
          <span role="status">
            Выбрано: {chosen.size} из {PARTICIPANTS_MAX}
          </span>
          <Button variant="text" disabled={chosen.size === 0} onClick={() => setChosen(new Set())}>
            Снять все
          </Button>
          <span className={styles.limit} role="status">
            {full
              ? `Больше ${PARTICIPANTS_MAX} выбрать нельзя: снимите одну из отметок, чтобы отметить другой узел.`
              : null}
          </span>
        </div>
      </div>
    </Modal>
  )
}
