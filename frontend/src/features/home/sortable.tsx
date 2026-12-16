import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  type SortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { cx } from '../../components/cx'
import { MOTION_BASE_MS, MotionContext } from './motion'
import { BlockContext, type SortableItem } from './sortableItem'
import styles from './Home.module.css'

/**
 * Перестановка блоков и секций главной (S24) на @dnd-kit — один `DndContext` (один live-регион):
 *  - блоки — только внутри своей секции. Предпросмотр = результат: во время перетаскивания
 *    порядок секции пересчитывается по месту под указателем, ширины — `packRows` по этому
 *    порядку; соседи не сдвигаются трансформом, под пальцем — копия карточки (`DragOverlay`);
 *  - секции — за ручку в заголовке, вертикальный список со сдвигом соседей;
 *  - мышь, касание (долгое нажатие на ручку — прокрутка не перехватывается) и клавиатура
 *    (пробел/Enter — взять и положить, стрелки — на позицию раньше/позже, Esc — отмена),
 *    объявления для диктора на русском.
 * Перетаскивание начинается только с ручки — клик по карточке по-прежнему ведёт в раздел.
 */

/** Перемещение в обе стороны — --motion-base / --ease-in-out; reduced-motion — без анимации. */
const SHIFT = { duration: MOTION_BASE_MS, easing: 'var(--ease-in-out)' }
/** Долгое нажатие на ручку на телефоне, мс; сдвиг пальца больше допуска — это прокрутка. */
const LONG_PRESS = { delay: 250, tolerance: 8 }
/** Блоки не сдвигаются трансформом: порядок и ширины пересчитываются по-настоящему. */
const noShift: SortingStrategy = () => null

const SECTIONS = 'sections'
const sectionKey = (id: string) => `section:${id}`
const blockKey = (id: string) => `block:${id}`
const rawId = (key: UniqueIdentifier) => String(key).replace(/^(section|block):/, '')

interface ItemData {
  /** Группа перестановки: `sections` или id секции блока */
  group: string
}

const groupOf = (item: { data: { current?: unknown } } | null | undefined) =>
  (item?.data.current as ItemData | undefined)?.group

const INSTRUCTIONS =
  'Чтобы переместить, нажмите пробел или Enter. Стрелками выберите место, пробелом или Enter положите, Escape — отмена.'

const KEY_STEP: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }

export interface HomeDndProps {
  sections: { id: string; title: string; blocks: { id: string; title: string }[] }[]
  /** Начало перетаскивания (снимается анимация появления) */
  onStart: () => void
  /** Блок секции над другим блоком: временный порядок (предпросмотр) */
  onBlockOver: (section: string, active: string, over: string) => void
  /** Начало/конец/отмена перетаскивания блока: предпросмотр включается, сохраняется, сбрасывается */
  onBlockStart: (section: string) => void
  onBlockEnd: (section: string) => void
  onBlockCancel: () => void
  onSectionMove: (from: number, to: number) => void
  /** Копия перетаскиваемой карточки */
  overlay: (block: string) => ReactNode
  children: ReactNode
}

