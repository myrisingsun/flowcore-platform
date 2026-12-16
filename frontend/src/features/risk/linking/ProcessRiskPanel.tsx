import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchProcessPanel, RLK, type RiskBrief } from '../../../api/riskLinking'
import { Chip } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContour, useContourPath } from '../../contour/useContour'
import { dash } from '../matrix/model'
import { ErrorLine, Loading, ZoneChip } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { PROCESS_STATUS_LABELS, positionName, scoreRu } from './model'
import { ZoneCounts } from './shared'

function RiskTable({ rows, label }: { rows: RiskBrief[]; label: string }) {
  const path = useContourPath()
  return (
    <div className={matrixStyles.scroll} role="region" aria-label={label}>
      <ResponsiveTable<RiskBrief>
        id="risk.process-panel"
        card={{ title: ['code', 'name'] }}
        rows={rows}
        rowKey={(row) => row.code}
        emptyText="Рисков нет"
        columns={[
          {
            key: 'code',
            header: 'Код',
            required: true,
            render: (row) => <Link to={path(`/risks/${row.code}`)}>{row.code}</Link>,
          },
          {
            key: 'name',
            header: 'Риск',
            required: true,
            render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
          },
          {
            key: 'zone',
            header: 'Приоритет',
            render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
          },
          { key: 'score', header: 'Балл', numeric: true, render: (row) => dash(row.score) },
          {
            key: 'owner',
            header: 'Владелец',
            render: (row) => (
              <span className={matrixStyles.cardHead}>
                {row.owner_position ? positionName(row.owner_position) : dash(row.owner_text)}
                {row.owner_vacant ? <Chip tone="undefined">Не назначен</Chip> : null}
              </span>
            ),
          },
        ]}
      />
    </div>
  )
}

/**
 * Риски процесса (S19): профиль по зонам, топ-5 по баллу, список; «с подпроцессами» —
 * по дереву номеров. Используется на экране «Риски по процессам» и в карточке процесса.
 */
export function ProcessRiskPanel({ number }: { number: string }) {
  const path = useContourPath()
  const [descendants, setDescendants] = useState(true)
  const panel = useQuery({
    queryKey: RLK.process(number, descendants),
    queryFn: () => fetchProcessPanel(number, descendants),
  })
  const data = panel.data
  return (
    <section className={matrixStyles.section} aria-label={`Риски процесса ${number}`}>
      <div className={matrixStyles.sectionHead}>
        <h3 className={matrixStyles.sectionTitle}>
          {data ? `${data.number} · ${data.name ?? 'нет в перечне'}` : `Процесс ${number}`}
        </h3>
        {data?.status === 'gap' ? <Chip tone="undefined">{PROCESS_STATUS_LABELS.gap}</Chip> : null}
      </div>
      <label className={matrixStyles.switch}>
        <input
          type="checkbox"
          checked={descendants}
          onChange={(event) => setDescendants(event.target.checked)}
        />
        С подпроцессами
      </label>
      <ErrorLine error={panel.error} />
      {panel.isLoading ? <Loading /> : null}
      {data ? (
        <>
          <dl className={matrixStyles.fields} aria-label="Профиль риска процесса">
            <dt>Рисков</dt>
            <dd>{data.profile.total}</dd>
            <dt>По зонам</dt>
            <dd>
              <ZoneCounts zones={data.profile.zones} />
            </dd>
            <dt>Средний балл</dt>
            <dd>{scoreRu(data.profile.avg_score)}</dd>
            <dt>Максимальный балл</dt>
            <dd>{dash(data.profile.max_score)}</dd>
            <dt>Владелец не назначен</dt>
            <dd>{data.profile.vacant_owners}</dd>
          </dl>
          <h4 className={matrixStyles.legend}>Топ-5 по баллу</h4>
          <RiskTable rows={data.top} label="Топ-5 рисков процесса" />
          <h4 className={matrixStyles.legend}>Все риски</h4>
          <RiskTable rows={data.risks} label="Все риски процесса" />
          <Link to={path(`/risks?process=${encodeURIComponent(number)}`)}>
            Открыть в реестре рисков
          </Link>
        </>
      ) : null}
    </section>
  )
}

/** Блок «Риски процесса» в карточке процесса: контур с модулем рисков, любая роль (ADR-22). */
export function ProcessRisksBlock({ number }: { number: string }) {
  const { riskEnabled } = useContour()
  if (!riskEnabled) return null
  return <ProcessRiskPanel number={number} />
}
