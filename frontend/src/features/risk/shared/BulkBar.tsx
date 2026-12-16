import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import riskStyles from '../matrix/Risk.module.css'
import styles from './Mobile.module.css'

/**
 * Панель массовых действий с выбранными строками. ≥ 768 — полоса над таблицей; < 768 —
 * закреплена внизу экрана, под ней в потоке — отступ высотой панели (контент не прячется).
 */
export function BulkBar({ label, children }: { label: string; children: ReactNode }) {
  const phone = usePhoneLayout()
  const bar = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const node = bar.current
    if (!phone || !node) return
    setHeight(node.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [phone])
  return (
    <>
      <div
        ref={bar}
        className={phone ? styles.bulkFixed : riskStyles.bulkBar}
        role="region"
        aria-label={label}
      >
        {children}
      </div>
      {phone ? <div className={styles.bulkSpacer} style={{ height }} aria-hidden="true" /> : null}
    </>
  )
}
