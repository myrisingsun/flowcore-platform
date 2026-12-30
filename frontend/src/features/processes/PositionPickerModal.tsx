import { useQuery } from '@tanstack/react-query'
import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import {
  fetchPositionsTree,
  PK,
  type OrgPerson,
  type PositionsTree,
  type TreePosition,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, Tabs } from '../../components'
import { IconChevron } from '../../components/icons'
import { personRoleValue, positionRoleValue, shortFio } from './model'
import { PersonPicker } from './PersonPicker'
import styles from './Processes.module.css'

/** Выбор роли: ключ должности; через сотрудника — ещё id строки оргструктуры и его ФИО. */
export interface RolePick {
  key: string
  /** «Должность — Фамилия И.О.» для показа до сохранения */
  label: string
  via: { id: number; fio: string } | null
  /** все ключи слитой должности */
  keys: string[]
  /** название должности и место «Блок — Департамент», без ФИО */
  position: string
  place: string
  /** на должности никого нет */
  vacant: boolean
}

interface Item {
  id: string
  level: 1 | 2 | 3
  parent: string | null
  label: string
  position?: TreePosition
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е')

/**
 * Видимые строки дерева «департамент → блок → должность». Строка поиска фильтрует по
 * должности, ФИО, названию блока и департамента; при поиске всё найденное раскрыто.
 */
function visibleItems(tree: PositionsTree, query: string, expanded: Set<string>): Item[] {
  const q = norm(query.trim())
  const out: Item[] = []
  tree.departments.forEach((dep, di) => {
    const depId = `d${di}`
    const depHit = q !== '' && norm(dep.name).includes(q)
    const blocks = dep.blocks
      .map((block) => {
        const blockHit = depHit || (q !== '' && norm(block.name).includes(q))
        const positions =
          q === '' || blockHit
            ? block.positions
            : block.positions.filter(
                (p) => norm(p.name).includes(q) || p.employees.some((e) => norm(e.fio).includes(q)),
              )
        return { block, positions }
      })
      .filter((b) => q === '' || b.positions.length > 0)
    if (q !== '' && blocks.length === 0) return
    out.push({ id: depId, level: 1, parent: null, label: dep.name })
    if (q === '' && !expanded.has(depId)) return
    for (const { block, positions } of blocks) {
      const blockId = `${depId}/b${block.id}`
      out.push({ id: blockId, level: 2, parent: depId, label: block.name })
      if (q === '' && !expanded.has(blockId)) continue
      for (const p of positions)
        out.push({
          id: `${blockId}/${p.key}`,
          level: 3,
          parent: blockId,
          label: positionRoleValue(p),
          position: p,
        })
    }
  })
  return out
}

/** Раскрыть департамент и блок с должностью `key` (текущее значение роли). */
function expandedFor(tree: PositionsTree, key: string | null): Set<string> {
  const open = new Set<string>()
  if (tree.departments.length === 1) open.add('d0')
  if (!key) return open
  tree.departments.forEach((dep, di) =>
    dep.blocks.forEach((block) => {
      if (block.positions.some((p) => p.key === key || p.keys.includes(key))) {
        open.add(`d${di}`)
        open.add(`d${di}/b${block.id}`)
      }
    }),
  )
  return open
}

/** Место должности дерева: «Блок — Департамент». */
function placeOf(tree: PositionsTree | undefined, position: TreePosition): string {
  for (const dep of tree?.departments ?? [])
    for (const block of dep.blocks)
      if (block.positions.includes(position)) return `${block.name} — ${dep.name}`
  return ''
}

/** Все ключи должности выбора по дереву; дерева или должности в нём нет — свои. */
function keysOf(tree: PositionsTree | undefined, pick: RolePick): string[] {
  for (const dep of tree?.departments ?? [])
    for (const block of dep.blocks)
      for (const p of block.positions) if (p.keys.includes(pick.key)) return p.keys
  return pick.keys
}

/**
 * Дерево должностей — шаблон WAI-ARIA tree: стрелки вверх / вниз — по строкам, вправо —
 * раскрыть или к первой вложенной, влево — свернуть или к родителю, Home / End, пробел —
 * отметить должность, Enter — выбрать должность (или раскрыть узел).
 */
function PositionTree({
  tree,
  currentKey,
  selectedKey,
  onSelect,
  onConfirm,
}: {
  tree: PositionsTree
  currentKey: string | null
  selectedKey: string | null
  onSelect: (p: TreePosition) => void
  onConfirm: (p: TreePosition) => void
}) {
  const baseId = useId()
  const domId = (id: string) => `${baseId}-${id}`
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(() => expandedFor(tree, currentKey))
  const items = useMemo(() => visibleItems(tree, query, expanded), [tree, query, expanded])
  const [focusId, setFocusId] = useState<string | null>(null)
  // отмечена новая должность, иначе — текущая должность роли (в т. ч. любой ключ слитой)
  const marked = selectedKey ?? currentKey
  const isMarked = (p: TreePosition | undefined) =>
    !!p && !!marked && (p.key === marked || p.keys.includes(marked))
  const focused =
    items.find((i) => i.id === focusId) ?? items.find((i) => isMarked(i.position)) ?? items[0]
  const searching = query.trim() !== ''
  const isOpen = (item: Item) => searching || expanded.has(item.id)

  const moveTo = (item: Item | undefined) => {
    if (!item) return
    setFocusId(item.id)
    const el = document.getElementById(domId(item.id))
    el?.focus()
    el?.scrollIntoView?.({ block: 'nearest' })
  }
  const toggle = (item: Item) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(item.id)) next.add(item.id)
      return next
    })

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, item: Item) => {
    const index = items.indexOf(item)
    const group = item.level < 3
    switch (event.key) {
      case 'ArrowDown':
        moveTo(items[index + 1])
        break
      case 'ArrowUp':
        moveTo(items[index - 1])
        break
      case 'Home':
        moveTo(items[0])
        break
      case 'End':
        moveTo(items.at(-1))
        break
      case 'ArrowRight':
        if (!group) return
        if (!isOpen(item)) toggle(item)
        else if (items[index + 1]?.parent === item.id) moveTo(items[index + 1])
        break
      case 'ArrowLeft':
        if (group && isOpen(item) && !searching) toggle(item)
        else moveTo(items.find((i) => i.id === item.parent))
        break
      case ' ':
        if (item.position) onSelect(item.position)
        else if (!searching) toggle(item)
        break
      case 'Enter':
        if (item.position) onConfirm(item.position)
        else if (!searching) toggle(item)
        break
      default:
        return
    }
    event.preventDefault()
    // Esc и Tab — окну; остальные клавиши дерева не всплывают
    event.stopPropagation()
  }

  return (
    <div className={styles.picker}>
      <Input
        label="Поиск по должности или ФИО"
        type="search"
        value={query}
        maxLength={200}
        autoComplete="off"
        placeholder="Начните вводить"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && focused) {
            event.preventDefault()
            moveTo(focused)
          }
        }}
      />
      {items.length === 0 ? (
        <p className={styles.muted} role="status">
          {searching ? 'Ничего не найдено' : 'В оргструктуре нет должностей'}
        </p>
      ) : (
        <div className={styles.posTree} role="tree" aria-label="Оргструктура">
          {items.map((item) => {
            const position = item.position
            const selected = position ? isMarked(position) : undefined
            return (
              <div
                key={item.id}
                id={domId(item.id)}
                role="treeitem"
                aria-label={item.label}
                aria-level={item.level}
                aria-expanded={position ? undefined : isOpen(item)}
                aria-selected={selected}
                tabIndex={item === focused ? 0 : -1}
                className={[
                  styles.posTreeItem,
                  styles[`posTreeLevel${item.level}`],
                  selected ? styles.posTreeSelected : '',
                ].join(' ')}
                onKeyDown={(event) => onKeyDown(event, item)}
                onFocus={() => setFocusId(item.id)}
                onClick={() => {
                  setFocusId(item.id)
                  if (position) onSelect(position)
                  else if (!searching) toggle(item)
                }}
                onDoubleClick={() => (position ? onConfirm(position) : undefined)}
              >
                {position ? (
                  <>
                    <span>{position.name}</span>
                    <span className={styles.muted}>
                      {position.employees.length > 0
                        ? position.employees.map((e) => shortFio(e.fio)).join(', ')
                        : 'вакансия'}
                    </span>
                  </>
                ) : (
                  <>
                    <span
                      className={[
                        styles.posTreeChevron,
                        isOpen(item) ? '' : styles.posTreeChevronClosed,
                      ].join(' ')}
                    >
                      <IconChevron />
                    </span>
                    <span>{item.label}</span>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

type PickerTab = 'tree' | 'person'

/**
 * Окно выбора должности для роли процесса (вложенное в карточку процесса, ADR-15): вкладки
 * «Структура» (дерево последней загрузки оргструктуры контура с поиском) и «Поиск по
 * сотруднику» (в роль записывается должность сотрудника с примечанием «выбрано через»).
 * Свободного текста нет. «Очистить роль» — только если роль задана.
 */
export function PositionPickerModal({
  role,
  currentKey,
  canClear,
  clearLabel = 'Очистить роль',
  refuse,
  onPick,
  onClose,
}: {
  /** «Владелец», «Менеджер», «Методолог» */
  role: string
  currentKey: string | null
  canClear: boolean
  /** Подпись кнопки, снимающей значение (по умолчанию — для роли процесса) */
  clearLabel?: string
  /** почему эту должность выбрать нельзя (уже выбрана); null — можно */
  refuse?: (pick: RolePick) => string | null
  /** null — очистить роль */
  onPick: (pick: RolePick | null) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<PickerTab>('tree')
  const [pick, setPick] = useState<RolePick | null>(null)
  // дерево содержит ФИО: после закрытия окна в кэше не остаётся
  const tree = useQuery({ queryKey: PK.positionsTree, queryFn: fetchPositionsTree, gcTime: 0 })
  const fromTree = (p: TreePosition): RolePick => ({
    key: p.key,
    label: positionRoleValue(p),
    via: null,
    keys: p.keys,
    position: p.name,
    place: placeOf(tree.data, p),
    vacant: p.employees.length === 0,
  })
  const fromPerson = (p: OrgPerson): RolePick => ({
    key: p.key,
    label: personRoleValue(p),
    via: { id: p.id, fio: shortFio(p.fio) },
    keys: [p.key],
    position: p.position,
    place: [p.block, p.department].filter(Boolean).join(' — '),
    vacant: false,
  })
  /** у сотрудника — один ключ; остальные ключи слитой должности — из дерева */
  const refusalOf = (value: RolePick) =>
    refuse?.({ ...value, keys: keysOf(tree.data, value) }) ?? null
  const refusal = pick ? refusalOf(pick) : null
  // без дерева повтор слитой должности не распознать
  const waiting = refuse !== undefined && pick?.via != null && tree.isLoading
  const confirm = (value: RolePick | null) => {
    // двойной щелчок и Enter в дереве: окно остаётся, причина — под выбором
    if (value && refusalOf(value)) return setPick(value)
    onPick(value && { ...value, keys: keysOf(tree.data, value) })
    onClose()
  }

  return (
    <Modal
      open
      wide
      title={`${role}: выбор должности`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          {canClear ? (
            <Button variant="secondary" onClick={() => confirm(null)}>
              {clearLabel}
            </Button>
          ) : null}
          <Button disabled={!pick || refusal !== null || waiting} onClick={() => confirm(pick)}>
            Выбрать
          </Button>
        </>
      }
    >
      <Tabs
        label="Способ выбора"
        items={[
          { id: 'tree', label: 'Структура' },
          { id: 'person', label: 'Поиск по сотруднику' },
        ]}
        value={tab}
        onChange={(id) => setTab(id as PickerTab)}
      />
      <div
        role="tabpanel"
        aria-label={tab === 'tree' ? 'Структура' : 'Поиск по сотруднику'}
        className={styles.tabPanel}
      >
        {tab === 'tree' ? (
          tree.isLoading ? (
            <p className={styles.muted}>Загрузка оргструктуры…</p>
          ) : tree.error || !tree.data ? (
            <p className={styles.error}>{errorText(tree.error)}</p>
          ) : !tree.data.import ? (
            <p className={styles.muted}>
              Оргструктура не загружена — загрузите её в разделе «Загрузки».
            </p>
          ) : (
            <PositionTree
              tree={tree.data}
              currentKey={currentKey}
              selectedKey={pick && !pick.via ? pick.key : null}
              onSelect={(p) => setPick(fromTree(p))}
              onConfirm={(p) => confirm(fromTree(p))}
            />
          )
        ) : (
          <PersonPicker label="Сотрудник" onSelect={(p) => setPick(fromPerson(p))} />
        )}
      </div>
      <p className={styles.pickSummary} role="status">
        {pick ? (
          <>
            <span className={styles.muted}>Выбрано: </span>
            {pick.label}
            {pick.via ? (
              <span className={styles.muted}> · через сотрудника {pick.via.fio}</span>
            ) : null}
          </>
        ) : (
          <span className={styles.muted}>Должность не выбрана</span>
        )}
      </p>
      {refusal ? (
        <p role="alert" className={styles.error}>
          {refusal}
        </p>
      ) : null}
    </Modal>
  )
}
