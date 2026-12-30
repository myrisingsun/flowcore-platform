import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { errorText, fetchDrivers, fetchTree, QK } from '../../api/reference'
import { Button, Card, ControlPanel } from '../../components'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { atLeast } from '../../styles/breakpoints'
import { useCanEdit } from '../useCanEdit'
import { BulkPanel } from './BulkPanel'
import { PositionCard } from './PositionCard'
import { StructureTree } from './StructureTree'
import styles from './Structure.module.css'

export function StructurePage() {
  const canEdit = useCanEdit()
  const [params, setParams] = useSearchParams()
  const activeKey = params.get('position')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const tree = useQuery({ queryKey: QK.tree, queryFn: fetchTree })
  const drivers = useQuery({ queryKey: QK.drivers, queryFn: fetchDrivers })
  // < 1024 — одна панель: дерево → карточка должности (кнопка «Назад» возвращает к дереву).
  const single = !atLeast(useBreakpoint(), 'lg')
  const showDetails = single && activeKey !== null

  // Карточка открыта кнопкой в дереве (запись истории с отметкой) — «Назад» возвращает по
  // истории; открыта по ссылке — адрес заменяется, лишних записей не остаётся.
  const navigate = useNavigate()
  const location = useLocation()
  const fromTree = (location.state as { fromTree?: boolean } | null)?.fromTree === true
  const returnTo = useRef<string | null>(null)

  const open = (key: string) => {
    setParams({ position: key }, { state: { fromTree: true } })
    if (single) window.scrollTo?.({ top: 0 })
  }
  const back = () => {
    returnTo.current = activeKey
    if (fromTree) navigate(-1)
    else setParams({}, { replace: true })
  }

  // После «Назад» фокус — на кнопку должности, с которой открывали карточку.
  useEffect(() => {
    const key = returnTo.current
    if (showDetails || !key) return
    returnTo.current = null
    const buttons = document.querySelectorAll<HTMLElement>('[data-position-key]')
    Array.from(buttons)
      .find((button) => button.dataset.positionKey === key)
      ?.focus()
  }, [showDetails])

  const bulk =
    canEdit && selected.size > 0 ? (
      <BulkPanel
        keys={[...selected]}
        drivers={drivers.data ?? []}
        onDone={() => setSelected(new Set())}
      />
    ) : null

  return (
    <>
      <div className={styles.head}>
        <span className="label">Справочники</span>
        <h2 className={styles.title}>Функциональная структура</h2>
      </div>
      <div className={single ? styles.single : styles.layout}>
        {/* Дерево остаётся смонтированным: после «Назад» сохраняются раскрытые ветки и поиск */}
        <div className={styles.cardStack} hidden={showDetails}>
          {single ? bulk : null}
          <Card>
            {tree.isLoading ? (
              <>
                <ControlPanel active={0} absent={showDetails} />
                <p className={styles.empty}>Загрузка…</p>
              </>
            ) : null}
            {tree.error ? (
              <p role="alert" className={styles.error}>
                {errorText(tree.error)}
              </p>
            ) : null}
            {tree.data ? (
              <StructureTree
                tree={tree.data}
                selected={selected}
                onSelectedChange={setSelected}
                activeKey={activeKey}
                onOpen={open}
                canEdit={canEdit}
                covered={showDetails}
              />
            ) : null}
          </Card>
        </div>
        {single && !activeKey ? null : (
          <div className={styles.cardStack}>
            {single ? (
              <Button variant="secondary" className={styles.back} onClick={back}>
                ← Назад к структуре
              </Button>
            ) : (
              bulk
            )}
            {activeKey ? (
              <PositionCard
                positionKey={activeKey}
                drivers={drivers.data ?? []}
                canEdit={canEdit}
                focusTitle={single && fromTree}
              />
            ) : (
              <Card>
                <p className={styles.empty}>Выберите должность в дереве, чтобы увидеть карточку.</p>
              </Card>
            )}
          </div>
        )}
      </div>
    </>
  )
}
