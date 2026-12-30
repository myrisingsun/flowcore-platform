import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  IconActions,
  IconAnalytics,
  IconBell,
  IconBranding,
  IconChecklist,
  IconChevron,
  IconClose,
  IconCommittee,
  IconCompare,
  IconDrivers,
  IconExchange,
  IconFlag,
  IconGradeRules,
  IconGuide,
  IconHome,
  IconItMaturity,
  IconItSystems,
  IconJobs,
  IconLegalPositions,
  IconLinking,
  IconLog,
  IconMaturity,
  IconMyTasks,
  IconNew,
  IconOrgchart,
  IconProcessModel,
  IconProcessRisks,
  IconProcesses,
  IconQuestion,
  IconRaci,
  IconReferences,
  IconRequests,
  IconRiskMap,
  IconRiskRegister,
  IconRisks,
  IconSidebar,
  IconSlices,
  IconStructure,
  IconUnassigned,
  IconUploads,
  IconUsers,
} from './icons'
import styles from './Sidebar.module.css'
import { cx } from './cx'

interface NavItem {
  to: string
  label: string
  icon: ReactNode
  end?: boolean
  /** Раздел расчёта: скрыт в контуре без методики */
  calc?: boolean
  /** Якорь внутри раздела: пункт активен только при совпадении якоря */
  hash?: string
  /** Пункт создания («Новый запрос»): администратор и пользователь, не гость (ADR-22) */
  edit?: boolean
  /** Раздел администратора сервиса («Пользователи», ADR-22) */
  serviceAdmin?: boolean
  /** Пункт модуля рисков: только в контуре с модулем (ADR-09) */
  risk?: boolean
}

/** Подгруппа раздела (например, «Риски → Работа»). */
interface NavGroup {
  id: string
  title: string
  items: NavItem[]
}

interface NavSection {
  id: string
  /** Без заголовка — пункт верхнего уровня («Главная») */
  title?: string
  items?: NavItem[]
  groups?: NavGroup[]
  /** Раздел модуля рисков: только в контуре с модулем (ADR-09) */
  risk?: boolean
}

/** Якорь зоны «Матрица рисков v3» на странице «Загрузки». */
export const RISK_IMPORT_HASH = '#risk-matrix'

