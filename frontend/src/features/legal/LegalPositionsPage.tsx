import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  fetchLegalPositions,
  fetchUnlinked,
  LK,
  type LegalLinkReport,
  type LegalPosition,
  type LegalUnlinked,
} from '../../api/legal'
import { errorText } from '../../api/reference'
import { Button, Card, Chip, ControlPanel, Select, Tabs } from '../../components'
import type { CardLayout, Column } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { GenerateDialog } from '../jobs/GenerateDialog'
import type { GenerateTarget } from '../jobs/model'
import { JdTemplateTab } from './JdTemplateTab'
import { LegalPositionCard, ManagementValue, NewLegalPositionModal } from './LegalPositionCard'
import { LinkImport } from './LinkImport'
import {
  contentEdits,
  formatRate,
  generateTargets,
  selectPositions,
  singleTarget,
  SOURCE_LABELS,
  type LegalFilter,
  type LegalSelection,
} from './model'
import styles from './Legal.module.css'
import { useCanEdit } from '../useCanEdit'

type TabId = 'positions' | 'unlinked' | 'template'

const TAB_IDS: TabId[] = ['positions', 'unlinked', 'template']
const TAB_LABELS: Record<TabId, string> = {
  positions: 'Юридические должности',
  unlinked: 'Без юридических',
  template: 'Форма ДИ',
}

/** Выбор из списка значений: value — номер значения (названия юрлиц — любой текст). */
function ValueSelect({
  label,
  allLabel,
  values,
  value,
  format = (v) => v,
  disabled,
  onChange,
}: {
  label: string
  allLabel: string
  values: string[]
  value: string | null
  format?: (value: string) => string
  disabled?: boolean
  onChange: (value: string | null) => void
}) {
  const index = value === null ? -1 : values.indexOf(value)
  return (
    <Select
      className={styles.filter}
      label={label}
      disabled={disabled}
      value={index < 0 ? '' : String(index)}
      options={[
        { value: '', label: allLabel },
        ...values.map((v, i) => ({ value: String(i), label: format(v) })),
      ]}
      onChange={(event) =>
        onChange(event.target.value === '' ? null : values[Number(event.target.value)])
      }
    />
  )
}

const POSITION_CARD: CardLayout<LegalPosition> = {
  title: ['name'],
  summary: ['legal_entity', 'subdivision', 'management'],
}

function positionColumns(
  onOpen: (id: number) => void,
  /** Нет — без формирования ДИ (гость, ADR-22) */
  onGenerate: ((target: GenerateTarget) => void) | null,
): Column<LegalPosition>[] {
  const columns: Column<LegalPosition>[] = [
    {
      key: 'name',
      header: 'Должность (юр.)',
      required: true,
      render: (p) => (
        <button
          type="button"
          className={styles.linkButton}
          aria-label={`Карточка должности ${p.name}`}
          onClick={() => onOpen(p.id)}
        >
          {p.name}
        </button>
      ),
    },
    { key: 'legal_entity', header: 'Юридическое лицо', render: (p) => p.legal_entity },
    { key: 'subdivision', header: 'Подразделение (юр.)', render: (p) => p.subdivision || '—' },
    { key: 'rate', header: 'Ставки', numeric: true, render: (p) => formatRate(p.rate) },
    {
      key: 'management',
      header: 'Управленческая должность',
      render: (p) => <ManagementValue management={p.management} />,
    },
    { key: 'content', header: 'Правка ДИ', render: contentEdits },
    { key: 'source', header: 'Источник', render: (p) => SOURCE_LABELS[p.source] },
    {
      key: 'status',
      header: 'Статус',
      render: (p) => (
        <Chip tone={p.is_active ? 'input' : 'neutral'}>
          {p.is_active ? 'активна' : 'неактивна'}
        </Chip>
      ),
    },
  ]
  if (!onGenerate) return columns
  return [
    ...columns,
    {
      key: 'generate',
      header: '',
      // неактивные должности не формируются (сервер — пустая выборка)
      render: (p) =>
        p.is_active ? (
          <Button
            variant="text"
            className={styles.rowAction}
            aria-label={`Сформировать ДИ: ${p.name}`}
            onClick={() => onGenerate(singleTarget(p))}
          >
            Сформировать ДИ
          </Button>
        ) : null,
    },
  ]
}

