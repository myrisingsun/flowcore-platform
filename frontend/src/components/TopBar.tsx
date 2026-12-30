import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button } from './Button'
import { IconHome, IconMenu, IconPanelHide, IconPanelShow } from './icons'
import { Tabs, type TabItem } from './Tabs'
import styles from './TopBar.module.css'
import { cx } from './cx'

export interface TopBarProps {
  title: string
  /** Название организации контура или сервиса — слева от заголовка страницы */
  serviceLabel: string
  /** Название текущего контура — видно всегда */
  contourName: string
  /** Контуры для переключателя; не передаются, если контур у пользователя один */
  contours?: TabItem[]
  contour?: string
  onContourChange?: (code: string) => void
  userName: string
  /** Подпись под именем (роль) */
  userRole: string
  onLogout: () => void
  /** «Сменить пароль» в профиле; не передан — пункта нет */
  onChangePassword?: () => void
  /** Дополнительный блок перед пользователем (например, колокольчик уведомлений) */
  extra?: ReactNode
  /** Адрес главной: логотип ведёт на неё */
  homeHref?: string
  /** Логотип контура (спринт 31); `null` — скрыт: ссылка на главную — значком с подписью */
  logoSrc: string | null
  /** Настройка логотипа ещё загружается — ничего не показываем, чтобы не мелькал стандартный */
  logoPending?: boolean
  /** Изображение не загрузилось (настройку сменили) — оно скрывается, настройку перечитать */
  onLogoError?: () => void
  /** Кнопка-бургер (телефон): открывает выдвижное меню */
  onMenuClick?: () => void
  menuOpen?: boolean
  /** id выдвижного меню — для aria-controls бургера */
  menuId?: string
  /** Телефон: пользователь, роль, контур и выход — в выпадающем меню под аватаром */
  compact?: boolean
  /** Панель страницы скрыта; не передано — у страницы нет панели, кнопки тоже нет (ADR-50) */
  panelHidden?: boolean
  onPanelHidden?: (hidden: boolean) => void
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

export function TopBar({
  title,
  serviceLabel,
  contourName,
  contours,
  contour,
  onContourChange,
  userName,
  userRole,
  onLogout,
  onChangePassword,
  extra,
  homeHref,
  logoSrc,
  logoPending,
  onLogoError,
  onMenuClick,
  menuOpen,
  menuId,
  compact,
  panelHidden,
  onPanelHidden,
}: TopBarProps) {
  const panelLabel = panelHidden ? 'Показать панель' : 'Скрыть панель'
  const switcher =
    contours && contour && onContourChange ? (
      <Tabs label="Контур" items={contours} value={contour} onChange={onContourChange} />
    ) : null
  // Не загрузившееся изображение скрывается до смены адреса — без значка «битой» картинки.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const src = logoSrc && logoSrc !== failedSrc ? logoSrc : null
  const logo = logoPending ? null : src ? (
    <img
      src={src}
      alt="Логотип"
      className={styles.logoImg}
      onError={() => {
        setFailedSrc(src)
        onLogoError?.()
      }}
    />
  ) : homeHref ? (
    <IconHome />
  ) : null

  return (
    <header className={cx(styles.topbar, compact && styles.compact)}>
      {onMenuClick ? (
        <button
          type="button"
          className={styles.menuButton}
          onClick={onMenuClick}
          aria-expanded={menuOpen ?? false}
          aria-controls={menuId}
        >
          <IconMenu />
          <span className="visually-hidden">Открыть меню</span>
        </button>
      ) : null}
      <div className={styles.logo}>
        {homeHref ? (
          <Link to={homeHref} className={styles.logoLink} aria-label="На главную">
            {logo}
          </Link>
        ) : (
          logo
        )}
      </div>
      <div className={styles.title}>
        <div className={styles.service}>
          <span className="label">{serviceLabel}</span>
          <span className={styles.dot} aria-hidden="true" />
        </div>
        <div className={styles.section}>
          <h1 className={styles.heading}>{title}</h1>
          {panelHidden === undefined ? null : (
            <button
              type="button"
              className={styles.panelToggle}
              data-panel-toggle=""
              aria-label={panelLabel}
              title={panelLabel}
              onClick={(event) => {
                // Safari не ставит фокус на нажатую кнопку, а поле скрытой панели его теряет
                event.currentTarget.focus()
                onPanelHidden?.(!panelHidden)
              }}
            >
              {panelHidden ? <IconPanelShow /> : <IconPanelHide />}
            </button>
          )}
        </div>
      </div>
      {compact ? (
        <>
          {/* Контур в компактной шапке — для экранных дикторов; видимо — в меню пользователя. */}
          <span className="visually-hidden" data-testid="contour-name">
            {contourName}
          </span>
          {extra}
          <UserMenu
            userName={userName}
            userRole={userRole}
            contourName={contourName}
            switcher={switcher}
            onLogout={onLogout}
            onChangePassword={onChangePassword}
          />
        </>
      ) : (
        <>
          <div className={cx(styles.contour, switcher && styles.withSwitch)}>
            <div className={styles.contourText}>
              <span className="label">Контур</span>
              <span className={styles.contourName} data-testid="contour-name">
                {contourName}
              </span>
            </div>
            {switcher}
          </div>
          {extra}
          <div className={styles.user}>
            <div className={styles.userText}>
              <span className={styles.userName} title={userName}>
                {userName}
              </span>
              <span className={styles.userRole}>{userRole}</span>
            </div>
            <div className={styles.avatar} aria-hidden="true">
              {initials(userName)}
            </div>
            {onChangePassword ? (
              // На планшете и ноутбуке — короткая подпись «Пароль»: шапка без прокрутки.
              <Button variant="text" aria-label="Сменить пароль" onClick={onChangePassword}>
                <span className={styles.longLabel}>Сменить пароль</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Пароль
                </span>
              </Button>
            ) : null}
            <Button variant="text" onClick={onLogout}>
              Выйти
            </Button>
          </div>
        </>
      )}
    </header>
  )
}

interface UserMenuProps {
  userName: string
  userRole: string
  contourName: string
  switcher: ReactNode
  onLogout: () => void
  onChangePassword?: () => void
}

/** Компактный вид для телефона: аватар-кнопка и выпадающая панель. */
function UserMenu({
  userName,
  userRole,
  contourName,
  switcher,
  onLogout,
  onChangePassword,
}: UserMenuProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    // Фокус — в панель: с клавиатуры следующий Tab ведёт к переключателю и «Выйти».
    panel.current?.focus()
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={root} className={styles.userMenu}>
      <button
        ref={button}
        type="button"
        className={cx(styles.avatar, styles.avatarButton)}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">{initials(userName)}</span>
        <span className="visually-hidden">Профиль и контур</span>
      </button>
      {open ? (
        <div
          ref={panel}
          id={panelId}
          role="group"
          aria-label="Профиль и контур"
          tabIndex={-1}
          className={styles.userPanel}
        >
          <div className={styles.panelUser}>
            <span className={styles.userName}>{userName}</span>
            <span className={styles.userRole}>{userRole}</span>
          </div>
          <div
            className={styles.panelContour}
            onClick={(event) => {
              // Выбор контура уводит на другой адрес — панель закрывается.
              if ((event.target as HTMLElement).closest('[role="tab"]')) setOpen(false)
            }}
          >
            <span className="label">Контур</span>
            <span className={styles.contourName}>{contourName}</span>
            {switcher}
          </div>
          {onChangePassword ? (
            <Button
              variant="text"
              onClick={() => {
                setOpen(false)
                onChangePassword()
              }}
            >
              Сменить пароль
            </Button>
          ) : null}
          <Button variant="text" onClick={onLogout}>
            Выйти
          </Button>
        </div>
      ) : null}
    </div>
  )
}
