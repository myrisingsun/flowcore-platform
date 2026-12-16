import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchActiveJobs,
  fetchJobNotifications,
  JK,
  readAllJobNotifications,
  readJobNotification,
  type Job,
  type UserNotification,
} from '../../api/jobs'
import { errorText } from '../../api/reference'
import { Button } from '../../components'
import { IconBell } from '../../components/icons'
import { cx } from '../../components/cx'
import { useContourPath } from '../contour/useContour'
import { fmtDateTime } from '../home/format'
import { FeedPanel } from '../risk/actions/NotificationBell'
import { useRiskFeed } from '../risk/actions/useRiskFeed'
// оформление колокольчика и ленты — общее с лентой модуля рисков
import feedStyles from '../risk/actions/Actions.module.css'
import { JobProgress } from './JobProgress'
import { ACTIVE_POLL_MS, FORMAT_LABELS, IDLE_POLL_MS, isExpired, statusText } from './model'
import { useJobDownload } from './useJobDownload'
import styles from './Jobs.module.css'

/**
 * Задания в очереди и в работе: пока они есть — опрос раз в 3 с, иначе раз в минуту. Задание
 * пропало из активных (готово, ошибка, отмена) — уведомления и страница «Задания» перечитываются
 * сразу, не дожидаясь своего опроса.
 */
function useActiveJobs() {
  const queryClient = useQueryClient()
  const active = useQuery({
    queryKey: JK.active,
    queryFn: fetchActiveJobs,
    refetchInterval: (query) => (query.state.data?.length ? ACTIVE_POLL_MS : IDLE_POLL_MS),
  })
  const seen = useRef<string[]>([])
  useEffect(() => {
    if (!active.data) return
    const ids = active.data.map((job) => job.id)
    const finished = seen.current.some((id) => !ids.includes(id))
    seen.current = ids
    if (!finished) return
    void queryClient.invalidateQueries({ queryKey: JK.notifications })
    void queryClient.invalidateQueries({ queryKey: JK.list })
  }, [active.data, queryClient])
  return active
}

/**
 * Общий колокольчик в шапке (спринт 29, ADR-18): у любой роли контура — задания (место в
 * очереди, прогресс) и уведомления о них; в контуре с модулем рисков — и лента рисков (FR-A-09).
 * Гость только читает (ADR-22).
 * Счётчик — непрочитанные обеих лент. Клавиатура и фокус — как у ленты рисков: фокус в ленту
 * при открытии, Esc и уход фокуса или щелчок мимо закрывают.
 */
