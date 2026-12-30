import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ControlPanelProvider, Sidebar, TopBar, usePanelState } from '../components'
import { SidebarDrawer } from '../components/Sidebar'
import { useLogout, useMe } from '../features/auth/useAuth'
import { refreshBranding, useBranding } from '../features/branding/useBranding'
import { useContour } from '../features/contour/useContour'
import { ChangePasswordDialog } from '../features/auth/ChangePasswordDialog'
import { useCanEdit, useIsServiceAdmin } from '../features/useCanEdit'
import { ROLE_LABELS } from '../api/auth'
import { CALC_ENABLED, RISK_ENABLED, type ContourCode } from '../api/contour'
import { HeaderBell } from '../features/jobs/HeaderBell'
import { useServiceNames } from '../features/settings/useServiceNames'
import { useBreakpoint } from '../hooks/useBreakpoint'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { atLeast } from '../styles/breakpoints'
import styles from './AppLayout.module.css'

const PAGE_TITLES: Array<[string, string]> = [
  ['/guide', 'Начало работы'],
  ['/requests/new', 'Новый запрос'],
  ['/compare', 'Сравнение'],
  ['/versions', 'Результат расчёта'],
  ['/requests', 'Запросы'],
  ['/structure', 'Функциональная структура'],
  ['/orgchart', 'Органиграмма'],
  ['/legal', 'Юридические должности'],
  ['/drivers', 'Драйверы'],
  ['/imports', 'Загрузки'],
  ['/jobs', 'Задания'],
  ['/audit', 'Журнал изменений'],
  ['/settings', 'Настройки сервиса'],
  ['/users', 'Пользователи'],
  ['/process-model', 'Процессная модель'],
  ['/raci', 'Матрица RACI'],
  ['/process-dictionaries', 'Справочники процессов'],
  ['/processes', 'Карта процессов'],
  ['/process-owners', 'Владельцы процессов'],
  ['/maturity', 'Зрелость процессов'],
  ['/it-systems', 'ИТ-системы'],
  ['/it-maturity', 'ИТ-зрелость'],
  ['/methodology', 'Методология рисков'],
  ['/risks', 'Реестр рисков'],
  ['/risk-exports', 'Выгрузка и загрузка рисков'],
  ['/committee', 'Комитет по рискам'],
  ['/checklist', 'Объектовый чек-лист'],
  ['/grade-rules', 'Правила грейдов'],
  ['/flags', 'Флаги качества'],
  ['/questions', 'Вопросы калибровки'],
  ['/linking', 'Досопоставление'],
  ['/risk-references', 'Справочники'],
  ['/risk-processes', 'Риски по процессам'],
  ['/risk-slices', 'Срезы по подразделениям'],
  ['/risk-analytics', 'Аналитика рисков'],
  ['/risk-actions', 'Реестр исполнения'],
  ['/risk-unassigned', 'Неназначенные мероприятия'],
  ['/my-tasks', 'Мои задачи'],
  ['/risk-notifications', 'Уведомления'],
]

/** Разделы модуля рисков (ADR-09): в контуре без модуля — главная. */
const RISK_SECTIONS = [
  'methodology',
  'risks',
  'committee',
  'checklist',
  'grade-rules',
  'flags',
  'questions',
  'risk-exports',
  'linking',
  'risk-references',
  'risk-processes',
  'risk-slices',
  'risk-analytics',
  'risk-actions',
  'risk-unassigned',
  'my-tasks',
  'risk-notifications',
]

function titleFor(pathname: string, fallback: string): string {
  if (pathname === '/' || pathname === '') return 'Главная'
  if (pathname.endsWith('/result')) return 'Результат расчёта'
  if (pathname.endsWith('/edit')) return 'Запрос'
  return PAGE_TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? fallback
}

/**
 * Тот же раздел в другом контуре. Идентификаторы и параметры адреса относятся к данным
 * прежнего контура и отбрасываются; раздела нет в целевом контуре (расчёт без методики,
 * риски без модуля рисков) — главная контура.
 */
function sectionIn(target: ContourCode, section: string): string {
  const first = section.split('/')[1] ?? ''
  const home = `/${target}`
  if (!first) return home
  const calcOnly = first === 'drivers' || first === 'compare' || section === '/requests/new'
  if (calcOnly && !CALC_ENABLED[target]) return home
  if (section === '/requests/new') return `/${target}${section}`
  if (first === 'versions') return `/${target}/requests`
  if (RISK_SECTIONS.includes(first) && !RISK_ENABLED[target]) return home
  return `/${target}/${first}`
}

/** Свёрнутое (иконочное) меню на десктопе — только UI-предпочтение. */
const COMPACT_KEY = 'headcount.nav.compact'

function readCompact(): boolean {
  try {
    return window.localStorage.getItem(COMPACT_KEY) === '1'
  } catch {
    return false
  }
}

function writeCompact(value: boolean) {
  try {
    window.localStorage.setItem(COMPACT_KEY, value ? '1' : '0')
  } catch {
    // Хранилище недоступно — выбор действует до перезагрузки.
  }
}

