import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer'
import 'bpmn-js/dist/assets/diagram-js.css'
import 'bpmn-js/dist/assets/bpmn-js.css'
import { useEffect, useRef } from 'react'
import { Button } from '../../../components'
import styles from './Diagram.module.css'

const ZOOM_STEP = 1.2

interface BpmnViewerProps {
  xml: string
  onError: () => void
}

/** Просмотр BPMN-схемы (только чтение): перетаскивание и колесо — из NavigatedViewer. */
export default function BpmnViewer({ xml, onError }: BpmnViewerProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<NavigatedViewer | null>(null)
  const onErrorRef = useRef(onError)
  useEffect(() => {
    onErrorRef.current = onError
  })

  useEffect(() => {
    const container = canvasRef.current
    if (!container) return
    const viewer = new NavigatedViewer({ container })
    viewerRef.current = viewer
    let alive = true
    viewer
      .importXML(xml)
      .then(() => {
        if (alive) viewer.get<{ zoom: (v: string) => void }>('canvas').zoom('fit-viewport')
      })
      .catch(() => {
        if (alive) onErrorRef.current()
      })
    return () => {
      alive = false
      viewerRef.current = null
      viewer.destroy()
    }
  }, [xml])

  function canvas() {
    return viewerRef.current?.get<{ zoom: (v?: number | string) => number }>('canvas')
  }
  function zoomBy(factor: number) {
    const c = canvas()
    if (c) c.zoom(c.zoom() * factor)
  }

  return (
    <div ref={wrapRef} className={styles.viewer}>
      <div ref={canvasRef} className={styles.canvas} />
      <div className={styles.zoomBar} role="group" aria-label="Масштаб схемы">
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Уменьшить"
          title="Уменьшить"
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          −
        </Button>
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Увеличить"
          title="Увеличить"
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          +
        </Button>
        <Button
          variant="secondary"
          className={styles.zoomButton}
          aria-label="Вписать"
          onClick={() => canvas()?.zoom('fit-viewport')}
        >
          Вписать
        </Button>
        {document.fullscreenEnabled && (
          <Button
            variant="secondary"
            className={styles.zoomButton}
            aria-label="На весь экран"
            title="На весь экран"
            onClick={() => {
              // отказ браузера (нет жеста, запрет политикой) — схема остаётся как есть
              if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
              else wrapRef.current?.requestFullscreen().catch(() => {})
            }}
          >
            На весь экран
          </Button>
        )}
      </div>
    </div>
  )
}
