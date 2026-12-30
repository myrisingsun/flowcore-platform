import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Button } from './Button'
import styles from './ControlPanel.module.css'
import { PanelContext, focusPanelToggle } from './panelContext'

/** Положение панелей — одно на весь сервис (ADR-50); в хранилище — только `0` / `1`. */
const HIDDEN_KEY = 'headcount.panel.hidden'

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

function writeHidden(value: boolean) {
  try {
    window.localStorage.setItem(HIDDEN_KEY, value ? '1' : '0')
  } catch {
    // Хранилище недоступно — выбор действует до перезагрузки.
  }
}

/** Общее положение панелей и их счётчик: кнопка верхней полосы видна, пока панель есть. */
export function ControlPanelProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(readHidden)
  const [count, setCount] = useState(0)
  const register = useCallback(() => {
    setCount((n) => n + 1)
    return () => setCount((n) => n - 1)
  }, [])
  const setPanelHidden = useCallback((next: boolean) => {
    setHidden(next)
    writeHidden(next)
  }, [])
  const value = useMemo(
    () => ({ hidden, present: count > 0, setHidden: setPanelHidden, register }),
    [hidden, count, setPanelHidden, register],
  )
  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>
}

export interface ControlPanelProps {
  /** Сколько фильтров отбирает содержимое; поиск — один фильтр, настройки вида не считаются */
  active: number
  /** «Сбросить фильтры» в строке — там, где у страницы уже есть такой сброс */
  onReset?: () => void
  /** Без панели странице нечего показать («Выберите запросы») — строка вместо числа фильтров */
  hint?: string
  /** Сколько строк отобрано — рядом с числом фильтров: счётчик из панели не теряется */
  found?: string
  /** Панели нет на экране, хотя она смонтирована (дерево под открытой карточкой) */
  absent?: boolean
  /** Пусто — панель ещё загружается: место в верхней полосе за ней уже есть */
  children?: ReactNode
}

/**
 * Поиск, фильтры и настройки страницы, которые убирает «Скрыть панель» (ADR-50). Скрытое остаётся
 * смонтированным: введённое сохраняется, с клавиатуры недоступно. Обёртка в раскладке не участвует.
 */
export function ControlPanel({
  active,
  onReset,
  hint,
  found,
  absent = false,
  children,
}: ControlPanelProps) {
  const { hidden, setHidden, register } = useContext(PanelContext)
  useLayoutEffect(() => (absent ? undefined : register()), [absent, register])
  const text =
    active > 0 ? [`Включено фильтров: ${active}`, found].filter(Boolean).join(' · ') : hint
  // строка исчезает вместе с кнопкой: фокус — на такую же кнопку верхней полосы
  const leave = (action: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
    focusPanelToggle(event.currentTarget.ownerDocument)
    action()
  }
  return (
    <>
      <div className={styles.body} hidden={hidden}>
        {children}
      </div>
      {hidden && text ? (
        <div className={styles.line} data-panel-line="">
          <span role="status">{text}</span>
          <span className={styles.dot} aria-hidden="true">
            ·
          </span>
          <Button variant="text" className={styles.action} onClick={leave(() => setHidden(false))}>
            Показать панель
          </Button>
          {active > 0 && onReset ? (
            <>
              <span className={styles.dot} aria-hidden="true">
                ·
              </span>
              <Button variant="text" className={styles.action} onClick={leave(onReset)}>
                Сбросить фильтры
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