const NAV_SECTIONS: NavSection[] = [
  {
    id: 'home',
    items: [
      { to: '', label: 'Главная', icon: <IconHome />, end: true },
      { to: '/guide', label: 'Начало работы', icon: <IconGuide /> },
    ],
  },
  {
    id: 'calc',
    title: 'Численность',
    items: [
      { to: '/requests', label: 'Запросы', icon: <IconRequests />, end: true },
      { to: '/requests/new', label: 'Новый запрос', icon: <IconNew />, calc: true, edit: true },
      { to: '/compare', label: 'Сравнение', icon: <IconCompare />, calc: true },
      { to: '/drivers', label: 'Драйверы', icon: <IconDrivers />, calc: true },
    ],
  },
  {
    id: 'org',
    title: 'Организация',
    items: [
      { to: '/structure', label: 'Функциональная структура', icon: <IconStructure /> },
      { to: '/orgchart', label: 'Органиграмма', icon: <IconOrgchart /> },
      {
        to: '/legal',
        label: 'Юридические должности',
        icon: <IconLegalPositions />,
      },
    ],
  },
  {
    id: 'processes',
    title: 'Процессы',
    items: [
      { to: '/processes', label: 'Карта процессов', icon: <IconProcesses /> },
      { to: '/process-owners', label: 'Владельцы процессов', icon: <IconUsers /> },
      { to: '/process-model', label: 'Процессная модель', icon: <IconProcessModel /> },
      { to: '/raci', label: 'Матрица RACI', icon: <IconRaci /> },
      { to: '/maturity', label: 'Зрелость процессов', icon: <IconMaturity /> },
      { to: '/it-maturity', label: 'ИТ-зрелость', icon: <IconItMaturity /> },
      { to: '/it-systems', label: 'ИТ-системы', icon: <IconItSystems /> },
    ],
  },
  {
    id: 'risk',
    title: 'Риски',
    risk: true,
    groups: [
      {
        id: 'risk-work',
        title: 'Работа',
        items: [
          { to: '/risks', label: 'Реестр рисков', icon: <IconRiskRegister /> },
          { to: '/risk-actions', label: 'Реестр исполнения', icon: <IconActions /> },
          {
            to: '/risk-unassigned',
            label: 'Неназначенные',
            icon: <IconUnassigned />,
          },
          { to: '/my-tasks', label: 'Мои задачи', icon: <IconMyTasks /> },
          { to: '/committee', label: 'Комитет', icon: <IconCommittee /> },
          { to: '/risk-notifications', label: 'Уведомления', icon: <IconBell /> },
        ],
      },
      {
        id: 'risk-analysis',
        title: 'Анализ',
        items: [
          { to: '/risk-analytics', label: 'Аналитика', icon: <IconAnalytics /> },
          {
            to: '/risk-processes',
            label: 'Риски по процессам',
            icon: <IconProcessRisks />,
          },
          {
            to: '/risk-slices',
            label: 'Срезы по подразделениям',
            icon: <IconSlices />,
          },
        ],
      },
      {
        id: 'risk-setup',
        title: 'Настройка',
        items: [
          { to: '/methodology', label: 'Методология', icon: <IconRiskMap /> },
          { to: '/checklist', label: 'Чек-лист', icon: <IconChecklist /> },
          {
            to: '/grade-rules',
            label: 'Правила грейдов',
            icon: <IconGradeRules />,
          },
          { to: '/flags', label: 'Флаги качества', icon: <IconFlag /> },
          { to: '/questions', label: 'Вопросы калибровки', icon: <IconQuestion /> },
          { to: '/linking', label: 'Досопоставление', icon: <IconLinking /> },
          {
            to: '/risk-references',
            label: 'Справочники',
            icon: <IconReferences />,
          },
          {
            to: '/risk-exports',
            label: 'Выгрузка и загрузка',
            icon: <IconExchange />,
          },
        ],
      },
    ],
  },
  {
    id: 'admin',
    title: 'Администрирование',
    items: [
      { to: '/imports', label: 'Загрузки', icon: <IconUploads /> },
      { to: '/jobs', label: 'Задания', icon: <IconJobs /> },
      { to: '/process-dictionaries', label: 'Справочники процессов', icon: <IconReferences /> },
      {
        to: '/imports',
        hash: RISK_IMPORT_HASH,
        label: 'Матрица рисков v3',
        icon: <IconRisks />,
        risk: true,
      },
      { to: '/audit', label: 'Журнал изменений', icon: <IconLog /> },
      { to: '/settings', label: 'Настройки сервиса', icon: <IconBranding />, serviceAdmin: true },
      { to: '/users', label: 'Пользователи', icon: <IconUsers />, serviceAdmin: true },
    ],
  },
]

export type SidebarMode = 'full' | 'icons'

export interface SidebarProps {
  /** Префикс адресов текущего контура, например '/developer' */
  base: string
  calcEnabled: boolean
  riskEnabled: boolean
  /** Администратор или пользователь в текущем контуре: виден «Новый запрос» (ADR-22) */
  canEdit: boolean
  /** Администратор сервиса: виден раздел «Пользователи» */
  isServiceAdmin: boolean
  /** Полное меню или только иконки (планшет, свёрнутое меню на десктопе) */
  mode?: SidebarMode
  /** Кнопка внизу меню: «Свернуть меню» в полном режиме, «Развернуть меню» в иконочном */
  onToggleMode?: () => void
  /** Переход по пункту меню (закрывает выдвижное меню) */
  onNavigate?: () => void
  id?: string
  className?: string
}

interface VisibleGroup {
  id: string
  title: string
  items: NavItem[]
}

interface VisibleSection {
  id: string
  title?: string
  items: NavItem[]
  groups: VisibleGroup[]
}