/** Штатное расписание: файл связки, отбор по юрлицу и подразделению, таблица должностей. */
function PositionsTab({
  list,
  selection,
  onFilter,
  report,
  onReport,
  onOpen,
  onCreate,
  onGenerate,
}: {
  list: { data?: LegalPosition[]; isLoading: boolean; error: unknown }
  /** Отбор страницы; null — список ещё не загружен или не загрузился */
  selection: LegalSelection | null
  onFilter: (filter: LegalFilter) => void
  report: LegalLinkReport | null
  onReport: (report: LegalLinkReport | null) => void
  onOpen: (id: number) => void
  onCreate: () => void
  onGenerate: (target: GenerateTarget) => void
}) {
  const canEdit = useCanEdit()
  // формирование ДИ: «Все ДИ» и по применённому отбору (юрлицо или подразделение юрлица)
  const targets = list.data && selection ? generateTargets(list.data, selection) : null
  const filtered = targets?.filtered ?? null
  return (
    <div className={styles.panel}>
      <LinkImport report={report} onReport={onReport} />
      {list.isLoading ? <ControlPanel active={0} /> : null}
      {selection ? (
        <>
          <ControlPanel
            active={Number(selection.legalEntity !== null) + Number(selection.subdivision !== null)}
          >
            <Card className={styles.toolbar}>
              <ValueSelect
                label="Юридическое лицо"
                allLabel="Все юрлица"
                values={selection.entities}
                value={selection.legalEntity}
                onChange={(value) => onFilter({ legalEntity: value, subdivision: null })}
              />
              <ValueSelect
                label="Подразделение"
                allLabel="Все подразделения"
                values={selection.subdivisions}
                value={selection.subdivision}
                format={(v) => v || 'Без подразделения'}
                // подразделение отбирается только внутри юрлица
                disabled={selection.legalEntity === null}
                onChange={(value) =>
                  onFilter({ legalEntity: selection.legalEntity, subdivision: value })
                }
              />
              {canEdit ? (
                <div className={styles.toolbarEnd}>
                  {filtered ? (
                    <Button variant="secondary" onClick={() => onGenerate(filtered)}>
                      {filtered.button}
                    </Button>
                  ) : null}
                  {targets && targets.all.count > 0 ? (
                    <Button variant="secondary" onClick={() => onGenerate(targets.all)}>
                      Все ДИ
                    </Button>
                  ) : null}
                  <Button variant="secondary" onClick={onCreate}>
                    Добавить должность
                  </Button>
                </div>
              ) : null}
            </Card>
          </ControlPanel>
          <Card className={styles.tableWrap}>
            <ResponsiveTable<LegalPosition>
              id="legal.positions"
              label="Юридические должности"
              card={POSITION_CARD}
              rowKey={(p) => String(p.id)}
              rows={selection.rows}
              emptyText={
                selection.entities.length === 0
                  ? canEdit
                    ? 'Юридических должностей нет — загрузите файл связки или добавьте должность'
                    : 'Юридических должностей нет'
                  : 'Нет должностей по отбору'
              }
              columns={positionColumns(onOpen, canEdit ? onGenerate : null)}
            />
          </Card>
        </>
      ) : list.isLoading ? (
        <p className={styles.muted} role="status">
          Загрузка…
        </p>
      ) : (
        <p role="alert" className={styles.error}>
          {errorText(list.error)}
        </p>
      )}
    </div>
  )
}

const UNLINKED_COLUMNS: Column<LegalUnlinked>[] = [
  { key: 'name', header: 'Управленческая должность', render: (p) => p.name },
  { key: 'department', header: 'Департамент', render: (p) => p.department || '—' },
  { key: 'block', header: 'Блок / направление', render: (p) => p.block || '—' },
]

