import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { fetchProcessModel, PMK } from '../../api/processModel'
import { errorText } from '../../api/reference'
import { Button, ControlPanel, Tabs } from '../../components'
import { useContour } from '../contour/useContour'
import { TemplateButtons } from '../imports/TemplateButtons'
import { useCanEdit } from '../useCanEdit'
import mStyles from '../maturity/Maturity.module.css'
import { ConditionsTab } from './ConditionsTab'
import { EntriesTab } from './EntriesTab'
import { ImportDialog } from './ImportDialog'
import { PointsTab } from './PointsTab'
import { StagesTab } from './StagesTab'
import styles from './ProcessDictionaries.module.css'

const TABS = [
  { id: 'artifacts', label: 'Документы и информация' },
  { id: 'parties', label: 'Внешние стороны' },
  { id: 'points', label: 'Контрольные точки' },
  { id: 'conditions', label: 'Условия' },
  { id: 'stages', label: 'Этапы и гейты' },
] as const
type TabId = (typeof TABS)[number]['id']

const isTab = (value: string | null): value is TabId => TABS.some((t) => t.id === value)

/**
 * «Справочники процессов» (спринт 46, ADR-35): документы и информация, внешние стороны,
 * контрольные точки, условия, этапы и гейты (спринт 56). В адресе — только вкладка (`tab`) и id записи (`id`); названия,
 * поиск и фильтры — состояние страницы (свободные тексты могут содержать ФИО).
 */
export function ProcessDictionariesPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { path } = useContour()
  const tabParam = params.get('tab')
  const tab: TabId = isTab(tabParam) ? tabParam : 'artifacts'
  const openId = Number(params.get('id')) || null
  const canEdit = useCanEdit()
  const [importing, setImporting] = useState(false)
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })

  const setTab = (id: string) => setParams({ tab: id }, { replace: true })
  const open = (id: number | null) =>
    setParams(id === null ? { tab } : { tab, id: String(id) }, { replace: true })
  const openModel = (target: 'points' | 'conditions') => () =>
    navigate(path('/process-model'), { state: { open: target } })

  return (
    <>
      <div className={mStyles.head}>
        <div className={mStyles.headText}>
          <span className="label">Справочники</span>
          <h2 className={mStyles.title}>Справочники процессов</h2>
        </div>
        <div className={styles.headActions}>
          {canEdit ? (
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Загрузить из Excel
            </Button>
          ) : null}
          <TemplateButtons template={tab} example={tab} />
        </div>
      </div>
      <Tabs label="Справочники процессов" items={[...TABS]} value={tab} onChange={setTab} />

      {model.error ? (
        <p className={styles.error} role="alert">
          {errorText(model.error)}
        </p>
      ) : null}
      {model.isLoading && tab !== 'stages' ? <ControlPanel active={0} /> : null}
      {model.isLoading ? <p className={styles.state}>Загрузка…</p> : null}
      {model.data ? (
        tab === 'points' ? (
          <PointsTab model={model.data} onOpenModel={openModel('points')} />
        ) : tab === 'conditions' ? (
          <ConditionsTab model={model.data} onOpenModel={openModel('conditions')} />
        ) : tab === 'stages' ? (
          <StagesTab model={model.data} openId={openId} onOpen={open} />
        ) : (
          <EntriesTab key={tab} kind={tab} model={model.data} openId={openId} onOpen={open} />
        )
      ) : null}
      {importing ? <ImportDialog kind={tab} onClose={() => setImporting(false)} /> : null}
    </>
  )
}