export function HeaderBell({ risk }: { risk: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const active = useActiveJobs()
  const jobFeed = useQuery({
    queryKey: JK.notifications,
    queryFn: fetchJobNotifications,
    refetchInterval: IDLE_POLL_MS,
    staleTime: 30_000,
  })
  const riskFeed = useRiskFeed(risk)
  const unread = (jobFeed.data?.unread ?? 0) + (risk ? (riskFeed.data?.unread ?? 0) : 0)
  // При открытии фокус — в ленту.
  useEffect(() => {
    if (open) panel.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    // Esc — на уровне документа: фокус мог потеряться (кнопка прочтения стала неактивной).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const close = () => setOpen(false)
  return (
    <div
      ref={root}
      className={feedStyles.bell}
      onBlur={(event) => {
        // Фокус ушёл из колокольчика и ленты (Tab дальше) — лента закрывается.
        const next = event.relatedTarget as Node | null
        if (open && next && !root.current?.contains(next)) setOpen(false)
      }}
    >
      <button
        ref={button}
        type="button"
        className={feedStyles.bellButton}
        aria-label={unread > 0 ? `Уведомления: непрочитанных ${unread}` : 'Уведомления'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <IconBell />
        {unread > 0 ? (
          <span className={feedStyles.badge} aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label="Лента уведомлений"
          tabIndex={-1}
          className={feedStyles.feed}
        >
          <JobsPart
            jobs={active.data ?? []}
            items={jobFeed.data?.items ?? []}
            unread={jobFeed.data?.unread ?? 0}
            error={active.error ?? jobFeed.error}
            onNavigate={close}
          />
          {risk ? (
            <section className={styles.part} aria-label="Уведомления по рискам">
              <span className="label">Риски</span>
              <FeedPanel
                items={riskFeed.data?.items ?? []}
                unread={riskFeed.data?.unread ?? 0}
                error={riskFeed.error}
                onNavigate={close}
              />
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Задания в очереди и в работе, уведомления о готовых и с ошибкой; «Скачать» готового, а после
 * 410 или по истечении срока хранения — «Результат удалён».
 */
function JobsPart({
  jobs,
  items,
  unread,
  error,
  onNavigate,
}: {
  jobs: Job[]
  items: UserNotification[]
  unread: number
  error: unknown
  onNavigate: () => void
}) {
  // Отметка «прочитано» — своя лента уведомлений, доступна всем ролям, включая гостя (ADR-22).
  const path = useContourPath()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: JK.notifications })
  const readOne = useMutation({ mutationFn: readJobNotification, onSuccess: refresh })
  const readAll = useMutation({ mutationFn: readAllJobNotifications, onSuccess: refresh })
  const download = useJobDownload()
  const shownError = error ?? readOne.error ?? readAll.error
  return (
    <section className={styles.part} aria-label="Задания">
      <div className={styles.partHead}>
        <span className="label">Задания</span>
        <Link to={path('/jobs')} onClick={onNavigate}>
          Все задания
        </Link>
      </div>
      {jobs.length > 0 ? (
        <ul className={feedStyles.feedList} aria-label="Задания в работе">
          {jobs.map((job) => (
            <li key={job.id} className={feedStyles.feedItem}>
              <span className={feedStyles.feedTitle}>{job.scope_label}</span>
              <span className={styles.meta}>
                {`${FORMAT_LABELS[job.format]} · ${statusText(job)}`}
              </span>
              {job.status === 'running' ? <JobProgress job={job} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className={feedStyles.feedHead}>
        <span className="label">{unread > 0 ? `Непрочитанных: ${unread}` : 'Всё прочитано'}</span>
        <Button
          variant="text"
          aria-label="Прочитать все уведомления о заданиях"
          disabled={unread === 0 || readAll.isPending}
          onClick={() => readAll.mutate()}
        >
          Прочитать все
        </Button>
      </div>
      {shownError ? (
        <p role="alert" className={styles.error}>
          {errorText(shownError)}
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className={styles.meta}>Уведомлений о заданиях нет</p>
      ) : (
        <ul className={feedStyles.feedList} aria-label="Уведомления о заданиях">
          {items.map((item) => (
            <li key={item.id} className={cx(feedStyles.feedItem, !item.read && feedStyles.unread)}>
              <span className={feedStyles.feedTitle}>{item.title}</span>
              <span className={feedStyles.feedBody}>{item.body}</span>
              <span className={styles.itemActions}>
                <span className={styles.meta}>{fmtDateTime(item.created_at)}</span>
                {item.kind === 'job_done' && item.job_id ? (
                  download.isGone(item.job_id) || isExpired(item.expires_at) ? (
                    <span className={styles.meta}>Результат удалён</span>
                  ) : (
                    <Button
                      variant="text"
                      aria-label={`Скачать: ${item.title}`}
                      disabled={download.pending}
                      onClick={() => item.job_id && download.run(item.job_id, null)}
                    >
                      Скачать
                    </Button>
                  )
                ) : null}
                {item.read ? null : (
                  <Button
                    variant="text"
                    aria-label={`Отметить прочитанным: ${item.title}`}
                    disabled={readOne.isPending}
                    onClick={() => readOne.mutate(item.id)}
                  >
                    Прочитано
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
