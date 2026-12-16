import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { z } from 'zod'
import {
  deleteRisk,
  fetchRisk,
  fetchRiskJournal,
  RMK,
  type RiskCard,
  type RiskFlag,
  type RiskJournalEntry,
} from '../../../api/riskMatrix'
import { downloadPassport } from '../../../api/riskExport'
import { Button, Card, Chip, Modal, Tabs, TextArea, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { AssessmentTab } from './AssessmentTab'
import { LinksTab } from './LinksTab'
import { OwnerPositions, ProcessLinks } from '../linking/CardLinks'
import {
  dash,
  dateRu,
  dateTimeRu,
  ENTITY_LABELS,
  fieldLabel,
  flagLabel,
  QUESTION_STATUS_LABELS,
  QUESTION_STATUS_TONES,
  ROLE_HINT,
} from './model'
import { RiskFieldsForm, type FieldDef } from './RiskFieldsForm'
import { ErrorLine, FlagsBadge, Loading, PageHead, RiskGate, ZoneChip } from './shared'
import { useRiskReadOnly } from './readOnly'
import { useCanEdit } from '../../useCanEdit'
import { useDictionary, usePositionOptions } from './hooks'
import { CreateActionModal } from '../actions/CreateActionModal'
import { ActionStatusText, PlanGapChip, PlanGapsWarning } from '../actions/shared'
import { StatusModal } from './StatusModal'
import styles from './Risk.module.css'

const TABS = [
  { id: 'description', label: 'Описание' },
  { id: 'assessment', label: 'Оценка и история' },
  { id: 'owner', label: 'Владелец и контроль' },
  { id: 'actions', label: 'Мероприятия' },
  { id: 'kri', label: 'KRI' },
  { id: 'links', label: 'Чек-лист и грейды' },
  { id: 'processes', label: 'Процессы и юрлица' },
  { id: 'flags', label: 'Флаги и вопросы' },
  { id: 'journal', label: 'Журнал' },
]

/** Карточка риска (FR-R-02): вкладка — в адресе (?tab=), чтобы на неё можно было сослаться. */
export function RiskCardPage() {
  const { code = '' } = useParams()
  return (
    <RiskGate title={`Риск ${code}`}>
      <RiskCardView code={code} />
    </RiskGate>
  )
}

function RiskCardView({ code }: { code: string }) {
  const path = useContourPath()
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((item) => item.id === params.get('tab'))
    ? params.get('tab')!
    : 'description'
  const [dialog, setDialog] = useState<'status' | 'delete' | null>(null)
  const card = useQuery({ queryKey: RMK.card(code), queryFn: () => fetchRisk(code) })
  const download = useDownload()
  const canEdit = useCanEdit()

  const setTab = (id: string) => setParams({ tab: id }, { replace: true })
  const setReassess = (open: boolean) =>
    setParams(open ? { tab: 'assessment', reassess: '1' } : { tab: 'assessment' }, {
      replace: true,
    })

  if (card.isLoading)
    return (
      <div className={styles.page}>
        <PageHead title={`Риск ${code}`} />
        <Loading text="Загружаем карточку…" />
      </div>
    )
  if (!card.data)
    return (
      <div className={styles.page}>
        <PageHead title={`Риск ${code}`} />
        <ErrorLine error={card.error} />
        <Link to={path('/risks')}>К реестру рисков</Link>
      </div>
    )
  const data = card.data
  const readOnly = data.deleted || !canEdit

  return (
    <div className={styles.page}>
      <Link to={path('/risks')} className={styles.meta}>
        ← Реестр рисков
      </Link>
      <PageHead title={`${data.code} · ${data.name}`}>
        <Button
          variant="secondary"
          disabled={download.pending}
          onClick={() => void download.run(() => downloadPassport(data.code))}
        >
          Паспорт (DOCX)
        </Button>
        {readOnly ? null : (
          <>
            <Button variant="secondary" onClick={() => setDialog('status')}>
              Сменить статус
            </Button>
            <Button variant="text" onClick={() => setDialog('delete')}>
              Удалить риск
            </Button>
          </>
        )}
      </PageHead>
      <Card>
        <div className={styles.section}>
          <div className={styles.cardHead}>
            <ZoneChip code={data.current?.priority_code} zone={data.current?.zone_code} />
            {data.current ? <span className={styles.meta}>балл {data.current.score}</span> : null}
            <Chip tone="fixed">{data.status?.name ?? 'Без статуса'}</Chip>
            <FlagsBadge count={data.flag_count} kinds={data.flag_kinds} />
            {data.deleted ? <Chip tone="undefined">Удалён</Chip> : null}
            {data.owner_vacant ? <Chip tone="undefined">Владелец не назначен</Chip> : null}
            {data.no_plan ? <PlanGapChip gaps={data.plan_gaps} /> : null}
          </div>
          {data.no_plan ? <PlanGapsWarning gaps={data.plan_gaps} /> : null}
          {data.status_reason ? (
            <p className={styles.text}>Причина статуса: {data.status_reason}</p>
          ) : null}
          {data.decision_record || data.decision_meeting ? (
            <p className={styles.text}>
              Решение комитета:{' '}
              {data.decision_record ? `запись ${data.decision_record.code}` : null}
              {data.decision_record && data.decision_meeting ? ', ' : null}
              {data.decision_meeting
                ? `заседание ${dateRu(data.decision_meeting.meeting_date)}${
                    data.decision_meeting.protocol_ref
                      ? ` (${data.decision_meeting.protocol_ref})`
                      : ''
                  }`
                : null}
            </p>
          ) : null}
          {data.deleted ? (
            <p className={styles.text} role="status">
              Риск удалён {dateRu(data.deleted_at)}
              {data.deleted_by ? ` (${data.deleted_by})` : ''}: {dash(data.deleted_reason)}.
              Изменения недоступны.
            </p>
          ) : null}
        </div>
      </Card>

      <Tabs items={TABS} value={tab} onChange={setTab} label="Разделы карточки риска" />
      <CardTab
        tab={tab}
        card={data}
        reassessing={params.get('reassess') === '1'}
        onReassess={setReassess}
      />

      {dialog === 'status' ? <StatusModal card={data} onClose={() => setDialog(null)} /> : null}
      {dialog === 'delete' ? <DeleteModal card={data} onClose={() => setDialog(null)} /> : null}
    </div>
  )
}

const OWNER_FIELDS: FieldDef[] = [
  {
    name: 'owner_text',
    label: 'Владелец (должность)',
    kind: 'input',
    required: 'Укажите владельца',
    max: 2000,
    hint: ROLE_HINT,
  },
  { name: 'control_text', label: 'Внутренний контроль', kind: 'textarea', hint: ROLE_HINT },
  { name: 'oversight_text', label: 'Внешний надзор', kind: 'textarea', hint: ROLE_HINT },
]
const MEASURE_FIELDS: FieldDef[] = [
  { name: 'measures_text', label: 'Меры предупреждения (текст v3)', kind: 'textarea' },
]
const KRI_FIELDS: FieldDef[] = [{ name: 'kri_text', label: 'KRI (текст v3)', kind: 'textarea' }]
const LINK_FIELDS: FieldDef[] = [
  { name: 'links_text', label: 'Связи (текст v3)', kind: 'textarea' },
  { name: 'links_comment', label: 'Комментарий к связям', kind: 'textarea' },
]

function CardTab({
  tab,
  card,
  reassessing,
  onReassess,
}: {
  tab: string
  card: RiskCard
  reassessing: boolean
  onReassess: (open: boolean) => void
}) {
  if (tab === 'assessment')
    return <AssessmentTab card={card} reassessing={reassessing} onReassess={onReassess} />
  if (tab === 'owner') return <OwnerTab card={card} />
  if (tab === 'actions') return <ActionsTab card={card} />
  if (tab === 'kri') return <KriTab card={card} />
  if (tab === 'links') return <LinksTab card={card} />
  if (tab === 'processes') return <ProcessesTab card={card} />
  if (tab === 'flags') return <FlagsTab card={card} />
  if (tab === 'journal') return <JournalTab code={card.code} />
  return <DescriptionTab card={card} />
}

function DescriptionTab({ card }: { card: RiskCard }) {
  const sources = useDictionary('sources')
  const categories = useDictionary('categories')
  const origins = useDictionary('origins')
  const fields = useMemo<FieldDef[]>(
    () => [
      {
        name: 'name',
        label: 'Название',
        kind: 'textarea',
        required: 'Укажите название риска',
        max: 2000,
      },
      { name: 'source_id', label: 'Источник', kind: 'select', options: sources.options },
      { name: 'category_id', label: 'Категория', kind: 'select', options: categories.options },
      { name: 'origin_id', label: 'Происхождение', kind: 'select', options: origins.options },
      { name: 'scenario', label: 'Сценарий', kind: 'textarea' },
      { name: 'legal_basis', label: 'Нормативная база', kind: 'textarea' },
    ],
    [sources.options, categories.options, origins.options],
  )
  // Форма — после загрузки справочников: выпадающие списки должны знать текущие значения.
  if (!sources.data || !categories.data || !origins.data)
    return (
      <>
        <ErrorLine error={sources.error ?? categories.error ?? origins.error} />
        {sources.error || categories.error || origins.error ? null : <Loading />}
      </>
    )
  return (
    <RiskFieldsForm
      card={card}
      title="Описание"
      fields={fields}
      hint="Пометки [уточнить …], [разрыв …], [расхождение …] в тексте становятся флагами качества; флаг снимается правкой текста."
    />
  )
}

function OwnerTab({ card }: { card: RiskCard }) {
  return (
    <div className={styles.stack}>
      <OwnerPositions card={card} />
      <RiskFieldsForm
        card={card}
        title="Владелец и контроль (текст книги)"
        fields={OWNER_FIELDS}
        hint="У риска хранится должность; сотрудник — по действующему назначению на неё. Текст книги сопоставляется с должностями в разделе «Досопоставление»."
      />
    </div>
  )
}

function ActionsTab({ card }: { card: RiskCard }) {
  const locked = useRiskReadOnly(card)
  const path = useContourPath()
  const [creating, setCreating] = useState(false)
  // В кратком описании меры — только ключ должности; названия — из оргструктуры контура.
  const positions = usePositionOptions()
  const positionNames = useMemo(
    () => new Map(positions.options.map((o) => [o.value, o.label])),
    [positions.options],
  )
  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Мероприятия">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Мероприятия</h3>
            <div className={styles.toolbar}>
              <Link to={path(`/risk-actions?risk_code=${card.code}`)}>В реестре исполнения</Link>
              {locked ? null : (
                <Button variant="secondary" onClick={() => setCreating(true)}>
                  Добавить мероприятие
                </Button>
              )}
            </div>
          </div>
          <ResponsiveTable
            id="risk.card.actions"
            card={{ title: ['code', 'name'], summary: ['status', 'resp', 'due', 'overdue'] }}
            rows={card.actions}
            rowKey={(row) => String(row.id)}
            emptyText="Мероприятий нет"
            columns={[
              {
                key: 'code',
                header: 'Код',
                required: true,
                render: (row) => <Link to={path(`/risk-actions/${row.code}`)}>{row.code}</Link>,
              },
              { key: 'name', header: 'Мероприятие', required: true, render: (row) => row.name },
              { key: 'type', header: 'Тип', render: (row) => dash(row.action_type) },
              {
                key: 'status',
                header: 'Статус',
                render: (row) => <ActionStatusText status={row.status} />,
              },
              {
                key: 'resp',
                header: 'Ответственный',
                render: (row) =>
                  row.responsible_position_key ? (
                    (positionNames.get(row.responsible_position_key) ??
                    row.responsible_position_key)
                  ) : row.responsible_text ? (
                    `${row.responsible_text} (текст книги)`
                  ) : (
                    <Chip tone="undefined">Не назначен</Chip>
                  ),
              },
              { key: 'due', header: 'Срок', render: (row) => dateRu(row.due_plan) },
              {
                key: 'overdue',
                header: 'Просрочка',
                render: (row) => (row.overdue ? <Chip tone="undefined">Просрочено</Chip> : '—'),
              },
            ]}
          />
        </section>
      </Card>
      <RiskFieldsForm card={card} title="Меры (текст книги)" fields={MEASURE_FIELDS} />
      {creating ? (
        <CreateActionModal riskCode={card.code} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  )
}

function KriTab({ card }: { card: RiskCard }) {
  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Ключевые индикаторы риска">
          <h3 className={styles.sectionTitle}>Ключевые индикаторы риска</h3>
          <ResponsiveTable
            id="risk.card.kri"
            card={{ title: ['name'] }}
            rows={card.kri}
            rowKey={(row) => String(row.id)}
            emptyText="KRI нет"
            columns={[
              { key: 'name', header: 'Название', required: true, render: (row) => row.name },
              { key: 'formula', header: 'Формула', render: (row) => dash(row.formula) },
              { key: 'source', header: 'Источник', render: (row) => dash(row.source) },
              { key: 'period', header: 'Периодичность', render: (row) => dash(row.period) },
            ]}
          />
        </section>
      </Card>
      <RiskFieldsForm card={card} title="KRI (текст книги)" fields={KRI_FIELDS} />
    </div>
  )
}

function ProcessesTab({ card }: { card: RiskCard }) {
  return (
    <div className={styles.stack}>
      <ProcessLinks card={card} />
      <RiskFieldsForm card={card} title="Связи (текст книги)" fields={LINK_FIELDS} />
    </div>
  )
}

function FlagsTab({ card }: { card: RiskCard }) {
  const path = useContourPath()
  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Флаги качества">
          <h3 className={styles.sectionTitle}>Флаги качества</h3>
          <p className={styles.hint}>Флаг снимается правкой текста поля.</p>
          <ResponsiveTable<RiskFlag>
            id="risk.card.flags"
            card={{ title: ['field'], summary: ['kind', 'text'] }}
            rows={card.flags}
            rowKey={(row) => String(row.id)}
            emptyText="Открытых флагов нет"
            columns={[
              {
                key: 'field',
                header: 'Поле',
                required: true,
                render: (row) => fieldLabel(row.field),
              },
              {
                key: 'kind',
                header: 'Тип',
                render: (row) => <Chip tone="undefined">{flagLabel(row.kind)}</Chip>,
              },
              { key: 'text', header: 'Пометка', render: (row) => dash(row.text) },
              {
                key: 'import',
                header: 'Источник',
                render: (row) => (row.from_import ? 'Книга v3' : 'Правка'),
              },
            ]}
          />
        </section>
      </Card>
      <Card>
        <section className={styles.section} aria-label="Вопросы калибровки">
          <h3 className={styles.sectionTitle}>Вопросы калибровки</h3>
          <ResponsiveTable
            id="risk.card.questions"
            card={{ title: ['number', 'question'] }}
            rows={card.questions}
            rowKey={(row) => String(row.id)}
            emptyText="Связанных вопросов нет"
            columns={[
              { key: 'number', header: '№', required: true, render: (row) => row.number },
              { key: 'question', header: 'Вопрос', required: true, render: (row) => row.question },
              {
                key: 'status',
                header: 'Статус',
                render: (row) => (
                  <Chip tone={QUESTION_STATUS_TONES[row.status]}>
                    {QUESTION_STATUS_LABELS[row.status]}
                  </Chip>
                ),
              },
            ]}
          />
          <Link to={path('/questions')}>Все вопросы калибровки</Link>
        </section>
      </Card>
    </div>
  )
}