/** Перестановка на главной: один контекст для секций и блоков всех секций. */
export function HomeDnd({
  sections,
  onStart,
  onBlockOver,
  onBlockStart,
  onBlockEnd,
  onBlockCancel,
  onSectionMove,
  overlay,
  children,
}: HomeDndProps) {
  const motion = useContext(MotionContext)
  const [activeBlock, setActiveBlock] = useState<string | null>(null)
  // Актуальные порядки и состояние перетаскивания — для обработчиков сенсора и объявлений.
  const latest = useRef(sections)
  useEffect(() => {
    latest.current = sections
  })
  const drag = useRef({ keyboard: false, target: null as UniqueIdentifier | null, start: -1 })

  const keysOf = (group: string | undefined): string[] =>
    group === SECTIONS
      ? latest.current.map((s) => sectionKey(s.id))
      : (latest.current.find((s) => s.id === group)?.blocks.map((b) => blockKey(b.id)) ?? [])

  const titleOf = (key: UniqueIdentifier) => {
    const id = rawId(key)
    if (String(key).startsWith('section:'))
      return `Раздел «${latest.current.find((s) => s.id === id)?.title ?? id}»`
    for (const s of latest.current) {
      const block = s.blocks.find((b) => b.id === id)
      if (block) return `Блок «${block.title}»`
    }
    return id
  }
  /** Позиция «на экране»: блоки — в текущем (предпросмотр) порядке, секции — место над которым. */
  const positionOf = (active: Active, key: UniqueIdentifier) => {
    const keys = keysOf(groupOf(active))
    return `позиция ${keys.indexOf(String(key)) + 1} из ${keys.length}`
  }

  /** Клавиатура: стрелка — соседняя позиция в списке группы (не геометрия сетки). */
  const coordinateGetter: KeyboardCoordinateGetter = (event, { context }) => {
    const step = KEY_STEP[event.code]
    const { active, over, droppableRects } = context
    if (!step || !active) return undefined
    event.preventDefault()
    const keys = keysOf(groupOf(active))
    const current = groupOf(active) === SECTIONS ? (over?.id ?? active.id) : active.id
    const target = keys[keys.indexOf(String(current)) + step]
    const rect = target ? droppableRects.get(target) : undefined
    if (!target || !rect) return undefined
    drag.current.target = target
    return { x: rect.left, y: rect.top }
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: LONG_PRESS }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  )

  /** Цели — только своя группа: блоки своей секции или секции. */
  const collisionDetection: CollisionDetection = (args) => {
    const group = groupOf(args.active)
    const scoped = {
      ...args,
      droppableContainers: args.droppableContainers.filter((c) => groupOf(c) === group),
    }
    if (drag.current.keyboard) return [{ id: drag.current.target ?? args.active.id }]
    return group === SECTIONS ? closestCenter(scoped) : pointerWithin(scoped)
  }

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const group = groupOf(active)
    drag.current = {
      keyboard: activatorEvent instanceof KeyboardEvent,
      target: null,
      start: keysOf(group).indexOf(String(active.id)),
    }
    onStart()
    if (group && group !== SECTIONS) {
      setActiveBlock(rawId(active.id))
      onBlockStart(group)
    }
  }
  const onDragOver = ({ active, over }: DragOverEvent) => {
    const group = groupOf(active)
    if (!over || over.id === active.id || group === SECTIONS || groupOf(over) !== group) return
    onBlockOver(group as string, rawId(active.id), rawId(over.id))
  }
  const finish = () => {
    drag.current.keyboard = false
    setActiveBlock(null)
  }
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const group = groupOf(active)
    finish()
    if (group !== SECTIONS) {
      onBlockEnd(group as string)
      return
    }
    if (!over || over.id === active.id) return
    const keys = keysOf(SECTIONS)
    onSectionMove(keys.indexOf(String(active.id)), keys.indexOf(String(over.id)))
  }
  const onDragCancel = () => {
    finish()
    onBlockCancel()
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `${titleOf(active.id)} взят, ${positionOf(active, active.id)}. Стрелки — переместить, пробел или Enter — положить, Escape — отменить.`,
    onDragOver: ({ active, over }) => {
      if (!over) return undefined
      // Объявление приходит до пересчёта порядка: место блока = место того, над кем он.
      if (groupOf(active) !== SECTIONS && over.id === active.id) return undefined
      return `${titleOf(active.id)}: ${positionOf(active, over.id)}.`
    },
    onDragEnd: ({ active, over }) => {
      const sections = groupOf(active) === SECTIONS
      const keys = keysOf(groupOf(active))
      const index = sections
        ? keys.indexOf(String(over?.id ?? active.id))
        : keys.indexOf(String(active.id))
      const at = `позиции ${index + 1} из ${keys.length}`
      return index === drag.current.start || (sections && !over)
        ? `${titleOf(active.id)} оставлен на ${at}.`
        : `${titleOf(active.id)} перемещён на ${at}.`
    },
    onDragCancel: ({ active }) =>
      `Перемещение отменено. ${titleOf(active.id)} возвращён на позицию ${drag.current.start + 1}.`,
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={{ announcements, screenReaderInstructions: { draggable: INSTRUCTIONS } }}
    >
      <SortableContext
        items={sections.map((s) => sectionKey(s.id))}
        strategy={verticalListSortingStrategy}
      >
        {children}
      </SortableContext>
      <DragOverlay dropAnimation={motion ? { duration: MOTION_BASE_MS } : null}>
        {activeBlock ? (
          <MotionContext.Provider value={false}>
            <BlockContext.Provider value={OVERLAY_ITEM}>
              <div className={styles.overlay} aria-hidden="true" data-testid="home-overlay">
                {overlay(activeBlock)}
              </div>
            </BlockContext.Provider>
          </MotionContext.Provider>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}

/** Блоки секции в текущем порядке (во время перетаскивания — предпросмотр). */
export function SortableBlocks({ ids, children }: { ids: string[]; children: ReactNode }) {
  return (
    <SortableContext items={ids.map(blockKey)} strategy={noShift}>
      {children}
    </SortableContext>
  )
}

function useItem(key: string, group: string, title: string, label: string): SortableItem {
  const motion = useContext(MotionContext)
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: key,
    data: { group } satisfies ItemData,
    transition: motion ? SHIFT : null,
    attributes: { roleDescription: `перемещаемый ${label}` },
  })
  // aria-pressed у ручки не нужен: состояние сообщает live-регион.
  const { 'aria-pressed': _pressed, ...handleAttributes } = attributes
  void _pressed
  const handle = (
    <button
      type="button"
      ref={setActivatorNodeRef}
      className={styles.handle}
      {...handleAttributes}
      {...(listeners as HTMLAttributes<HTMLButtonElement>)}
      aria-label={`Переместить ${label} «${title}»`}
      data-testid="home-handle"
    >
      <IconGrip />
    </button>
  )
  return {
    attach: setNodeRef,
    style: {
      transform: CSS.Translate.toString(transform),
      transition: motion ? transition : undefined,
    },
    dragging: isDragging,
    handle,
  }
}

