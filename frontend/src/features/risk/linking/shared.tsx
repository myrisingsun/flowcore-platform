import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchPositions,
  RLK,
  type RiskPositionRef,
  type RiskZoneCounts,
} from '../../../api/riskLinking'
import { Button, Chip, Input } from '../../../components'
import { ZONE_ORDER, zoneLabel, zoneTone } from '../matrix/model'
import { ErrorLine } from '../matrix/shared'
import { useContourPath } from '../../contour/useContour'
import matrixStyles from '../matrix/Risk.module.css'
import { positionName, positionPlace, type PositionLike } from './model'
import styles from './Linking.module.css'

/** «Назначен» / «Вакансия»: сотрудник не показывается (ФИО — только в органиграмме, ADR-07). */
export function AssignedChip({ assigned }: { assigned: boolean }) {
  return assigned ? <Chip tone="from_fact">Назначен</Chip> : <Chip tone="undefined">Вакансия</Chip>
}

/** Строка должности: название, место в структуре, признак назначения. */
export function PositionLine({ position }: { position: PositionLike }) {
  const place = positionPlace(position)
  return (
    <span className={styles.position}>
      <span>{positionName(position)}</span>
      {place ? <span className={styles.place}>{place}</span> : null}
      {position.in_structure ? null : <Chip tone="undefined">Нет в структуре</Chip>}
      <AssignedChip assigned={position.assigned} />
    </span>
  )
}

/**
 * Поиск должности контура (GET /risk/positions): текст — в состоянии поля и в запросе к API,
 * в адрес страницы не попадает. Клик по результату — выбор.
 */
export function PositionSearch({
  label = 'Найти должность',
  onPick,
  exclude = [],
}: {
  label?: string
  onPick: (position: RiskPositionRef) => void
  exclude?: string[]
}) {
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(draft.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [draft])
  const found = useQuery({
    queryKey: RLK.positions(q),
    queryFn: () => fetchPositions(q),
    enabled: q.length > 0,
    staleTime: 30_000,
  })
  const items = (found.data ?? []).filter((p) => !exclude.includes(p.key))
  return (
    <div className={styles.picker}>
      <Input
        label={label}
        type="search"
        value={draft}
        placeholder="Название должности"
        onChange={(event) => setDraft(event.target.value)}
      />
      <ErrorLine error={found.error} />
      {q && found.data ? (
        items.length === 0 ? (
          <p className={styles.place} role="status">
            Должностей не найдено
          </p>
        ) : (
          <ul className={styles.results} aria-label="Найденные должности">
            {items.map((p) => (
              <li key={p.key}>
                <button
                  type="button"
                  className={styles.result}
                  aria-label={`Выбрать: ${positionName(p)}`}
                  onClick={() => onPick(p)}
                >
                  <PositionLine position={p} />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}

/** Выбранные должности со снятием отметки. */
export function ChosenPositions({
  items,
  onRemove,
  emptyText,
}: {
  items: PositionLike[]
  onRemove: (key: string) => void
  emptyText: string
}) {
  if (items.length === 0) return <p className={styles.place}>{emptyText}</p>
  return (
    <ul className={styles.chosen}>
      {items.map((p) => (
        <li key={p.key} className={styles.chosenItem}>
          <PositionLine position={p} />
          <Button
            variant="text"
            aria-label={`Убрать: ${positionName(p)}`}
            onClick={() => onRemove(p.key)}
          >
            Убрать
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** Профиль по зонам: число рисков в каждой зоне чипом зоны и «без оценки». */
export function ZoneCounts({ zones }: { zones: RiskZoneCounts }) {
  return (
    <span className={styles.zones}>
      {ZONE_ORDER.filter((zone) => zones[zone] > 0).map((zone) => (
        <Chip key={zone} tone={zoneTone(zone)}>
          {`${zoneLabel(zone)}: ${zones[zone]}`}
        </Chip>
      ))}
      {zones.none > 0 ? <Chip>{`Без оценки: ${zones.none}`}</Chip> : null}
    </span>
  )
}

/** Коды рисков ссылками на карточки. */
export function RiskCodes({ codes }: { codes: string[] }) {
  const path = useContourPath()
  if (codes.length === 0) return <>—</>
  return (
    <span className={matrixStyles.links}>
      {codes.map((code) => (
        <Link key={code} to={path(`/risks/${code}`)}>
          {code}
        </Link>
      ))}
    </span>
  )
}

/**
 * В тексте группы досопоставления есть ФИО (сервер присылает его замаскированным).
 * Сопоставлять можно (по group_id), но текст стоит исправить в книге или карточке.
 */
export function PersonNameNote({ show }: { show: boolean }) {
  if (!show) return null
  return (
    <p className={styles.warning} role="note">
      В тексте есть ФИО — исправьте текст в книге или карточке.
    </p>
  )
}
