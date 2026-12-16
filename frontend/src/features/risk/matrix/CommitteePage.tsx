import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { Link, useNavigate } from 'react-router-dom'
import {
  createMeeting,
  createSnapshot,
  fetchMeetings,
  fetchSnapshots,
  RMK,
  type RiskMeeting,
  type RiskSnapshotBrief,
} from '../../../api/riskMatrix'
import { downloadSnapshotsCompare } from '../../../api/riskExport'
import { downloadSnapshotPackage } from '../../../api/riskAnalytics'
import { Button, Card, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { useDownload } from '../../useDownload'
import {
  meetingSchema,
  snapshotSchema,
  todayIso,
  type MeetingValues,
  type SnapshotValues,
} from './forms'
import { dash, dateRu, dateTimeRu, orNull, PARTICIPANTS_HINT } from './model'
import { ErrorLine, Loading, PageHead, RiskGate } from './shared'
import styles from './Risk.module.css'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Комитет по рискам'

/** «Риски → Комитет» (FR-R-09, FR-R-10): заседания со снимком матрицы и ручные снимки. */
export function CommitteePage() {
  return (
    <RiskGate title={TITLE}>
      <Committee />
    </RiskGate>
  )
}

const zonesText = (zones: RiskSnapshotBrief['zones']) =>
  `зелёных ${zones.green}, жёлтых ${zones.yellow}, оранжевых ${zones.orange}, красных ${zones.red}`

function Committee() {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const download = useDownload()
  const [creating, setCreating] = useState(false)
  const [snapshotting, setSnapshotting] = useState(false)
  const [comparing, setComparing] = useState(false)
  const meetings = useQuery({ queryKey: RMK.meetings, queryFn: fetchMeetings })
  const snapshots = useQuery({ queryKey: RMK.snapshots, queryFn: fetchSnapshots })
  return (
    <div className={styles.page}>
      <PageHead title={TITLE}>
        {canEdit ? (
          <Button variant="accent" onClick={() => setCreating(true)}>
            Новое заседание
          </Button>
        ) : null}
      </PageHead>
      <Card>
        <section className={styles.section} aria-label="Заседания">
          <h3 className={styles.sectionTitle}>Заседания</h3>
          <ErrorLine error={meetings.error} />
          {meetings.isLoading ? <Loading /> : null}
          {meetings.data ? (
            <ResponsiveTable<RiskMeeting>
              id="risk.committee.meetings"
              label="Заседания"
              rows={meetings.data}
              rowKey={(row) => String(row.id)}
              emptyText="Заседаний ещё нет"
              columns={[
                {
                  key: 'date',
                  header: 'Дата',
                  required: true,
                  render: (row) => (
                    <Link to={path(`/committee/${row.id}`)}>{dateRu(row.meeting_date)}</Link>
                  ),
                },
                { key: 'protocol', header: 'Протокол', render: (row) => dash(row.protocol_ref) },
                {
                  key: 'participants',
                  header: 'Участники',
                  render: (row) => <span className={styles.clamp}>{dash(row.participants)}</span>,
                },
                { key: 'records', header: 'Записей', numeric: true, render: (row) => row.records },
                {
                  key: 'snapshot',
                  header: 'Снимок',
                  render: (row) => (row.snapshot_date ? `на ${dateRu(row.snapshot_date)}` : '—'),
                },
              ]}
            />
          ) : null}
        </section>
      </Card>
      <Card>
        <section className={styles.section} aria-label="Снимки матрицы">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Снимки матрицы</h3>
            <div className={styles.toolbar}>
              <Button
                variant="secondary"
                disabled={(snapshots.data?.length ?? 0) < 2}
                onClick={() => setComparing(true)}
              >
                Сравнить снимки
              </Button>
              {canEdit ? (
                <Button variant="secondary" onClick={() => setSnapshotting(true)}>
                  Сделать снимок
                </Button>
              ) : null}
            </div>
          </div>
          <p className={styles.hint}>
            Снимок — неизменяемая копия рисков, оценок и версии методологии на дату; правки рисков
            после снимка его не меняют. Снимок комитета создаётся вместе с заседанием.
          </p>
          <ErrorLine error={snapshots.error} />
          {snapshots.data ? (
            <ResponsiveTable<RiskSnapshotBrief>
              id="risk.committee.snapshots"
              label="Снимки матрицы"
              card={{ title: ['date'], summary: ['kind', 'risks', 'package'] }}
              rows={snapshots.data}
              rowKey={(row) => String(row.id)}
              emptyText="Снимков ещё нет"
              columns={[
                {
                  key: 'date',
                  header: 'Дата',
                  required: true,
                  render: (row) => dateRu(row.snapshot_date),
                },
                {
                  key: 'kind',
                  header: 'Вид',
                  render: (row) => (row.kind === 'committee' ? 'Заседание' : 'Вручную'),
                },
                {
                  key: 'version',
                  header: 'Методология',
                  render: (row) => dash(row.version_number),
                },
                { key: 'risks', header: 'Рисков', numeric: true, render: (row) => row.risks },
                { key: 'zones', header: 'По зонам', render: (row) => zonesText(row.zones) },
                { key: 'created', header: 'Создан', render: (row) => dateTimeRu(row.created_at) },
                {
                  key: 'package',
                  header: 'Пакет',
                  render: (row) => (
                    <Button
                      variant="text"
                      disabled={download.pending}
                      aria-label={`Пакет к комитету (ZIP) по снимку на ${dateRu(row.snapshot_date)}`}
                      onClick={() => void download.run(() => downloadSnapshotPackage(row.id))}
                    >
                      Пакет к комитету (ZIP)
                    </Button>
                  ),
                },
              ]}
            />
          ) : null}
        </section>
      </Card>
      {creating ? <MeetingModal onClose={() => setCreating(false)} /> : null}
      {snapshotting ? <SnapshotModal onClose={() => setSnapshotting(false)} /> : null}
      {comparing && snapshots.data ? (
        <CompareModal snapshots={snapshots.data} onClose={() => setComparing(false)} />
      ) : null}
    </div>
  )
}

/** Сравнение двух снимков в Excel (FR-E-06): строка на риск из любого снимка с видом изменения. */
function CompareModal({
  snapshots,
  onClose,
}: {
  snapshots: RiskSnapshotBrief[]
  onClose: () => void
}) {
  const download = useDownload()
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const same = a !== '' && a === b
  const options = [
    { value: '', label: 'Выберите снимок' },
    ...snapshots.map((s) => ({
      value: String(s.id),
      label: `на ${dateRu(s.snapshot_date)} · ${s.kind === 'committee' ? 'заседание' : 'вручную'}`,
    })),
  ]
  return (
    <Modal
      open
      title="Сравнить снимки"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!a || !b || same || download.pending}
            onClick={() =>
              void download.run(async () => {
                await downloadSnapshotsCompare(Number(a), Number(b))
                onClose()
              })
            }
          >
            Скачать сравнение
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <Select
          label="Было"
          value={a}
          options={options}
          onChange={(event) => setA(event.target.value)}
        />
        <Select
          label="Стало"
          value={b}
          options={options}
          error={same ? 'Выберите два разных снимка' : undefined}
          onChange={(event) => setB(event.target.value)}
        />
      </div>
    </Modal>
  )
}

