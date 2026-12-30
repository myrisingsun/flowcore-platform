import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  downloadProcessesJson,
  SLICE_FILTER_PARAMS,
  SNAPSHOTS_MAX,
} from '../../../api/riskAnalytics'
import { fetchSnapshots, RMK, type RiskSnapshotBrief } from '../../../api/riskMatrix'
import { Button, Card, ControlPanel, Select, Tabs } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { MultiFilter } from '../matrix/MultiFilter'
import { Filters, FiltersSheet } from '../matrix/RiskFilters'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import { activeFilters } from '../shared/model'
import { dateRu, NO_TEXT, type TextFilters } from '../matrix/model'
import { ErrorLine, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { CompareTab } from './CompareTab'
import { DashboardTab } from './DashboardTab'
import { DrillModal } from './DrillModal'
import { HeatmapTab } from './HeatmapTab'
import {
  mergeFilters,
  MODES,
  normalizeParams,
  parseMode,
  parseTab,
  registrySearch,
  SLICE_TABS,
  sliceSearch,
  snapshotIds,
  TABS,
  withValues,
  type AnalyticsTab,
  type DrillTarget,
} from './model'
import { PivotTab } from './PivotTab'
import { ProfileTab } from './ProfileTab'
import styles from './Analytics.module.css'

const TITLE = 'Аналитика рисков'

/**
 * «Риски → Аналитика» (S21, FR-S-01…07): тепловая карта, сводная, дашборд, сравнение снимков,
 * профили. Вкладка и параметры среза (кроме свободного текста) — в адресе: ссылкой можно
 * поделиться (FR-S-06).
 */
export function AnalyticsPage() {
  return (
    <RiskGate title={TITLE}>
      <Analytics />
    </RiskGate>
  )
}

function Analytics() {
  const [rawParams, setParams] = useSearchParams()
  const navigate = useNavigate()
  const path = useContourPath()
  const download = useDownload()
  const phone = usePhoneLayout()
  const snapshots = useQuery({ queryKey: RMK.snapshots, queryFn: fetchSnapshots })
  // Свободный текст (может содержать ФИО) — только в состоянии экрана и в запросе к API.
  const [text, setText] = useState<TextFilters>(NO_TEXT)
  const [drill, setDrill] = useState<DrillTarget | null>(null)
  // Адрес нормализуется: текст из старых ссылок вырезается, снимки и измерения — валидные.
  const params = useMemo(
    () => normalizeParams(rawParams, snapshots.data),
    [rawParams, snapshots.data],
  )
  useEffect(() => {
    if (params.toString() !== rawParams.toString()) setParams(params, { replace: true })
  }, [params, rawParams, setParams])

  const tab = parseTab(params.get('tab'))
  // Карта и дашборд — по одному снимку: пока адрес не нормализован, срез не строится.
  const pendingSnapshot =
    (tab === 'heatmap' || tab === 'dashboard') && snapshotIds(params).length > 1
  const slice = pendingSnapshot ? null : sliceSearch(params, text)

  const update = useCallback(
    (next: URLSearchParams) => setParams(normalizeParams(next, snapshots.data), { replace: true }),
    [setParams, snapshots.data],
  )
  // Компонент фильтров реестра видит только параметры фильтров («Сбросить» — только их).
  const filterParams = useMemo(() => {
    const out = new URLSearchParams()
    for (const key of SLICE_FILTER_PARAMS) for (const v of params.getAll(key)) out.append(key, v)
    return out
  }, [params])
  const onFilters = useCallback(
    (next: URLSearchParams) => update(mergeFilters(params, next)),
    [params, update],
  )

  const textSet = Boolean(text.q || text.owner)
  const onDrill = (target: DrillTarget) => {
    // Реестр не знает текстовых фильтров среза из адреса: при заданном тексте — список ячейки.
    if (target.registry && !textSet)
      navigate(path(`/risks?${registrySearch(params, target.registry)}`))
    else setDrill(target)
  }

  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE}>
        <Button
          variant="secondary"
          disabled={download.pending}
          onClick={() => void download.run(downloadProcessesJson)}
        >
          Риски по процессам (JSON)
        </Button>
      </PageHead>
      <Tabs
        items={TABS}
        value={tab}
        onChange={(id) => update(withValues(params, 'tab', [id]))}
        label="Срез"
      />
      {SLICE_TABS.includes(tab) ? (
        <>
          <ControlPanel
            active={activeFilters(
              filterParams,
              Number(Boolean(text.q)) + Number(Boolean(text.owner)),
            )}
            hint={slice === null ? 'Снимок выбирают на панели' : undefined}
            onReset={() => {
              setText(NO_TEXT)
              onFilters(new URLSearchParams())
            }}
          >
            <SliceMode
              tab={tab}
              params={params}
              onParams={update}
              snapshots={snapshots.data}
              error={snapshots.error}
            />
            {phone ? (
              <div>
                <FiltersSheet
                  params={filterParams}
                  onChange={onFilters}
                  text={text}
                  onText={setText}
                  label="Фильтры среза"
                />
              </div>
            ) : (
              <Filters
                params={filterParams}
                onChange={onFilters}
                text={text}
                onText={setText}
                label="Фильтры среза"
              />
            )}
          </ControlPanel>
          {slice === null ? (
            <Card>
              <p className={matrixStyles.hint} role="status">
                Выберите снимок, чтобы построить срез.
              </p>
            </Card>
          ) : tab === 'heatmap' ? (
            <HeatmapTab slice={slice} params={params} text={text} onDrill={onDrill} />
          ) : tab === 'pivot' ? (
            <PivotTab slice={slice} params={params} onParams={update} onDrill={onDrill} />
          ) : (
            <DashboardTab slice={slice} params={params} textSet={textSet} onDrill={onDrill} />
          )}
        </>
      ) : tab === 'compare' ? (
        <CompareTab params={params} onParams={update} />
      ) : (
        <ProfileTab params={params} onParams={update} />
      )}
      {drill && slice !== null ? (
        <DrillModal slice={slice} target={drill} onClose={() => setDrill(null)} />
      ) : null}
    </div>
  )
}

