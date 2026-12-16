import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import styles from './Toast.module.css'

/**
 * Ссылка в уведомлении («Задания»). Провайдер стоит вне роутера, поэтому переход выполняет
 * вызывающий (`onNavigate` — navigate роутера); `href` — для открытия в новой вкладке.
 */
export interface ToastLink {
  label: string
  href: string
  onNavigate: () => void
}

interface ToastItem {
  id: number
  text: string
  link?: ToastLink
}

interface ToastApi {
  show: (text: string, link?: ToastLink) => void
}

const ToastContext = createContext<ToastApi | null>(null)

const TOAST_LIFETIME_MS = 5000

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const show = useCallback((text: string, link?: ToastLink) => {
    const id = Date.now() + Math.random()
    setItems((current) => [...current, { id, text, link }])
    window.setTimeout(
      () => setItems((current) => current.filter((item) => item.id !== id)),
      TOAST_LIFETIME_MS,
    )
  }, [])

  const api = useMemo(() => ({ show }), [show])

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className={styles.stack} role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={styles.toast}>
            {item.text}
            {item.link ? <ToastAnchor link={item.link} /> : null}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function ToastAnchor({ link }: { link: ToastLink }) {
  return (
    <a
      className={styles.link}
      href={link.href}
      onClick={(event) => {
        // Ctrl/Cmd/Shift и средняя кнопка — новая вкладка или окно, как у обычной ссылки.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        link.onNavigate()
      }}
    >
      {link.label}
    </a>
  )
}

/** Уведомления, если провайдер есть (общие компоненты вне приложения — без уведомлений). */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalToast(): ToastApi | null {
  return useContext(ToastContext)
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast нужно вызывать внутри ToastProvider')
  return api
}