/** Разделы и пункты, доступные в контуре и роли; пустые разделы и подгруппы не показываются. */
function visibleSections(
  calcEnabled: boolean,
  riskEnabled: boolean,
  canEdit: boolean,
  isServiceAdmin: boolean,
): VisibleSection[] {
  const allowed = (item: NavItem) =>
    (calcEnabled || !item.calc) &&
    (canEdit || !item.edit) &&
    (isServiceAdmin || !item.serviceAdmin) &&
    (riskEnabled || !item.risk)
  return NAV_SECTIONS.filter((section) => riskEnabled || !section.risk)
    .map((section) => ({
      id: section.id,
      title: section.title,
      items: (section.items ?? []).filter(allowed),
      groups: (section.groups ?? [])
        .map((group) => ({ ...group, items: group.items.filter(allowed) }))
        .filter((group) => group.items.length > 0),
    }))
    .filter((section) => section.items.length > 0 || section.groups.length > 0)
}

/** Пункты меню контура и роли списком: адрес (с якорем) и название — страница «Начало работы». */
// eslint-disable-next-line react-refresh/only-export-components
export function navItems(
  calcEnabled: boolean,
  riskEnabled: boolean,
  canEdit: boolean,
  isServiceAdmin: boolean,
): { to: string; label: string }[] {
  return visibleSections(calcEnabled, riskEnabled, canEdit, isServiceAdmin)
    .flatMap((section) => [...section.items, ...section.groups.flatMap((group) => group.items)])
    .map((item) => ({ to: item.to + (item.hash ?? ''), label: item.label }))
}

/** Пункты с якорем: на их адресе одноимённый пункт без якоря («Загрузки») не активен. */
const HASH_ITEMS = NAV_SECTIONS.flatMap((section) => [
  ...(section.items ?? []),
  ...(section.groups ?? []).flatMap((group) => group.items),
]).filter((item) => item.hash)

function isItemActive(item: NavItem, base: string, pathname: string, hash: string): boolean {
  const target = `${base}${item.to}`
  const pathMatches = item.end
    ? pathname === target || pathname === `${target}/`
    : pathname === target || pathname.startsWith(`${target}/`)
  if (!pathMatches) return false
  if (item.hash) return hash === item.hash
  return !HASH_ITEMS.some((other) => other.to === item.to && other.hash === hash)
}

/** Разделы и подгруппы, в которых находится текущая страница. */
function activeKeys(sections: VisibleSection[], base: string, pathname: string, hash: string) {
  const keys = new Set<string>()
  for (const section of sections) {
    if (section.items.some((item) => isItemActive(item, base, pathname, hash))) keys.add(section.id)
    for (const group of section.groups)
      if (group.items.some((item) => isItemActive(item, base, pathname, hash))) {
        keys.add(section.id)
        keys.add(group.id)
      }
  }
  return keys
}

/** Свёрнутые разделы меню — только UI-предпочтение по контуру, без данных. */
const storageKey = (base: string) => `headcount.nav.collapsed${base.replace('/', '.')}`

function readCollapsed(base: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(base))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function writeCollapsed(base: string, collapsed: Set<string>) {
  try {
    window.localStorage.setItem(storageKey(base), JSON.stringify([...collapsed]))
  } catch {
    // Хранилище недоступно (приватный режим) — предпочтение не запоминается.
  }
}

const withoutKeys = (set: Set<string>, keys: Set<string>) => {
  if (![...keys].some((key) => set.has(key))) return set
  return new Set([...set].filter((key) => !keys.has(key)))
}

interface Tooltip {
  label: string
  /** Пункт, к которому привязана подсказка: позиция пересчитывается при прокрутке меню */
  anchor: HTMLElement
  top: number
  left: number
}

const placeTip = (label: string, anchor: HTMLElement): Tooltip => {
  const rect = anchor.getBoundingClientRect()
  return { label, anchor, top: rect.top + rect.height / 2, left: rect.right }
}

