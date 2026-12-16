import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { cancelJob, fetchJobs, JK, type Job } from '../../api/jobs'
import { errorText } from '../../api/reference'
import { Button, Card, Chip, useToast } from '../../components'
import type { CardLayout, Column } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { fmtDateTime } from '../home/format'
import { JobProgress } from './JobProgress'
import {
  ACTIVE_POLL_MS,
  fmtDay,
  FORMAT_LABELS,
  IDLE_POLL_MS,
  isActive,
  isExpired,
  progressText,
  STATUS_TONES,
  statusText,
  withoutLink,
} from './model'
import { useJobDownload } from './useJobDownload'
import styles from './Jobs.module.css'
import { useCanEdit } from '../useCanEdit'

const CARD: CardLayout<Job> = {
  title: ['scope'],
  summary: ['status', 'progress', 'format'],
}

interface Actions {
  canceling: boolean
  /** Нет — без отмены (гость, ADR-22) */
  onCancel: ((job: Job) => void) | null
  downloading: boolean
  isGone: (id: string) => boolean
  onDownload: (job: Job) => void
}

function columns(actions: Actions): Column<Job>[] {
  return [
    { key: 'scope', header: 'Область', required: true, render: (job) => job.scope_label },
    { key: 'format', header: 'Формат', render: (job) => FORMAT_LABELS[job.format] },
    {
      key: 'status',
      header: 'Статус',
      render: (job) => (
        <span className={styles.cell}>
          <Chip tone={STATUS_TONES[job.status]}>{statusText(job)}</Chip>
          {job.status === 'failed' && job.error ? (
            <span className={styles.errorText}>{job.error}</span>
          ) : null}
          {job.status === 'done' && withoutLink(job) > 0 ? (
            <span className={styles.meta}>{`Без связи: ${withoutLink(job)}`}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'progress',
      header: 'Прогресс',
      render: (job) => (isActive(job) ? <JobProgress job={job} /> : progressText(job)),
    },
    { key: 'created', header: 'Создано', render: (job) => fmtDateTime(job.created_at) },
    {
      key: 'finished',
      header: 'Завершено',
      render: (job) =>
        job.finished_at ? (
          <span className={styles.cell}>
            <span>{fmtDateTime(job.finished_at)}</span>
            {job.status === 'done' &&
            job.expires_at &&
            job.result_name &&
            !isExpired(job.expires_at) ? (
              <span className={styles.meta}>{`Хранится до ${fmtDay(job.expires_at)}`}</span>
            ) : null}
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'actions',
      header: '',
      render: (job) => <JobActions job={job} actions={actions} />,
    },
  ]
}

/**
 * «Отменить» — в очереди; «Скачать» — готовое с результатом в пределах срока хранения, иначе
 * «Результат удалён» (файла нет, 410 или срок истёк).
 */
function JobActions({ job, actions }: { job: Job; actions: Actions }) {
  const { onCancel } = actions
  if (job.status === 'queued')
    return onCancel ? (
      <Button
        variant="text"
        aria-label={`Отменить: ${job.scope_label}`}
        disabled={actions.canceling}
        onClick={() => onCancel(job)}
      >
        Отменить
      </Button>
    ) : null
  if (job.status !== 'done') return null
  if (!job.result_name || actions.isGone(job.id) || isExpired(job.expires_at))
    return <span className={styles.meta}>Результат удалён</span>
  return (
    <Button
      variant="secondary"
      aria-label={`Скачать: ${job.scope_label}`}
      disabled={actions.downloading}
      onClick={() => actions.onDownload(job)}
    >
      Скачать
    </Button>
  )
}

/**
 * «Администрирование → Задания» (спринт 29): задания очереди текущего контура — пакеты
 * должностных инструкций. Место в очереди и прогресс обновляются, пока есть задания в очереди и
 * в работе; задание в очереди отменяется, готовое скачивается (результат хранится 7 дней).
 * Гость — просмотр и скачивание, без отмены (ADR-22).
 */
export function JobsPage() {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const toast = useToast()
  const list = useQuery({
    queryKey: JK.list,
    queryFn: fetchJobs,
    refetchInterval: (query) => (query.state.data?.some(isActive) ? ACTIVE_POLL_MS : IDLE_POLL_MS),
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: JK.all })
  const cancel = useMutation({
    mutationFn: (job: Job) => cancelJob(job.id),
    onSuccess: async () => {
      toast.show('Задание отменено')
      await refresh()
    },
    onError: async (error) => {
      toast.show(errorText(error))
      await refresh()
    },
  })
  const download = useJobDownload()
  const actions: Actions = {
    canceling: cancel.isPending,
    onCancel: canEdit ? (job) => cancel.mutate(job) : null,
    downloading: download.pending,
    isGone: download.isGone,
    onDownload: (job) => void download.run(job.id, job.result_name),
  }

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Администрирование</span>
          <h2 className={styles.title}>Задания</h2>
        </div>
      </div>
      <p className={styles.hint}>
        Формирование должностных инструкций со страницы «Юридические должности». Задания выполняются
        по очереди; результат хранится 7 дней.
      </p>
      {list.data ? (
        <Card className={styles.tableWrap}>
          <ResponsiveTable<Job>
            id="jobs.list"
            label="Задания"
            card={CARD}
            rowKey={(job) => job.id}
            rows={list.data}
            emptyText={
              canEdit
                ? 'Заданий пока нет — сформируйте ДИ на странице «Юридические должности»'
                : 'Заданий пока нет'
            }
            columns={columns(actions)}
          />
        </Card>
      ) : list.isLoading ? (
        <p className={styles.meta} role="status">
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
