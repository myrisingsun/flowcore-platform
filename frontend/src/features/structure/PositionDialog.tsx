import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { errorText } from '../../api/reference'
import { Button, Modal, Tabs } from '../../components'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { useContourPath } from '../contour/useContour'
import { PositionControlPoints, ProcessRoleGroups } from './PositionProfile'
import { PositionRisks } from './PositionRisks'
import { PositionSubordination } from './PositionSubordination'
import { usePositionRisksVisible, type PositionTarget } from './positionModel'
import styles from './Structure.module.css'
import { usePositionCards } from './usePositionCards'

export type { PositionTarget } from './positionModel'

type DialogTab = 'processes' | 'risks'

const TABS = [
  { id: 'processes', label: 'Процессы' },
  { id: 'risks', label: 'Риски' },
]

/**
 * Окно должности: подчинение, процессы с ролями, контрольные точки (спринт 38) и риски;
 * переход в карточку должности.
 */
export function PositionDialog({
  target,
  onClose,
}: {
  target: PositionTarget | null
  onClose: () => void
}) {
  if (!target || target.keys.length === 0) return null
  return <DialogView key={target.keys.join('\n')} target={target} onClose={onClose} />
}

function DialogView({ target, onClose }: { target: PositionTarget; onClose: () => void }) {
  const path = useContourPath()
  const risksVisible = usePositionRisksVisible()
  const [tab, setTab] = useState<DialogTab>('processes')
  const {
    positions,
    processes: loadedProcesses,
    controlPoints,
    loading,
    error,
  } = usePositionCards(target.keys)
  const first = positions[0]
  const title = target.name ?? first?.name ?? 'Должность'
  const place =
    target.place ?? (first ? [first.department, first.block].filter(Boolean).join(' · ') : '')
  const active: DialogTab = risksVisible ? tab : 'processes'

  const merged = loadedProcesses ?? []
  let processes: ReactNode
  if (error)
    processes = (
      <p role="alert" className={styles.error}>
        {errorText(error)}
      </p>
    )
  else if (loading)
    processes = (
      <p role="status" className={styles.meta}>
        Загрузка…
      </p>
    )
  else
    processes = (
      <>
        {merged.length === 0 ? (
          <p className={styles.empty}>Должность не указана ни в одном процессе</p>
        ) : (
          <ProcessRoleGroups processes={merged} onNavigate={onClose} />
        )}
        <PositionControlPoints items={controlPoints ?? []} onNavigate={onClose} />
      </>
    )

  const actions = (
    <>
      <Link
        className={cx(buttonStyles.button, buttonStyles.secondary)}
        to={path(`/structure?position=${encodeURIComponent(target.keys[0])}`)}
        onClick={onClose}
      >
        Открыть карточку должности
      </Link>
      {/* подсветка схемы по процессам должности — у должности есть хотя бы один процесс (роль в
          карточке процесса или по функциональной матрице): в адрес уходят только ключи
          должности — все, как в этом окне */}
      {merged.length > 0 ? (
        <Link
          className={cx(buttonStyles.button, buttonStyles.secondary)}
          to={path(
            `/process-model?${target.keys.map((key) => `owner=${encodeURIComponent(key)}`).join('&')}`,
          )}
          onClick={onClose}
        >
          Показать на модели
        </Link>
      ) : null}
      <Button variant="text" onClick={onClose}>
        Закрыть
      </Button>
    </>
  )

  return (
    <Modal open wide title={title} onClose={onClose} actions={actions}>
      <div className={styles.dialogStack}>
        {place ? <p className={styles.meta}>{place}</p> : null}
        <PositionSubordination keys={target.keys} />
        {risksVisible ? (
          <Tabs
            label="Разделы окна должности"
            items={TABS}
            value={active}
            onChange={(id) => setTab(id as DialogTab)}
          />
        ) : (
          <span className="label">Процессы</span>
        )}
        {active === 'processes' ? (
          processes
        ) : (
          <PositionRisks keys={target.keys} onNavigate={onClose} />
        )}
      </div>
    </Modal>
  )
}

/**
 * Кнопка-ссылка, открывающая окно должности по ключу (карточка процесса, справочники).
 * `children` — подпись (например, «Должность — Фамилия И.О.»); в окно уходит только ключ.
 */
export function PositionLink({
  positionKey,
  positionKeys,
  name,
  place,
  children,
  className,
}: {
  positionKey: string
  /** все ключи слитой должности (пустой блок + «Руководство департамента»); по умолчанию — [positionKey] */
  positionKeys?: string[]
  name?: string
  place?: string
  children: ReactNode
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={cx(styles.linkButton, className)}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {children}
      </button>
      <PositionDialog
        target={open ? { keys: positionKeys ?? [positionKey], name, place } : null}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