/** Поля заседания: дата, протокол, участники (должности и органы, без ФИО). */
export function MeetingFields({ form }: { form: UseFormReturn<MeetingValues> }) {
  const {
    register,
    formState: { errors },
  } = form
  return (
    <>
      <Input
        label="Дата заседания"
        type="date"
        error={errors.meeting_date?.message}
        {...register('meeting_date')}
      />
      <Input
        label="Протокол"
        placeholder="№ протокола"
        error={errors.protocol_ref?.message}
        {...register('protocol_ref')}
      />
      <TextArea
        label="Участники"
        hint={PARTICIPANTS_HINT}
        error={errors.participants?.message}
        {...register('participants')}
      />
    </>
  )
}

/** Ручной снимок матрицы (вид manual) на дату не позже сегодняшней. */
function SnapshotModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const today = todayIso()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SnapshotValues>({
    resolver: zodResolver(snapshotSchema),
    defaultValues: { snapshot_date: today },
  })
  const create = useMutation({
    mutationFn: (values: SnapshotValues) => createSnapshot(values.snapshot_date),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: RMK.snapshots })
      toast.show(`Снимок на ${dateRu(created.snapshot_date)} создан: рисков ${created.risks}`)
      onClose()
    },
  })
  return (
    <Modal
      open
      title="Ручной снимок матрицы"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-snapshot-form" disabled={create.isPending}>
            {create.isPending ? 'Фиксируем…' : 'Сделать снимок'}
          </Button>
        </>
      }
    >
      <form
        id="risk-snapshot-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => create.mutate(values))}
        noValidate
      >
        <Input
          label="Дата снимка"
          type="date"
          max={today}
          error={errors.snapshot_date?.message}
          {...register('snapshot_date')}
        />
        <p className={styles.hint}>
          Снимок фиксирует текущие риски и оценки. Снимок комитета создаётся вместе с заседанием.
        </p>
        <ErrorLine error={create.error} />
      </form>
    </Modal>
  )
}

function MeetingModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const form = useForm<MeetingValues>({
    resolver: zodResolver(meetingSchema),
    defaultValues: { meeting_date: '', protocol_ref: '', participants: '' },
  })
  const create = useMutation({
    mutationFn: (values: MeetingValues) =>
      createMeeting({
        meeting_date: values.meeting_date,
        protocol_ref: orNull(values.protocol_ref),
        participants: orNull(values.participants),
      }),
    onSuccess: async (meeting) => {
      queryClient.setQueryData(RMK.meeting(meeting.id), meeting)
      await queryClient.invalidateQueries({ queryKey: RMK.meetings })
      await queryClient.invalidateQueries({ queryKey: RMK.snapshots })
      toast.show(`Заседание ${dateRu(meeting.meeting_date)} создано, снимок матрицы зафиксирован`)
      navigate(path(`/committee/${meeting.id}`))
    },
  })
  return (
    <Modal
      open
      title="Новое заседание комитета"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-meeting-form" disabled={create.isPending}>
            {create.isPending ? 'Создаём…' : 'Создать'}
          </Button>
        </>
      }
    >
      <form
        id="risk-meeting-form"
        className={styles.form}
        onSubmit={form.handleSubmit((values) => create.mutate(values))}
        noValidate
      >
        <p className={styles.hint}>Вместе с заседанием фиксируется снимок матрицы на его дату.</p>
        <MeetingFields form={form} />
        <ErrorLine error={create.error} />
      </form>
    </Modal>
  )
}
