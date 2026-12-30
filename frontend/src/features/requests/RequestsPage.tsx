import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  fetchRequests,
  fetchRequestsStats,
  requestErrorText,
  downloadRequestsXlsx,
  RQK,
  type RequestFilters,
  type RequestListItem,
} from '../../api/requests'
import { MC_CALC_STUB } from '../../api/contour'
import { Button, Card, ControlPanel, Input, Metric } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { useContour } from '../contour/useContour'
import { useDownload } from '../useDownload'
import { fmtDate, fmtDelta, fmtFteDelta, fmtUnits } from './format'
import { useCanWrite } from './useCanWrite'
import styles from './Requests.module.css'

const PAGE_SIZE = 50
const FILTER_KEYS = ['date_from', 'date_to', 'object', 'initiator', 'q'] as const
/** Даты — в адресе (ссылку можно передать); свободный текст — только в состоянии экрана. */
const URL_KEYS = ['date_from', 'date_to'] as const
const TEXT_KEYS = ['object', 'initiator', 'q'] as const
type FilterKey = (typeof FILTER_KEYS)[number]
type TextKey = (typeof TEXT_KEYS)[number]
type Draft = Record<FilterKey, string>

const EMPTY: Draft = { date_from: '', date_to: '', object: '', initiator: '', q: '' }