export function Sidebar({
  base,
  calcEnabled,
  riskEnabled,
  canEdit,
  isServiceAdmin,
  mode = 'full',
  onToggleMode,
  onNavigate,
  id,
  className,
}: SidebarProps) {
  const { pathname, hash } = useLocation()
  const uid = useId()
  const sections = visibleSections(calcEnabled, riskEnabled, canEdit, isServiceAdmin)
  const active = activeKeys(sections, base, pathname, hash)
  const location = pathname + hash

  // Раздел и подгруппа текущей страницы раскрываются автоматически (при загрузке и переходе).
  const [collapsed, setCollapsed] = useState(() => withoutKeys(readCollapsed(base), active))
  const [seenLocation, setSeenLocation] = useState(location)
  if (seenLocation !== location) {
    setSeenLocation(location)
    setCollapsed(withoutKeys(collapsed, active))
  }

  const [tooltip, setTooltip] = useState<Tooltip | null>(null)
  const icons = mode === 'icons'
  const navRef = useRef<HTMLElement>(null)
  const tipOpen = tooltip !== null

  // Пока подсказка открыта, она следует за пунктом при прокрутке меню.
  useEffect(() => {
    const nav = navRef.current
    if (!tipOpen || !nav) return
    const onScroll = () =>
      setTooltip((current) => (current ? placeTip(current.label, current.anchor) : current))
    nav.addEventListener('scroll', onScroll, { passive: true })
    return () => nav.removeEventListener('scroll', onScroll)
  }, [tipOpen])

  const toggle = (key: string) => {
    const next = new Set(collapsed)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setCollapsed(next)
    writeCollapsed(base, next)
  }

  const showTip = (label: string) => (event: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    if (!icons) return
    setTooltip(placeTip(label, event.currentTarget))
  }
  const hideTip = () => setTooltip(null)

  // aria-current и подсветка — по одному правилу isItemActive (с учётом якоря).
  const renderItem = (item: NavItem) => {
    const current = isItemActive(item, base, pathname, hash)
    return (
      <Link
        key={item.to + (item.hash ?? '')}
        to={`${base}${item.to}${item.hash ?? ''}`}
        aria-current={current ? 'page' : undefined}
        className={cx(styles.item, current && styles.active)}
        onClick={() => {
          hideTip()
          onNavigate?.()
        }}
        onMouseEnter={showTip(item.label)}
        onMouseLeave={hideTip}
        onFocus={showTip(item.label)}
        onBlur={hideTip}
      >
        {item.icon}
        <span className={cx(styles.itemLabel, icons && 'visually-hidden')}>{item.label}</span>
      </Link>
    )
  }

  const renderCollapsible = (
    key: string,
    title: string,
    level: 'section' | 'group',
    content: ReactNode,
  ) => {
    const open = !collapsed.has(key)
    const panelId = `${uid}-${key}`
    return (
      <div key={key} className={level === 'section' ? styles.group : styles.subgroup}>
        <button
          type="button"
          className={level === 'section' ? styles.sectionToggle : styles.groupToggle}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => toggle(key)}
        >
          <span className={styles.toggleText}>{title}</span>
          <span className={cx(styles.chevron, !open && styles.chevronClosed)}>
            <IconChevron />
          </span>
        </button>
        <div
          id={panelId}
          className={cx(styles.collapse, !open && styles.collapsed)}
          data-collapsed={!open}
        >
          <div className={styles.collapseInner}>{content}</div>
        </div>
      </div>
    )
  }

  return (
    <nav
      ref={navRef}
      id={id}
      className={cx(styles.sidebar, icons && styles.icons, className)}
      aria-label="Основное меню"
    >
      <div className={styles.list}>
        {sections.map((section, index) => {
          if (icons) {
            const all = [...section.items, ...section.groups.flatMap((group) => group.items)]
            return (
              <div
                key={section.id}
                role="group"
                aria-label={section.title ?? 'Главная'}
                className={cx(styles.iconGroup, index > 0 && styles.divided)}
              >
                {all.map(renderItem)}
              </div>
            )
          }
          if (!section.title)
            return (
              <div key={section.id} className={styles.top}>
                {section.items.map(renderItem)}
              </div>
            )
          return renderCollapsible(
            section.id,
            section.title,
            'section',
            <>
              {section.items.map(renderItem)}
              {section.groups.map((group) =>
                renderCollapsible(group.id, group.title, 'group', group.items.map(renderItem)),
              )}
            </>,
          )
        })}
      </div>
      {onToggleMode ? (
        <button
          type="button"
          className={cx(styles.modeToggle, icons && styles.modeToggleIcons)}
          onClick={() => {
            hideTip()
            onToggleMode()
          }}
          onMouseEnter={showTip(icons ? 'Развернуть меню' : 'Свернуть меню')}
          onMouseLeave={hideTip}
          onFocus={showTip(icons ? 'Развернуть меню' : 'Свернуть меню')}
          onBlur={hideTip}
        >
          <span className={styles.modeIcon}>
            <IconSidebar />
          </span>
          <span className={cx(styles.itemLabel, icons && 'visually-hidden')}>
            {icons ? 'Развернуть меню' : 'Свернуть меню'}
          </span>
        </button>
      ) : null}
      {icons && tooltip ? (
        <span
          role="tooltip"
          className={styles.tooltip}
          style={{ top: tooltip.top, left: tooltip.left }}
        >
          {tooltip.label}
        </span>
      ) : null}
    </nav>
  )
}

