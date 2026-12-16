import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { z } from 'zod'
import {
  createRecord,
  deleteMeeting,
  deleteRecord,
  fetchMeeting,
  fetchRisks,
  fetchSnapshot,
  patchMeeting,
  patchRecord,
  RMK,
  type RiskMeetingDetail,
  type RiskRecord,
  type RiskRecordPatch,
} from '../../../api/riskMatrix'
import { fetchMonthlyDraft, type RiskMonthlyDraft } from '../../../api/riskActions'
import { downloadMeetingPackage } from '../../../api/riskAnalytics'
import { Button, Card, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import { MeetingFields } from './CommitteePage'
import { meetingSchema, type MeetingValues } from './forms'
import { dash, dateRu, orNull, ROLE_HINT } from './model'
import { ErrorLine, Loading, PageHead, RiskGate, ZoneChip } from './shared'
import { useLegalEntities } from './hooks'
import styles from './Risk.module.css'
import { useCanEdit } from '../../useCanEdit'

/** Карточка заседания комитета (FR-R-10): данные, снимок и записи K-NNN. */
export function MeetingPage() {
  const { meetingId = '' } = useParams()
  return (
    <RiskGate title="Заседание комитета">
      <Meeting id={Number(meetingId)} />
    </RiskGate>
  )
}

function Meeting({ id }: { id: number }) {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const meeting = useQuery({
    queryKey: RMK.meeting(id),
    queryFn: () => fetchMeeting(id),
    enabled: Number.isInteger(id) && id > 0,
  })
  const [record, setRecord] = useState<RiskRecord | 'new' | null>(null)
  const [removing, setRemoving] = useState(false)
  const download = useDownload()
  const back = (
    <Link to={path('/committee')} className={styles.meta}>
      ← Комитет по рискам
    </Link>
  )
  if (meeting.isLoading)
    return (
      <div className={styles.page}>
        {back}
        <Loading text="Загружаем заседание…" />
      </div>
    )
  if (!meeting.data)
    return (
      <div className={styles.page}>
        {back}
        <PageHead title="Заседание комитета" />
        <ErrorLine error={meeting.error} />
      </div>
    )
  const data = meeting.data
  return (
    <div className={styles.page}>
      {back}
      <PageHead title={`Заседание ${dateRu(data.meeting_date)}`}>
        {data.snapshot_id === null ? (
          <span className={styles.meta} id="meeting-package-hint">
            Пакет недоступен: у заседания нет снимка
          </span>
        ) : null}
        <Button
          variant="secondary"
          disabled={data.snapshot_id === null || download.pending}
          aria-describedby={data.snapshot_id === null ? 'meeting-package-hint' : undefined}
          onClick={() => void download.run(() => downloadMeetingPackage(data.id))}
        >
          Пакет к комитету (ZIP)
        </Button>
        {canEdit ? (
          <Button variant="text" onClick={() => setRemoving(true)}>
            Удалить заседание
          </Button>
        ) : null}
      </PageHead>
      <MeetingForm meeting={data} />
      <SnapshotCard meeting={data} />
      <Card>
        <section className={styles.section} aria-label="Записи комитета">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Записи комитета</h3>
            {canEdit ? (
              <Button variant="secondary" onClick={() => setRecord('new')}>
                Добавить запись
              </Button>
            ) : null}
          </div>
          <div className={styles.scroll}>
            <ResponsiveTable<RiskRecord>
              id="risk.meeting.records"
              card={{
                title: ['code', 'risk'],
                summary: ['priority', 'status', 'due', 'escalation'],
              }}
              rows={data.items}
              rowKey={(row) => row.code}
              emptyText="Записей нет"
              columns={[
                { key: 'code', header: 'Запись', required: true, render: (row) => row.code },
                {
                  key: 'risk',
                  header: 'Риск',
                  required: true,
                  render: (row) =>
                    row.risk_code ? (
                      <Link to={path(`/risks/${row.risk_code}`)}>{row.risk_code}</Link>
                    ) : (
                      '—'
                    ),
                },
                {
                  key: 'priority',
                  header: 'Приоритет',
                  render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
                },
                {
                  key: 'current',
                  header: 'Сейчас',
                  render: (row) =>
                    row.current_priority_code ? (
                      <ZoneChip code={row.current_priority_code} zone={row.current_zone_code} />
                    ) : (
                      '—'
                    ),
                },
                {
                  key: 'event',
                  header: 'Событие',
                  render: (row) => <span className={styles.clamp}>{dash(row.event)}</span>,
                },
                {
                  key: 'entity',
                  header: 'Юрлицо',
                  render: (row) => dash(row.legal_entity_name ?? row.legal_entity_text),
                },
                { key: 'status', header: 'Статус', render: (row) => dash(row.status) },
                {
                  key: 'plan',
                  header: 'План',
                  render: (row) => <span className={styles.clamp}>{dash(row.plan_text)}</span>,
                },
                { key: 'due', header: 'Срок', render: (row) => dash(row.due_text) },
                {
                  key: 'result',
                  header: 'Результат за месяц',
                  render: (row) => <span className={styles.clamp}>{dash(row.monthly_result)}</span>,
                },
                { key: 'escalation', header: 'Эскалация', render: (row) => dash(row.escalation) },
                ...(canEdit
                  ? [
                      {
                        key: 'edit',
                        header: '',
                        render: (row: RiskRecord) => (
                          <Button variant="text" onClick={() => setRecord(row)}>
                            Изменить
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        </section>
      </Card>
      {record ? (
        <RecordModal
          meeting={data}
          record={record === 'new' ? null : record}
          onClose={() => setRecord(null)}
        />
      ) : null}
      {removing ? <DeleteMeetingModal meeting={data} onClose={() => setRemoving(false)} /> : null}
    </div>
  )
}

function MeetingForm({ meeting }: { meeting: RiskMeetingDetail }) {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const toast = useToast()
  const initial: MeetingValues = {
    meeting_date: meeting.meeting_date ?? '',
    protocol_ref: meeting.protocol_ref ?? '',
    participants: meeting.participants ?? '',
  }
  const form = useForm<MeetingValues>({
    resolver: zodResolver(meetingSchema),
    defaultValues: initial,
    values: initial,
  })
  const save = useMutation({
    mutationFn: (values: MeetingValues) =>
      patchMeeting(meeting.id, {
        meeting_date: values.meeting_date,
        protocol_ref: orNull(values.protocol_ref),
        participants: orNull(values.participants),
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(RMK.meeting(meeting.id), updated)
      await queryClient.invalidateQueries({ queryKey: RMK.meetings })
      toast.show('Заседание сохранено')
    },
  })
  return (
    <Card>
      <form
        className={styles.section}
        aria-label="Данные заседания"
        onSubmit={form.handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <h3 className={styles.sectionTitle}>Данные заседания</h3>
        <fieldset className={styles.fieldset} disabled={!canEdit}>
          <div className={styles.form}>
            <MeetingFields form={form} />
          </div>
        </fieldset>
        {canEdit ? (
          <>
            <div className={styles.toolbar}>
              <Button type="submit" disabled={!form.formState.isDirty || save.isPending}>
                {save.isPending ? 'Сохраняем…' : 'Сохранить'}
              </Button>
            </div>
            <p className={styles.hint}>Снимок заседания при правке не меняется.</p>
          </>
        ) : null}
        <ErrorLine error={save.error} />
      </form>
    </Card>
  )
}

function SnapshotCard({ meeting }: { meeting: RiskMeetingDetail }) {
  const id = meeting.snapshot_id
  const snapshot = useQuery({
    queryKey: RMK.snapshot(id ?? 0),
    queryFn: () => fetchSnapshot(id ?? 0),
    enabled: id !== null,
  })
  return (
    <Card>
      <section className={styles.section} aria-label="Снимок матрицы">
        <h3 className={styles.sectionTitle}>Снимок матрицы</h3>
        {id === null ? <p className={styles.meta}>Снимка нет.</p> : null}
        <ErrorLine error={snapshot.error} />
        {snapshot.data ? (
          <>
            <p className={styles.text}>
              На {dateRu(snapshot.data.snapshot_date)} · методология версии{' '}
              {dash(snapshot.data.version_number)} · рисков {snapshot.data.risks}: зелёных{' '}
              {snapshot.data.zones.green}, жёлтых {snapshot.data.zones.yellow}, оранжевых{' '}
              {snapshot.data.zones.orange}, красных {snapshot.data.zones.red}
            </p>
            <details>
              <summary className={styles.meta}>Риски в снимке</summary>
              <div className={styles.scroll}>
                <ResponsiveTable
                  id="risk.meeting.snapshot"
                  card={{ title: ['code', 'name'] }}
                  rows={snapshot.data.items}
                  rowKey={(row) => row.code}
                  columns={[
                    { key: 'code', header: 'Код', required: true, render: (row) => row.code },
                    { key: 'name', header: 'Название', required: true, render: (row) => row.name },
                    {
                      key: 'priority',
                      header: 'Приоритет',
                      render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
                    },
                    { key: 'status', header: 'Статус', render: (row) => dash(row.status) },
                    {
                      key: 'target',
                      header: 'Целевая',
                      render: (row) =>
                        row.target_probability_code && row.target_level
                          ? `${row.target_probability_code}${row.target_level}`
                          : '—',
                    },
                  ]}
                />
              </div>
            </details>
          </>
        ) : null}
      </section>
    </Card>
  )
}

const recordSchema = z.object({
  risk_code: z.string().regex(/^R-\d{1,4}$/, 'Выберите риск'),
  registered_on: z
    .string()
    .refine((raw) => raw === '' || /^\d{4}-\d{2}-\d{2}$/.test(raw), 'Дата — ДД.ММ.ГГГГ'),
  event: z.string().max(5000, 'Не длиннее 5 000 символов'),
  legal_entity_id: z.string(),
  owner_text: z.string().max(2000, 'Не длиннее 2 000 символов'),
  status: z.string().max(100, 'Не длиннее 100 символов'),
  plan_text: z.string().max(5000, 'Не длиннее 5 000 символов'),
  due_text: z.string().max(300, 'Не длиннее 300 символов'),
  monthly_result: z.string().max(5000, 'Не длиннее 5 000 символов'),
  escalation: z.string().max(300, 'Не длиннее 300 символов'),
})
type RecordValues = z.infer<typeof recordSchema>

/** Запись комитета K-NNN: код выдаёт сервер, приоритет фиксируется по текущей оценке риска. */
function RecordModal({
  meeting,
  record,
  onClose,
}: {
  meeting: RiskMeetingDetail
  record: RiskRecord | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const risks = useQuery({
    queryKey: RMK.list('sort=code'),
    queryFn: () => fetchRisks('sort=code'),
  })
  // Юрлицо записи показываем, даже если оно уже не действует.
  const marked = useMemo(
    () =>
      record?.legal_entity_id
        ? [
            {
              id: record.legal_entity_id,
              name: record.legal_entity_name ?? record.legal_entity_text ?? '',
              sort: 0,
              coefficient: null,
              is_active: true,
            },
          ]
        : [],
    [record],
  )
  const entities = useLegalEntities(marked)
  const initial: RecordValues = {
    risk_code: record?.risk_code ?? '',
    registered_on: record?.registered_on ?? '',
    event: record?.event ?? '',
    legal_entity_id: record?.legal_entity_id ? String(record.legal_entity_id) : '',
    owner_text: record?.owner_text ?? '',
    status: record?.status ?? '',
    plan_text: record?.plan_text ?? '',
    due_text: record?.due_text ?? '',
    monthly_result: record?.monthly_result ?? '',
    escalation: record?.escalation ?? '',
  }
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: RMK.meeting(meeting.id) })
    await queryClient.invalidateQueries({ queryKey: RMK.records })
    await queryClient.invalidateQueries({ queryKey: RMK.meetings })
  }
  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<RecordValues>({
    resolver: zodResolver(recordSchema),
    defaultValues: initial,
  })
  // Черновик «Результата за месяц» (FR-A-11): подставляется в поле, сохраняет — PATCH записи.
  // Уже введённый текст черновик заменяет только после подтверждения.
  const [pendingDraft, setPendingDraft] = useState<string | null>(null)
  const applyDraft = (text: string) => {
    setValue('monthly_result', text, { shouldDirty: true, shouldValidate: true })
    setPendingDraft(null)
  }
  const draft = useMutation({
    mutationFn: () => fetchMonthlyDraft(record?.code ?? ''),
    onSuccess: (data) => {
      const current = getValues('monthly_result').trim()
      if (current && current !== data.draft.trim()) setPendingDraft(data.draft)
      else applyDraft(data.draft)
    },
  })
  const save = useMutation({
    mutationFn: (values: RecordValues) => {
      const body: RiskRecordPatch = {
        risk_code: values.risk_code,
        registered_on: values.registered_on || null,
        event: orNull(values.event),
        legal_entity_id: values.legal_entity_id ? Number(values.legal_entity_id) : null,
        owner_text: orNull(values.owner_text),
        status: orNull(values.status),
        plan_text: orNull(values.plan_text),
        due_text: orNull(values.due_text),
        monthly_result: orNull(values.monthly_result),
        escalation: orNull(values.escalation),
      }
      if (!record)
        return createRecord({ ...body, risk_code: values.risk_code, meeting_id: meeting.id })
      // Правка: только изменённые поля — смена риска перефиксирует приоритет записи.
      const changed = Object.fromEntries(
        (Object.keys(initial) as Array<keyof RecordValues>)
          .filter((key) => values[key].trim() !== initial[key].trim())
          .map((key) => [key, body[key]]),
      ) as RiskRecordPatch
      return Object.keys(changed).length === 0
        ? Promise.resolve(record)
        : patchRecord(record.code, changed)
    },
    onSuccess: async (saved) => {
      await invalidate()
      toast.show(
        `Запись ${saved.code} сохранена${saved.priority_code ? `, приоритет ${saved.priority_code}` : ''}`,
      )
      onClose()
    },
  })
  const remove = useMutation({
    mutationFn: () => deleteRecord(record?.code ?? ''),
    onSuccess: async () => {
      await invalidate()
      toast.show(`Запись ${record?.code} удалена`)
      onClose()
    },
  })
  const title = record ? `Запись ${record.code}` : 'Новая запись комитета'
  // Выпадающие списки — после загрузки: иначе не покажут текущий риск и юрлицо записи.
  const ready = risks.data !== undefined && !entities.isLoading

  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      actions={
        <>
          {record ? (
            <Button variant="text" disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? 'Удаляем…' : 'Удалить запись'}
            </Button>
          ) : null}
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-record-form" disabled={!ready || save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      {ready ? (
        <form
          id="risk-record-form"
          className={styles.form}
          onSubmit={handleSubmit((values) => save.mutate(values))}
          noValidate
        >
          {record ? null : (
            <p className={styles.hint}>
              Код K-NNN выдаётся автоматически; приоритет фиксируется по текущей оценке риска.
            </p>
          )}
          <div className={styles.grid}>
            <Select
              label="Риск"
              options={[
                { value: '', label: 'Не выбран' },
                ...(risks.data?.items ?? []).map((risk) => ({
                  value: risk.code,
                  label: `${risk.code} · ${risk.current?.priority_code ?? '—'} · ${risk.name}`,
                })),
              ]}
              error={errors.risk_code?.message}
              {...register('risk_code')}
            />
            <Input
              label="Дата регистрации"
              type="date"
              error={errors.registered_on?.message}
              {...register('registered_on')}
            />
            <Select
              label="Юрлицо"
              options={[{ value: '', label: 'Не указано' }, ...entities.options]}
              {...register('legal_entity_id')}
            />
            <Input label="Статус записи" error={errors.status?.message} {...register('status')} />
            <Input label="Срок" error={errors.due_text?.message} {...register('due_text')} />
            <Input
              label="Эскалация"
              placeholder={ROLE_HINT}
              error={errors.escalation?.message}
              {...register('escalation')}
            />
          </div>
          <TextArea label="Событие" error={errors.event?.message} {...register('event')} />
          <Input
            label="Ответственный"
            placeholder={ROLE_HINT}
            error={errors.owner_text?.message}
            {...register('owner_text')}
          />
          <TextArea
            label="Превентивные меры / план"
            error={errors.plan_text?.message}
            {...register('plan_text')}
          />
          <TextArea
            label="Результат за месяц"
            error={errors.monthly_result?.message}
            {...register('monthly_result')}
          />
          {record ? (
            <div className={styles.section}>
              <div className={styles.toolbar}>
                <Button
                  variant="secondary"
                  disabled={draft.isPending}
                  onClick={() => draft.mutate()}
                >
                  {draft.isPending ? 'Собираем…' : 'Черновик результата за месяц'}
                </Button>
                <span className={styles.hint}>
                  Из статусов мероприятий записи; текст можно поправить перед сохранением.
                </span>
              </div>
              {pendingDraft !== null ? (
                <div className={styles.bulkBar} role="alert" aria-label="Заменить текст черновиком">
                  <span>В поле уже есть текст. Заменить его черновиком?</span>
                  <Button variant="secondary" onClick={() => applyDraft(pendingDraft)}>
                    Заменить
                  </Button>
                  <Button variant="text" onClick={() => setPendingDraft(null)}>
                    Оставить текст
                  </Button>
                </div>
              ) : null}
              {draft.data ? <DraftLists draft={draft.data} /> : null}
              <ErrorLine error={draft.error} />
            </div>
          ) : null}
          <ErrorLine error={save.error ?? remove.error} />
        </form>
      ) : (
        <>
          <ErrorLine error={risks.error ?? entities.error} />
          {risks.error || entities.error ? null : <Loading />}
        </>
      )}
    </Modal>
  )
}

function DraftLists({ draft }: { draft: RiskMonthlyDraft }) {
  const line = (a: RiskMonthlyDraft['done'][number]) =>
    `${a.code} · ${a.name} · срок ${dateRu(a.due_plan)}${a.due_fact ? `, факт ${dateRu(a.due_fact)}` : ''}`
  return (
    <div className={styles.hintBox} role="status" aria-label="Мероприятия черновика">
      <span>Выполнено и подтверждено: {draft.done.length}</span>
      {draft.done.length > 0 ? (
        <ul>
          {draft.done.map((a) => (
            <li key={a.code}>{line(a)}</li>
          ))}
        </ul>
      ) : null}
      <span>Просрочено: {draft.overdue.length}</span>
      {draft.overdue.length > 0 ? (
        <ul>
          {draft.overdue.map((a) => (
            <li key={a.code}>{line(a)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function DeleteMeetingModal({
  meeting,
  onClose,
}: {
  meeting: RiskMeetingDetail
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const remove = useMutation({
    mutationFn: () => deleteMeeting(meeting.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.meetings })
      queryClient.removeQueries({ queryKey: RMK.meeting(meeting.id) })
      toast.show('Заседание удалено')
      navigate(path('/committee'))
    },
  })
  return (
    <Modal
      open
      title="Удалить заседание?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={styles.text}>
        Удалить можно только заседание без записей, на которое не ссылаются решения по рискам.
        Снимок матрицы останется.
      </p>
      <ErrorLine error={remove.error} />
    </Modal>
  )
}