/** Управленческие должности текущей оргструктуры, с которыми не связана ни одна юридическая. */
function UnlinkedTab({
  unlinked,
}: {
  unlinked: { data?: LegalUnlinked[]; error: unknown; isLoading: boolean }
}) {
  if (unlinked.isLoading)
    return (
      <p className={styles.muted} role="status">
        Загрузка…
      </p>
    )
  if (!unlinked.data)
    return (
      <p role="alert" className={styles.error}>
        {errorText(unlinked.error)}
      </p>
    )
  return (
    <Card>
      <section className={styles.section}>
        <p className={styles.status} role="status">
          Управленческих должностей без юридических: {unlinked.data.length}
        </p>
        <p className={styles.hint}>
          Должности последней загрузки оргструктуры без активной юридической. Для каждой в шаблоне
          файла связки есть строка — заполните её и загрузите файл, или свяжите должность в карточке
          юридической должности.
        </p>
        <div className={styles.tableWrap}>
          <ResponsiveTable<LegalUnlinked>
            label="Управленческие должности без юридических"
            rowKey={(p) => p.key}
            rows={unlinked.data}
            emptyText="Управленческих должностей без юридических нет"
            columns={UNLINKED_COLUMNS}
          />
        </div>
      </section>
    </Card>
  )
}

/**
 * «Организация → Юридические должности» (спринт 29): штатное расписание юрлиц и файл связки
 * с управленческими должностями, управленческие должности без юридических, форма должностной
 * инструкции. ФИО на странице нет. Гость — только просмотр (ADR-22).
 */
export function LegalPositionsPage() {
  const [params, setParams] = useSearchParams()
  const tab = TAB_IDS.find((id) => id === params.get('tab')) ?? 'positions'
  const [openId, setOpenId] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)
  const [generating, setGenerating] = useState<GenerateTarget | null>(null)
  // отбор и отчёт загрузки сохраняются при переходе между вкладками
  const [filter, setFilter] = useState<LegalFilter>({ legalEntity: null, subdivision: null })
  const [report, setReport] = useState<LegalLinkReport | null>(null)
  const list = useQuery({ queryKey: LK.positions, queryFn: fetchLegalPositions })
  // применённый отбор — один на страницу (по нему же строится область формирования ДИ)
  const selection = list.data ? selectPositions(list.data, filter) : null
  // счётчик вкладки «Без юридических» — сразу при открытии страницы
  const unlinked = useQuery({ queryKey: LK.unlinked, queryFn: fetchUnlinked })
  const tabs = TAB_IDS.map((id) => ({
    id,
    label:
      id === 'unlinked' && unlinked.data
        ? `${TAB_LABELS.unlinked} (${unlinked.data.length})`
        : TAB_LABELS[id],
  }))

  return (
    <>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Организация</span>
          <h2 className={styles.title}>Юридические должности</h2>
        </div>
      </div>
      <Tabs
        label="Разделы"
        items={tabs}
        value={tab}
        onChange={(id) => setParams(id === 'positions' ? {} : { tab: id }, { replace: true })}
      />
      <div role="tabpanel" aria-label={TAB_LABELS[tab]} className={styles.panel}>
        {tab === 'positions' ? (
          <PositionsTab
            list={list}
            selection={selection}
            onFilter={setFilter}
            report={report}
            onReport={setReport}
            onOpen={setOpenId}
            onCreate={() => setCreating(true)}
            onGenerate={setGenerating}
          />
        ) : null}
        {tab === 'unlinked' ? <UnlinkedTab unlinked={unlinked} /> : null}
        {tab === 'template' ? <JdTemplateTab /> : null}
      </div>
      {openId !== null ? (
        <LegalPositionCard key={openId} id={openId} onClose={() => setOpenId(null)} />
      ) : null}
      {generating ? (
        <GenerateDialog
          scope={generating.scope}
          label={generating.label}
          count={generating.count}
          onClose={() => setGenerating(null)}
        />
      ) : null}
      {creating ? (
        <NewLegalPositionModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            setOpenId(id)
          }}
        />
      ) : null}
    </>
  )
}
