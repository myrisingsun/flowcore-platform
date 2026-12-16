import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { fetchRiskVersions, RK, type RiskZone } from '../../../api/risk'
import {
  downloadActionsXlsx,
  downloadV3Book,
  type ActionOrigin,
  type ActionStatus,
} from '../../../api/riskExport'
import { fetchSnapshots, RMK } from '../../../api/riskMatrix'
import { Button, Card, Chip, Input, Select } from '../../../components'
import { useDownload } from '../../useDownload'
import { useLegalEntities, usePositionOptions } from '../matrix/hooks'
import { dateRu, ZONE_ORDER, zoneLabel, zoneTone } from '../matrix/model'
import { MultiFilter } from '../matrix/MultiFilter'
import { ErrorLine, PageHead, RiskGate } from '../matrix/shared'
import styles from '../matrix/Risk.module.css'
import { ReimportBlock } from './ReimportBlock'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Выгрузка и загрузка'

/**
 * «Риски → Выгрузка и загрузка» (FR-E-01…06): книга «v3+», обратная загрузка, мероприятия.
 * Гость — только выгрузки; обратная загрузка — администратор и пользователь (ADR-22).
 */
export function ExportPage() {
  const canEdit = useCanEdit()
  return (
    <RiskGate title={TITLE}>
      <div className={styles.page}>
        <PageHead title={TITLE} />
        <V3Block />
        {canEdit ? <ReimportBlock /> : null}
        <ActionsBlock />
      </div>
    </RiskGate>
  )
}

function Toggle({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button type="button" className={styles.toggle} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  )
}

const toggled = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

/**
 * Книга «v3+» (FR-E-01…03). Все параметры — в состоянии экрана: владелец — свободный текст
 * (может быть ФИО), в адрес страницы не попадает.
 */
function V3Block() {
  const download = useDownload()
  const snapshots = useQuery({ queryKey: RMK.snapshots, queryFn: fetchSnapshots })
  const versions = useQuery({ queryKey: RK.versions, queryFn: fetchRiskVersions })
  const entities = useLegalEntities()
  const positions = usePositionOptions()
  const [snapshotId, setSnapshotId] = useState('')
  const [versionId, setVersionId] = useState('')
  const [entityIds, setEntityIds] = useState<string[]>([])
  const [zones, setZones] = useState<RiskZone[]>([])
  const [owner, setOwner] = useState('')
  const [positionKeys, setPositionKeys] = useState<string[]>([])

  const run = () =>
    download.run(() =>
      downloadV3Book({
        snapshot_id: snapshotId ? Number(snapshotId) : null,
        version_id: versionId ? Number(versionId) : null,
        legal_entity_id: entityIds.map(Number),
        zone: zones,
        owner: owner.trim() || null,
        owner_position_key: positionKeys,
      }),
    )

  return (
    <Card>
      <section className={styles.section} aria-label="Книга v3+">
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>Книга v3+</h3>
          <Button variant="accent" disabled={download.pending} onClick={() => void run()}>
            {download.pending ? 'Готовим книгу…' : 'Выгрузить'}
          </Button>
        </div>
        <p className={styles.hint}>
          Листы 0–10 в структуре книги v3 с формулами приоритета, балла, зоны и сводки; листы 11–13
          — мероприятия, увязка, история оценок. Обратно загружается только выгрузка текущего
          состояния.
        </p>
        <ErrorLine error={snapshots.error ?? versions.error} />
        <div className={styles.grid}>
          <Select
            label="Состояние"
            value={snapshotId}
            onChange={(event) => setSnapshotId(event.target.value)}
            options={[
              { value: '', label: 'Текущее состояние' },
              ...(snapshots.data ?? []).map((s) => ({
                value: String(s.id),
                label: `Снимок на ${dateRu(s.snapshot_date)} · ${
                  s.kind === 'committee' ? 'заседание' : 'вручную'
                }`,
              })),
            ]}
          />
          <Select
            label="Версия методологии"
            value={versionId}
            onChange={(event) => setVersionId(event.target.value)}
            options={[
              { value: '', label: snapshotId ? 'Версия снимка' : 'Действующая' },
              ...(versions.data ?? [])
                .filter((v) => v.status !== 'draft')
                .map((v) => ({
                  value: String(v.id),
                  label: `${v.number}${v.status === 'published' ? ' · опубликована' : ' · архив'}`,
                })),
            ]}
          />
          <MultiFilter
            label="Юрлицо"
            options={entities.options}
            value={entityIds}
            onChange={setEntityIds}
          />
          <Input
            label="Владелец содержит"
            type="search"
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          />
          <MultiFilter
            label="Должность владельца"
            options={positions.options}
            value={positionKeys}
            onChange={setPositionKeys}
          />
        </div>
        <div className={styles.toggles} role="group" aria-label="Зона">
          <span className={styles.toggleLabel}>Зона</span>
          {ZONE_ORDER.map((zone) => (
            <Toggle
              key={zone}
              pressed={zones.includes(zone)}
              onClick={() => setZones((current) => toggled(current, zone))}
            >
              <Chip tone={zones.includes(zone) ? zoneTone(zone) : 'neutral'}>
                {zoneLabel(zone)}
              </Chip>
            </Toggle>
          ))}
        </div>
      </section>
    </Card>
  )
}

const ACTION_STATUSES: Array<{ value: ActionStatus; label: string }> = [
  { value: 'unassigned', label: 'Не назначено' },
  { value: 'planned', label: 'Запланировано' },
  { value: 'in_progress', label: 'В работе' },
  { value: 'done', label: 'Выполнено' },
  { value: 'cancelled', label: 'Отменено' },
]

const ACTION_ORIGINS: Array<{ value: ActionOrigin; label: string }> = [
  { value: 'registry_q', label: 'Меры реестра' },
  { value: 'committee', label: 'Комитет' },
  { value: 'dev_plan', label: 'План разработки' },
  { value: 'manual', label: 'Ручной ввод' },
]

/** Реестр мероприятий в Excel (FR-E-06): фильтры по статусу, происхождению и рискам. */
function ActionsBlock() {
  const download = useDownload()
  const [statuses, setStatuses] = useState<string[]>([])
  const [origins, setOrigins] = useState<string[]>([])
  const [risks, setRisks] = useState('')
  const run = () =>
    download.run(() =>
      downloadActionsXlsx({
        status: statuses as ActionStatus[],
        origin: origins as ActionOrigin[],
        risk: risks
          .split(/[\s,;]+/)
          .map((code) => code.trim())
          .filter(Boolean),
      }),
    )
  return (
    <Card>
      <section className={styles.section} aria-label="Мероприятия">
        <div className={styles.sectionHead}>
          <h3 className={styles.sectionTitle}>Мероприятия</h3>
          <Button variant="secondary" disabled={download.pending} onClick={() => void run()}>
            Мероприятия в Excel
          </Button>
        </div>
        <div className={styles.grid}>
          <MultiFilter
            label="Статус"
            options={ACTION_STATUSES}
            value={statuses}
            onChange={setStatuses}
          />
          <MultiFilter
            label="Происхождение"
            options={ACTION_ORIGINS}
            value={origins}
            onChange={setOrigins}
          />
          <Input
            label="Риски"
            placeholder="R-01, R-08"
            value={risks}
            onChange={(event) => setRisks(event.target.value)}
          />
        </div>
      </section>
    </Card>
  )
}