const snapshotLabel = (s: RiskSnapshotBrief) =>
  `на ${dateRu(s.snapshot_date)} · ${s.kind === 'committee' ? 'заседание' : 'вручную'}`

/**
 * Режим среза: текущая, целевая или снимок. На сводной — несколько снимков (до SNAPSHOTS_MAX,
 * измерение «снимок»), на карте и дашборде — один.
 */
function SliceMode({
  tab,
  params,
  onParams,
  snapshots,
  error,
}: {
  tab: AnalyticsTab
  params: URLSearchParams
  onParams: (next: URLSearchParams) => void
  snapshots: RiskSnapshotBrief[] | undefined
  error: unknown
}) {
  const mode = parseMode(params.get('mode'))
  const phone = usePhoneLayout()
  const options = (snapshots ?? []).map((s) => ({ value: String(s.id), label: snapshotLabel(s) }))
  const chosen = snapshotIds(params).map(String)

  const setMode = (next: string) => {
    let out = withValues(params, 'mode', [next])
    if (next !== 'snapshot') out = withValues(out, 'snapshot_id', [])
    else if (chosen.length === 0 && snapshots && snapshots.length > 0) {
      // По умолчанию — последний снимок.
      const latest = [...snapshots].sort((a, b) =>
        b.snapshot_date.localeCompare(a.snapshot_date),
      )[0]
      out = withValues(out, 'snapshot_id', [String(latest.id)])
    }
    onParams(out)
  }

  return (
    <Card>
      <div className={styles.controls} role="group" aria-label="Режим среза">
        {/* отступ под подпись — только рядом с полем снимка; на телефоне поле — ниже вкладок */}
        <div className={mode === 'snapshot' && !phone ? 'field-row-action' : undefined}>
          <Tabs items={MODES} value={mode} onChange={setMode} label="Оценка" />
        </div>
        {mode === 'snapshot' ? (
          <div className={styles.snapshots}>
            {tab === 'pivot' ? (
              <MultiFilter
                label={`Снимки (до ${SNAPSHOTS_MAX})`}
                options={options}
                value={chosen}
                onChange={(values) =>
                  onParams(withValues(params, 'snapshot_id', values.slice(0, SNAPSHOTS_MAX)))
                }
              />
            ) : (
              <Select
                label="Снимок"
                options={[{ value: '', label: 'Выберите снимок' }, ...options]}
                value={chosen[0] ?? ''}
                onChange={(event) =>
                  onParams(withValues(params, 'snapshot_id', [event.target.value]))
                }
              />
            )}
          </div>
        ) : null}
      </div>
      <ErrorLine error={error} />
    </Card>
  )
}