/** Блок секции: узел перестановки, ширина и ручка — карточке блока через контекст. */
export function SortableBlock({
  id,
  section,
  title,
  span,
  children,
}: {
  id: string
  section: string
  title: string
  /** Ширина в колонках сетки секции (раскладка строк без пустых ячеек) */
  span: number
  children: ReactNode
}) {
  const item = useItem(blockKey(id), section, title, 'блок')
  const { attach, dragging, handle } = item
  const { transform, transition } = item.style
  const value = useMemo<SortableItem>(
    () => ({
      attach,
      dragging,
      handle,
      style: { transform, transition, gridColumn: `span ${span}` },
    }),
    [attach, dragging, handle, transform, transition, span],
  )
  return <BlockContext.Provider value={value}>{children}</BlockContext.Provider>
}

/** Копия карточки под указателем: без узла перестановки, ручка — декоративная. */
const OVERLAY_ITEM: SortableItem = {
  attach: () => {},
  dragging: false,
  overlay: true,
  style: { height: '100%' } satisfies CSSProperties,
  handle: (
    <span className={styles.handle} aria-hidden="true">
      <IconGrip />
    </span>
  ),
}

/** Секция главной: заголовок с ручкой перестановки, внутри — сетка блоков. */
export function SortableSection({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: ReactNode
}) {
  return (
    <SectionContext.Provider value={useItem(sectionKey(id), SECTIONS, title, 'раздел')}>
      <SectionView id={id} title={title}>
        {children}
      </SectionView>
    </SectionContext.Provider>
  )
}

const SectionContext = createContext<SortableItem | null>(null)

function SectionView({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const item = useContext(SectionContext)
  const titleId = useId()
  return (
    <section
      ref={item?.attach}
      style={item?.style}
      className={cx(styles.section, item?.dragging && styles.dragging)}
      aria-labelledby={titleId}
      data-section={id}
    >
      <header className={styles.sectionHead}>
        <h3 id={titleId} className={cx('label', styles.sectionTitle)}>
          {title}
        </h3>
        {item?.handle}
      </header>
      {children}
    </section>
  )
}

/** Ручка перетаскивания: шесть точек. */
function IconGrip() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
      <circle cx="6.5" cy="4.5" r="1.25" />
      <circle cx="11.5" cy="4.5" r="1.25" />
      <circle cx="6.5" cy="9" r="1.25" />
      <circle cx="11.5" cy="9" r="1.25" />
      <circle cx="6.5" cy="13.5" r="1.25" />
      <circle cx="11.5" cy="13.5" r="1.25" />
    </svg>
  )
}