export interface SidebarDrawerProps {
  open: boolean
  onClose: () => void
  /** id панели — для aria-controls кнопки, открывающей меню */
  id: string
  /** Название организации контура или сервиса — в шапке панели */
  serviceLabel: string
  /** Название текущего контура — в шапке панели */
  contourName: string
  /** Логотип на тёмном фоне (спринт 31); `null` — скрыт или ещё загружается: только подпись */
  logoSrc: string | null
  /** Своё изображение — на светлой подложке: оно рассчитано на светлый фон */
  logoOnPlate?: boolean
  /** Изображение не загрузилось (настройку сменили) — оно скрывается, настройку перечитать */
  onLogoError?: () => void
  children: ReactNode
}

const FOCUSABLE = 'a[href], button:not([disabled])'

/**
 * Выдвижное меню (телефон; планшет — «Развернуть меню»): затемнение фона, фокус внутри панели,
 * Esc и клик по фону закрывают, прокрутка страницы под панелью заблокирована.
 */
export function SidebarDrawer({
  open,
  onClose,
  id,
  serviceLabel,
  contourName,
  logoSrc,
  logoOnPlate,
  onLogoError,
  children,
}: SidebarDrawerProps) {
  // Не загрузившееся изображение скрывается до смены адреса — без значка «битой» картинки.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const src = logoSrc && logoSrc !== failedSrc ? logoSrc : null
  const logo = src ? (
    <img
      src={src}
      alt="Логотип"
      className={styles.drawerLogo}
      onError={() => {
        setFailedSrc(src)
        onLogoError?.()
      }}
    />
  ) : null
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panel?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !panel) return
      // Свёрнутые разделы скрыты (visibility: hidden) — их пункты в обход фокуса не участвуют.
      const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (element) => !element.closest('[data-collapsed="true"]'),
      )
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      const current = document.activeElement
      if (event.shiftKey && (current === first || !panel.contains(current))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (current === last || !panel.contains(current))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = overflow
      previous?.focus()
    }
  }, [open])

  if (!open) return null
  return (
    <div className={styles.drawerRoot}>
      <div className={styles.drawerScrim} onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-label="Меню"
        className={styles.drawer}
      >
        <div className={styles.drawerHead}>
          <div className={styles.drawerBrand}>
            {logo && logoOnPlate ? (
              <span className={styles.drawerPlate} data-testid="drawer-logo-plate">
                {logo}
              </span>
            ) : (
              logo
            )}
            <span className={styles.drawerService}>
              {serviceLabel} · {contourName}
            </span>
          </div>
          <button type="button" className={styles.drawerClose} onClick={onClose}>
            <IconClose />
            <span className="visually-hidden">Закрыть меню</span>
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