const DRAWER_ID = 'main-menu-drawer'

export function AppLayout() {
  return (
    <ControlPanelProvider>
      <Layout />
    </ControlPanelProvider>
  )
}

function Layout() {
  const { data: user } = useMe()
  const logout = useLogout()
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const contour = useContour()
  const branding = useBranding(contour.code)
  const queryClient = useQueryClient()
  const breakpoint = useBreakpoint()
  const panel = usePanelState()
  const [compact, setCompact] = useState(readCompact)
  const canEdit = useCanEdit()
  const isServiceAdmin = useIsServiceAdmin()
  const [passwordOpen, setPasswordOpen] = useState(false)
  const { serviceName } = useServiceNames()
  // Организация контура, а если не задана — название сервиса.
  const serviceLabel = contour.orgName ?? serviceName
  // Путь раздела без префикса контура: '/developer/requests/7/result' → '/requests/7/result'.
  const section = pathname.slice(contour.code.length + 1) || '/'
  const pageTitle = titleFor(section, serviceName)
  useDocumentTitle(`${pageTitle} · ${serviceLabel}`)

  // Выдвижное меню открыто для конкретного адреса: любой переход его закрывает.
  const location = pathname + hash
  const [drawerAt, setDrawerAt] = useState<string | null>(null)
  const closeDrawer = useCallback(() => setDrawerAt(null), [])

  // Появление контента при смене маршрута: чередование двух одинаковых анимаций
  // перезапускает её без пересоздания страницы (локальное состояние раздела сохраняется).
  const [enter, setEnter] = useState({ path: pathname, odd: false })
  if (enter.path !== pathname) setEnter({ path: pathname, odd: !enter.odd })

  if (!user) return null

  const phone = !atLeast(breakpoint, 'md')
  const desktop = atLeast(breakpoint, 'lg')
  const drawerOpen = !desktop && drawerAt === location

  const switchItems = user.contours.map((item) => ({
    id: item.code,
    label: item.short_name,
  }))
  const onLogoError = () => void refreshBranding(queryClient, contour.code)
  const onLogout = () => logout.mutate(undefined, { onSettled: () => navigate('/login') })
  const base = `/${contour.code}`
  const menuProps = {
    base,
    calcEnabled: contour.calcEnabled,
    riskEnabled: contour.riskEnabled,
    canEdit,
    isServiceAdmin,
  }

  return (
    <div className={styles.shell}>
      <TopBar
        title={pageTitle}
        serviceLabel={serviceLabel}
        contourName={contour.name}
        contours={switchItems.length > 1 ? switchItems : undefined}
        contour={contour.code}
        onContourChange={(code) => navigate(sectionIn(code as ContourCode, section))}
        userName={user.full_name || user.login}
        userRole={contour.role ? ROLE_LABELS[contour.role] : ''}
        onLogout={onLogout}
        onChangePassword={() => setPasswordOpen(true)}
        homeHref={base}
        logoSrc={branding.src}
        logoPending={branding.isLoading}
        onLogoError={onLogoError}
        compact={phone}
        panelHidden={panel.present ? panel.hidden : undefined}
        onPanelHidden={panel.setHidden}
        onMenuClick={phone ? () => setDrawerAt(location) : undefined}
        menuOpen={drawerOpen}
        menuId={DRAWER_ID}
        extra={
          // Общий колокольчик (спринт 29): задания очереди — любая роль контура (гость — только
          // чтение), лента рисков (FR-A-09) — в контуре с модулем рисков (ADR-22). Смена контура
          // пересоздаёт колокольчик.
          <HeaderBell key={contour.code} risk={contour.riskEnabled} />
        }
      />
      <div className={styles.body}>
        {phone ? null : (
          // Смена контура пересоздаёт меню: свёрнутые разделы читаются для нового контура.
          <Sidebar
            key={contour.code}
            {...menuProps}
            mode={desktop && !compact ? 'full' : 'icons'}
            onToggleMode={() => {
              if (!desktop) {
                setDrawerAt(location)
                return
              }
              setCompact(!compact)
              writeCompact(!compact)
            }}
          />
        )}
        <SidebarDrawer
          open={drawerOpen}
          onClose={closeDrawer}
          id={DRAWER_ID}
          serviceLabel={serviceLabel}
          contourName={contour.name}
          logoSrc={branding.srcOnDark}
          logoOnPlate={branding.mode === 'custom'}
          onLogoError={onLogoError}
        >
          <Sidebar key={contour.code} {...menuProps} onNavigate={closeDrawer} />
        </SidebarDrawer>
        <main
          className={styles.content}
          // высоты холстов: без панели над ними больше места
          data-panel-hidden={panel.present && panel.hidden ? '' : undefined}
        >
          <div className={enter.odd ? styles.pageOdd : styles.page}>
            {/* Смена контура пересоздаёт раздел: локальное состояние прежнего контура не переносится. */}
            <Outlet key={contour.code} />
          </div>
        </main>
      </div>
      {passwordOpen ? <ChangePasswordDialog onClose={() => setPasswordOpen(false)} /> : null}
    </div>
  )
}
