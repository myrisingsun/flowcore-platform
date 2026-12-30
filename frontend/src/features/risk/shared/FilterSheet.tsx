import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { createPortal } from 'react-dom'
import { Button, usePanelState } from '../../../components'
import buttonStyles from '../../../components/Button.module.css'
import { cx } from '../../../components/cx'
import { IconClose } from '../../../components/icons'
import { escapeLayer, useModalLayer } from '../../../components/ModalLayer'
import { FlushContext, type FlushRegistry } from './flushOnApply'
import styles from './Mobile.module.css'

export interface FilterSheetProps<T> {
  /** Активных условий фильтра — в подписи кнопки «Фильтры (N)» */
  count: number
  /** Текущее (применённое) состояние фильтров */
  value: T
  /** «Применить»: черновик становится состоянием экрана (адрес — у вызывающего) */
  onApply: (value: T) => void
  /** Черновик после «Сбросить» (сортировка обычно сохраняется) */
  reset: (draft: T) => T
  /** Контролы фильтров по черновику */
  children: (draft: T, setDraft: Dispatch<SetStateAction<T>>) => ReactNode
  title?: string
}

/**
 * Фильтры на телефоне: кнопка «Фильтры (N)» открывает выдвижную панель снизу (< 480 — на весь
 * экран). Контролы меняют черновик; «Применить» передаёт его наверх, «Сбросить» очищает
 * черновик, закрытие без применения изменения отбрасывает.
 */
export function FilterSheet<T>({
  count,
  value,
  onApply,
  reset,
  children,
  title = 'Фильтры',
}: FilterSheetProps<T>) {
  const [draft, setDraft] = useState<T | null>(null)
  // лист открыт из панели: вместе с ней и закрывается
  const { hidden } = usePanelState()
  const [wasHidden, setWasHidden] = useState(hidden)
  if (hidden !== wasHidden) {
    setWasHidden(hidden)
    setDraft(null)
  }
  const [flushers] = useState<FlushRegistry>(() => new Set())
  // «Применить» в два шага: отложенный ввод (пауза 300 мс) сбрасывается в черновик, и после
  // перерисовки с обновлённым черновиком он передаётся наверх.
  const [applyTick, setApplyTick] = useState(0)
  const handledTick = useRef(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const open = draft !== null
  const close = () => {
    setDraft(null)
    trigger.current?.focus()
  }
  const latest = useRef({ onApply, close })
  useEffect(() => {
    latest.current = { onApply, close }
  })
  useEffect(() => {
    if (applyTick === handledTick.current) return
    handledTick.current = applyTick
    if (draft === null) return
    latest.current.onApply(draft)
    latest.current.close()
  }, [applyTick, draft])
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={cx(buttonStyles.button, buttonStyles.secondary)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setDraft(value)}
      >
        {count > 0 ? `${title} (${count})` : title}
      </button>
      {open ? (
        <Sheet
          title={title}
          onClose={close}
          onReset={() => setDraft((prev) => (prev === null ? prev : reset(prev)))}
          onApply={() => {
            flushers.forEach((flush) => flush())
            setApplyTick((tick) => tick + 1)
          }}
        >
          <FlushContext.Provider value={flushers}>
            {children(draft, setDraft as Dispatch<SetStateAction<T>>)}
          </FlushContext.Provider>
        </Sheet>
      ) : null}
    </>
  )
}

function Sheet({
  title,
  onClose,
  onReset,
  onApply,
  children,
}: {
  title: string
  onClose: () => void
  onReset: () => void
  onApply: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  // Фокус внутри панели по кругу, фон не прокручивается (в том числе в iOS Safari).
  useModalLayer(panel)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Esc при раскрытом мультивыборе закрывает только его.
      if (panel.current?.querySelector('[aria-haspopup="true"][aria-expanded="true"]')) return
      // только верхний слой (стек `ModalLayer`) и одно закрытие на нажатие
      escapeLayer(panel.current, event, () => closeRef.current())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return createPortal(
    <div className={styles.scrim} onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.sheet}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.sheetHead}>
          <h2 id={titleId} className={styles.sheetTitle}>
            {title}
          </h2>
          <button
            type="button"
            className={styles.sheetClose}
            aria-label="Закрыть фильтры"
            onClick={onClose}
          >
            <IconClose />
          </button>
        </div>
        <div className={styles.sheetBody}>{children}</div>
        <div className={styles.sheetActions}>
          <Button variant="secondary" onClick={onReset}>
            Сбросить
          </Button>
          <Button onClick={onApply}>Применить</Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