export function RequestsPage() {
  const navigate = useNavigate()
  const canWrite = useCanWrite()
  const { path, calcEnabled } = useContour()
  const download = useDownload()
  const [params, setParams] = useSearchParams()

  // Свободный текст в адрес не пишется (может содержать сведения, которым не место в истории
  // и журналах прокси). Старая ссылка с ?q= / ?object= / ?initiator= — значение подхватывается
  // в состояние экрана, а из адреса убирается.
  const [text, setText] = useState<Record<TextKey, string>>(() => ({
    object: params.get('object') ?? '',
    initiator: params.get('initiator') ?? '',
    q: params.get('q') ?? '',
  }))
  useEffect(() => {
    if (!TEXT_KEYS.some((key) => params.has(key))) return
    const next = new URLSearchParams(params)
    for (const key of TEXT_KEYS) next.delete(key)
    setParams(next, { replace: true })
  }, [params, setParams])

  const filters: RequestFilters = {
    ...Object.fromEntries(URL_KEYS.map((key) => [key, params.get(key) ?? ''])),
    ...text,
  }
  const page = Math.max(1, Number(params.get('page')) || 1)
  const offset = (page - 1) * PAGE_SIZE
  const year = new Date().getFullYear()

  const [draft, setDraft] = useState<Draft>(() => ({ ...EMPTY, ...filters }))

  const { data, isLoading, error } = useQuery({
    queryKey: RQK.list(filters, PAGE_SIZE, offset),
    queryFn: () => fetchRequests(filters, PAGE_SIZE, offset),
  })
  const stats = useQuery({ queryKey: RQK.stats(year), queryFn: () => fetchRequestsStats(year) })

  const apply = (event: FormEvent) => {
    event.preventDefault()
    setText({ object: draft.object.trim(), initiator: draft.initiator.trim(), q: draft.q.trim() })
    const next = new URLSearchParams()
    for (const key of URL_KEYS) if (draft[key].trim()) next.set(key, draft[key].trim())
    setParams(next)
  }
  const reset = () => {
    setDraft(EMPTY)
    setText({ object: '', initiator: '', q: '' })
    setParams(new URLSearchParams())
  }
  const goToPage = (next: number) => {
    const query = new URLSearchParams(params)
    if (next > 1) query.set('page', String(next))
    else query.delete('page')
    setParams(query)
  }

  // Есть версия расчёта — открываем результат, иначе — форму запроса.
  const target = (row: RequestListItem) =>
    path(row.version_no ? `/requests/${row.id}/result` : `/requests/${row.id}/edit`)

  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const from = total === 0 ? 0 : offset + 1
  const to = Math.min(offset + PAGE_SIZE, total)

  return (
    <>
      <div className={styles.head}>
        <div className={styles.headText}>
          <span className="label">Реестр</span>
          <h2 className={styles.title}>Запросы на расчёт</h2>
        </div>
        <div className={styles.headActions}>
          <Button
            variant="secondary"
            disabled={download.pending}
            onClick={() => void download.run(() => downloadRequestsXlsx(filters))}
          >
            Выгрузить в Excel
          </Button>
          {canWrite && calcEnabled ? (
            <Button onClick={() => navigate(path('/requests/new'))}>Новый запрос</Button>
          ) : null}
        </div>
      </div>

      <div className={styles.cards3} aria-label="Показатели">
        <Card>
          <Metric
            label={`Запросов за ${year} год`}
            value={stats.data ? fmtUnits(stats.data.requests_in_year) : '—'}
            muted={!stats.data}
          />
        </Card>
        <Card className={styles.accent}>
          <Metric
            label="Суммарный прирост, шт. ед."
            value={stats.data ? fmtDelta(stats.data.total_delta_units) : '—'}
            delta={stats.data ? `${fmtFteDelta(stats.data.total_delta_fte)} FTE` : undefined}
            muted={!stats.data}
          />
        </Card>
        <Card tone="dark">
          <Metric
            label="Должностей без норматива"
            value={stats.data ? fmtUnits(stats.data.positions_undefined_norm) : '—'}
            muted={!stats.data}
          />
        </Card>
      </div>

      <ControlPanel active={FILTER_KEYS.filter((key) => filters[key]).length} onReset={reset}>
        <Card>
          <form className={styles.filters} onSubmit={apply} aria-label="Фильтры реестра">
            <Input
              label="Дата с"
              type="date"
              value={draft.date_from}
              onChange={(e) => setDraft({ ...draft, date_from: e.target.value })}
            />
            <Input
              label="Дата по"
              type="date"
              value={draft.date_to}
              onChange={(e) => setDraft({ ...draft, date_to: e.target.value })}
            />
            <Input
              label="Объект"
              value={draft.object}
              onChange={(e) => setDraft({ ...draft, object: e.target.value })}
            />
            <Input
              label="Инициатор"
              value={draft.initiator}
              onChange={(e) => setDraft({ ...draft, initiator: e.target.value })}
            />
            <Input
              label="Поиск"
              placeholder="Номер, объект, основание"
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
            <div className={styles.filterActions}>
              <Button type="submit">Применить</Button>
              <Button variant="text" onClick={reset}>
                Сбросить
              </Button>
            </div>
          </form>
        </Card>
      </ControlPanel>

      <Card>
        {error ? (
          <p role="alert" className={styles.error}>
            {requestErrorText(error)}
          </p>
        ) : isLoading ? (
          <p className={styles.muted}>Загружаем запросы…</p>
        ) : (
          <>
            <div className={styles.scroll}>
              <ResponsiveTable<RequestListItem>
                id="requests.list"
                card={{ summary: 'all' }}
                label="Запросы на расчёт"
                rows={data?.items ?? []}
                rowKey={(row) => String(row.id)}
                emptyText={
                  FILTER_KEYS.some((key) => filters[key])
                    ? 'По заданным фильтрам запросов не найдено.'
                    : calcEnabled
                      ? 'Запросов пока нет. Создайте первый запрос на расчёт.'
                      : `Запросов пока нет. ${MC_CALC_STUB}`
                }
                columns={[
                  {
                    key: 'number',
                    header: '№',
                    required: true,
                    render: (row) => (
                      <Link className={styles.link} to={target(row)}>
                        {row.number}
                      </Link>
                    ),
                  },
                  { key: 'date', header: 'Дата', render: (row) => fmtDate(row.request_date) },
                  {
                    key: 'object',
                    header: 'Объект',
                    required: true,
                    render: (row) => row.object_name,
                  },
                  { key: 'initiator', header: 'Инициатор', render: (row) => row.initiator || '—' },
                  {
                    key: 'versions',
                    header: 'Версий',
                    numeric: true,
                    render: (row) => fmtUnits(row.versions_count),
                  },
                  {
                    key: 'base',
                    header: 'База, шт. ед.',
                    numeric: true,
                    render: (row) => fmtUnits(row.units_s0),
                  },
                  {
                    key: 'total',
                    header: 'С объектом, шт. ед.',
                    numeric: true,
                    render: (row) => fmtUnits(row.units_s1),
                  },
                  {
                    key: 'delta',
                    header: 'Прирост, шт. ед.',
                    numeric: true,
                    render: (row) => fmtDelta(row.delta_units),
                  },
                  {
                    key: 'fte',
                    header: 'Прирост, FTE',
                    numeric: true,
                    render: (row) => fmtFteDelta(row.delta_fte),
                  },
                  {
                    key: 'open',
                    header: '',
                    render: (row) => (
                      <Link className={styles.link} to={path(`/requests/${row.id}/edit`)}>
                        Запрос
                      </Link>
                    ),
                  },
                ]}
              />
            </div>
            <nav className={styles.pager} aria-label="Страницы реестра">
              <span className={styles.muted}>
                {total === 0 ? 'Нет записей' : `Записи ${from}–${to} из ${fmtUnits(total)}`}
              </span>
              <Button variant="secondary" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
                Назад
              </Button>
              <span className={styles.muted}>
                Страница {page} из {pages}
              </span>
              <Button
                variant="secondary"
                disabled={page >= pages}
                onClick={() => goToPage(page + 1)}
              >
                Вперёд
              </Button>
            </nav>
          </>
        )}
      </Card>
    </>
  )
}