function JournalTab({ code }: { code: string }) {
  const journal = useQuery({ queryKey: RMK.journal(code), queryFn: () => fetchRiskJournal(code) })
  return (
    <Card>
      <section className={styles.section} aria-label="Журнал">
        <h3 className={styles.sectionTitle}>Журнал</h3>
        <ErrorLine error={journal.error} />
        {journal.isLoading ? <Loading /> : null}
        {journal.data ? (
          <div className={styles.scroll}>
            <ResponsiveTable<RiskJournalEntry>
              id="risk.card.journal"
              card={{ title: ['ts'], summary: ['entity', 'field', 'old', 'new'] }}
              rows={journal.data}
              rowKey={(row) => String(row.id)}
              emptyText="Записей нет"
              columns={[
                { key: 'ts', header: 'Когда', required: true, render: (row) => dateTimeRu(row.ts) },
                { key: 'user', header: 'Кто', render: (row) => dash(row.user) },
                {
                  key: 'entity',
                  header: 'Объект',
                  render: (row) => `${ENTITY_LABELS[row.entity] ?? row.entity} ${row.entity_key}`,
                },
                { key: 'field', header: 'Поле', render: (row) => fieldLabel(row.field) },
                {
                  key: 'old',
                  header: 'Было',
                  render: (row) => <span className={styles.clamp}>{dash(row.old_value)}</span>,
                },
                {
                  key: 'new',
                  header: 'Стало',
                  render: (row) => <span className={styles.clamp}>{dash(row.new_value)}</span>,
                },
                { key: 'comment', header: 'Комментарий', render: (row) => dash(row.comment) },
              ]}
            />
          </div>
        ) : null}
      </section>
    </Card>
  )
}

const deleteSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Укажите причину удаления')
    .max(2000, 'Не длиннее 2 000 символов'),
})

/** Мягкое удаление с причиной (FR-R-13): риск виден в реестре с «Показывать удалённые». */
function DeleteModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<{ reason: string }>({
    resolver: zodResolver(deleteSchema),
    defaultValues: { reason: '' },
  })
  const remove = useMutation({
    mutationFn: ({ reason }: { reason: string }) => deleteRisk(card.code, reason.trim()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Риск ${card.code} удалён`)
      navigate(path('/risks'))
    },
  })
  return (
    <Modal
      open
      title={`Удалить риск ${card.code}?`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-delete-form" disabled={remove.isPending}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-delete-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => remove.mutate(values))}
        noValidate
      >
        <p className={styles.text}>
          Риск скроется из реестра, его код не будет выдан повторно. Удалённый риск виден с отметкой
          «Показывать удалённые».
        </p>
        <TextArea label="Причина удаления" error={errors.reason?.message} {...register('reason')} />
        <ErrorLine error={remove.error} />
      </form>
    </Modal>
  )
}
