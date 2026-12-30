import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  fetchEntityProfile,
  fetchObjectProfile,
  RAK,
  type RiskEntityProfile,
  type RiskObjectProfile,
  type RiskProfileActions,
  type RiskSliceItem,
} from '../../../api/riskAnalytics'
import { fetchObjects, RLK } from '../../../api/riskLinking'
import type { RiskActionStatus } from '../../../api/riskActions'
import { Card, Chip, ControlPanel, Metric, Select, Table, Tabs } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { ACTION_STATUS_LABELS, ACTION_STATUS_TONES, percentRu } from '../actions/model'
import { ZoneCounts } from '../linking/shared'
import { useLegalEntities } from '../matrix/hooks'
import { dash } from '../matrix/model'
import { ErrorLine, Loading, ZoneChip } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { numberRu, registrySearch, withValues } from './model'
import styles from './Analytics.module.css'

type ProfileKind = 'entity' | 'object'

const KINDS: Array<{ id: ProfileKind; label: string }> = [
  { id: 'entity', label: 'Юрлицо' },
  { id: 'object', label: 'Объект' },
]

const positiveId = (raw: string | null) => {
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

/**
 * Профиль юрлица или объекта (FR-S-05): применимые риски (для всех / отмечены юрлицом),
 * их зоны и исполнение мероприятий. Выбор — в адресе (?profile=entity&entity=5).
 */
export function ProfileTab({
  params,
  onParams,
}: {
  params: URLSearchParams
  onParams: (next: URLSearchParams) => void
}) {
  const kind: ProfileKind = params.get('profile') === 'object' ? 'object' : 'entity'
  const entityId = positiveId(params.get('entity'))
  const objectId = positiveId(params.get('object'))
  const entities = useLegalEntities()
  const objects = useQuery({
    queryKey: RLK.objects,
    queryFn: fetchObjects,
    enabled: kind === 'object',
    staleTime: 60_000,
  })
  const entityProfile = useQuery({
    queryKey: RAK.entity(entityId ?? 0),
    queryFn: () => fetchEntityProfile(entityId ?? 0),
    enabled: kind === 'entity' && entityId !== null,
  })
  const objectProfile = useQuery({
    queryKey: RAK.object(objectId ?? 0),
    queryFn: () => fetchObjectProfile(objectId ?? 0),
    enabled: kind === 'object' && objectId !== null,
  })
  const profile = kind === 'entity' ? entityProfile : objectProfile
  const objectOptions = (objects.data ?? [])
    .filter((o) => o.is_active || o.id === objectId)
    .map((o) => ({ value: String(o.id), label: o.name }))

  return (
    <div className={matrixStyles.stack}>
      <Card>
        <section className={matrixStyles.section} aria-label="Выбор профиля">
          <h3 className={matrixStyles.sectionTitle}>Профиль юрлица или объекта</h3>
          <ControlPanel
            active={0}
            hint={
              (kind === 'entity' ? entityId : objectId) === null
                ? 'Юрлицо или объект выбирают на панели'
                : undefined
            }
          >
            <Tabs
              items={KINDS}
              value={kind}
              onChange={(id) => onParams(withValues(params, 'profile', [id]))}
              label="Профиль"
            />
            <div className={styles.controls}>
              {kind === 'entity' ? (
                <Select
                  label="Юрлицо"
                  options={[{ value: '', label: 'Выберите юрлицо' }, ...entities.options]}
                  value={entityId === null ? '' : String(entityId)}
                  onChange={(event) => onParams(withValues(params, 'entity', [event.target.value]))}
                />
              ) : (
                <Select
                  label="Объект"
                  options={[{ value: '', label: 'Выберите объект' }, ...objectOptions]}
                  value={objectId === null ? '' : String(objectId)}
                  onChange={(event) => onParams(withValues(params, 'object', [event.target.value]))}
                />
              )}
            </div>
          </ControlPanel>
          <p className={matrixStyles.hint}>
            Риски без отметок юрлиц применимы ко всем юрлицам; профиль объекта — профиль его юрлица.
          </p>
          <ErrorLine error={profile.error} />
          {profile.isLoading ? <Loading text="Собираем профиль…" /> : null}
        </section>
      </Card>
      {kind === 'entity' && entityProfile.data ? (
        <ProfileView data={entityProfile.data} title={entityProfile.data.legal_entity.name} />
      ) : null}
      {kind === 'object' && objectProfile.data ? (
        <ProfileView data={objectProfile.data} title={objectTitle(objectProfile.data)} />
      ) : null}
    </div>
  )
}

function objectTitle(data: RiskObjectProfile): string {
  const entity = data.legal_entity ? ` · ${data.legal_entity.name}` : ' · юрлицо не указано'
  return `${data.object.name}${entity}`
}

function ProfileView({
  data,
  title,
}: {
  data: RiskEntityProfile | RiskObjectProfile
  title: string
}) {
  const path = useContourPath()
  return (
    <>
      <Card>
        <section className={matrixStyles.section} aria-label="Профиль">
          <div className={matrixStyles.sectionHead}>
            <h3 className={matrixStyles.sectionTitle}>{title}</h3>
            {data.registry ? (
              <Link to={path(`/risks?${registrySearch(new URLSearchParams(), data.registry)}`)}>
                Открыть в реестре
              </Link>
            ) : null}
          </div>
          <div className={styles.metrics}>
            <Metric label="Применимых рисков" value={data.total} />
            <Metric label="Не применимы" value={data.excluded} />
            <Metric label="Средний балл" value={numberRu(data.avg_score)} />
            <Metric label="Максимальный балл" value={numberRu(data.max_score)} />
            <Metric label="Оранжевые" value={data.orange} />
            <Metric label="Красные" value={data.red} />
          </div>
          <div role="group" aria-label="По зонам">
            <ZoneCounts zones={data.zones} />
          </div>
        </section>
      </Card>
      <Card>
        <section className={matrixStyles.section} aria-label="Применимые риски">
          <h3 className={matrixStyles.sectionTitle}>Применимые риски</h3>
          <ProfileRisks rows={data.risks} />
        </section>
      </Card>
      <Card>
        <section className={matrixStyles.section} aria-label="Исполнение мероприятий">
          <h3 className={matrixStyles.sectionTitle}>Исполнение мероприятий</h3>
          <ActionsSummary actions={data.actions} />
        </section>
      </Card>
    </>
  )
}

function ProfileRisks({ rows }: { rows: RiskSliceItem[] }) {
  const path = useContourPath()
  return (
    <div className={matrixStyles.scroll}>
      <Table<RiskSliceItem>
        id="risk.analytics.profile"
        rows={rows}
        rowKey={(row) => row.id}
        emptyText="Применимых рисков нет"
        columns={[
          {
            key: 'code',
            header: 'Код',
            required: true,
            render: (row) => <Link to={path(`/risks/${row.code}`)}>{row.code}</Link>,
          },
          {
            key: 'name',
            header: 'Название',
            required: true,
            render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
          },
          {
            key: 'applies',
            header: 'Применимость',
            render: (row) =>
              row.applies === 'explicit' ? (
                <Chip tone="input">Отмечен юрлицом</Chip>
              ) : (
                <Chip>Для всех</Chip>
              ),
          },
          {
            key: 'priority',
            header: 'Приоритет',
            render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
          },
          { key: 'score', header: 'Балл', numeric: true, render: (row) => dash(row.score) },
          {
            key: 'overdue',
            header: 'Просрочено мер',
            numeric: true,
            render: (row) => row.overdue_actions,
          },
        ]}
      />
    </div>
  )
}

const statusLabel = (key: string) => ACTION_STATUS_LABELS[key as RiskActionStatus] ?? key
const statusTone = (key: string) => ACTION_STATUS_TONES[key as RiskActionStatus] ?? 'neutral'

function ActionsSummary({ actions }: { actions: RiskProfileActions }) {
  const metrics = actions.metrics
  return (
    <>
      <div className={styles.metrics}>
        <Metric label="Мероприятий" value={actions.total} />
        <Metric label="Просрочено" value={actions.overdue} />
        {metrics ? (
          <>
            <Metric label="Доля в срок" value={percentRu(metrics.on_time_share)} />
            <Metric label="Без ответственного" value={metrics.without_responsible} />
            <Metric label="Переносов в среднем" value={numberRu(metrics.avg_transfers)} />
          </>
        ) : null}
      </div>
      <div className={matrixStyles.toggles} role="group" aria-label="По статусам">
        {Object.entries(actions.by_status).map(([status, count]) => (
          <Chip key={status} tone={statusTone(status)}>{`${statusLabel(status)}: ${count}`}</Chip>
        ))}
      </div>
    </>
  )
}
