import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  fetchProcessOwners,
  PK,
  type ProcessOwnerRow,
  type ProcessOwnerUnmatched,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Card, ControlPanel, Input, ResponsiveTable, type Column } from '../../components'
import { cx } from '../../components/cx'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useContour } from '../contour/useContour'
import { plural } from '../home/format'
import mStyles from '../maturity/Maturity.module.css'
import { filterOwners, filterUnmatched, ownerSummary } from './filter'
import styles from './ProcessOwners.module.css'

const UNMATCHED_TITLE = 'Не сопоставлены с оргструктурой'
const UNMATCHED_NOTE =
  'Владелец задан текстом или должности нет в последней загрузке оргструктуры. Назначьте должность в карточке процесса'

type TableRow =
  | { kind: 'group'; key: string; title: string }
  | { kind: 'owner'; key: string; row: ProcessOwnerRow }

type UnmatchedRow = { key: string; item: ProcessOwnerUnmatched }

/**
 * «Владельцы процессов» (спринт 48): сотрудники и должности по оргструктуре с процессами, которыми
 * они владеют. ФИО — всем ролям (ADR-07), ответ no-store. Строка поиска — только состояние
 * страницы: не в адресе, не в localStorage и не в консоли.
 */
export function ProcessOwnersPage() {
  const { path } = useContour()
  const narrow = usePhoneLayout()
  const [query, setQuery] = useState('')
  const owners = useQuery({ queryKey: PK.owners, queryFn: fetchProcessOwners })
  const data = owners.data

  const summary = useMemo(() => (data ? ownerSummary(data) : null), [data])
  const tableRows = useMemo<TableRow[]>(() => {
    if (!data) return []
    const out: TableRow[] = []
    // Ключи — по порядку: у сотрудников одной должности общий owner_key, названия групп могут повторяться.
    filterOwners(data, query).forEach((group, g) => {
      out.push({ kind: 'group', key: `g:${g}`, title: group.title })
      group.rows.forEach((row, r) => out.push({ kind: 'owner', key: `o:${g}:${r}`, row }))
    })
    return out
  }, [data, query])
  // Ключи — по порядку: в них нет ни ФИО, ни текста владельца.
  const unmatchedRows = useMemo<UnmatchedRow[]>(
    () =>
      data
        ? filterUnmatched(data.unmatched, query).map((item, i) => ({ key: `u:${i}`, item }))
        : [],
    [data, query],
  )

  const processes = (list: { number: string; name: string }[]): ReactNode => (
    <ul className={styles.processes}>
      {list.map((p) => (
        <li key={p.number}>
          <Link
            className={styles.link}
            to={path(`/processes?process=${encodeURIComponent(p.number)}`)}
          >
            {p.number} {p.name}
          </Link>
        </li>
      ))}
    </ul>
  )

  // ячейки — по верхнему краю: у владельца с длинным списком процессов ФИО остаётся в начале строки
  const columns: Column<TableRow>[] = [
    {
      key: 'fio',
      header: 'ФИО',
      className: cx(styles.top, styles.fio),
      render: (r) =>
        r.kind === 'group' ? (
          <span className={styles.groupTitle}>{r.title}</span>
        ) : (
          (r.row.fio ?? <span className={styles.vacancy}>вакансия</span>)
        ),
    },
    {
      key: 'position',
      header: 'Должность',
      className: styles.top,
      render: (r) => (r.kind === 'owner' ? r.row.position : null),
    },
    {
      key: 'department',
      header: 'Подразделение',
      className: styles.top,
      render: (r) => (r.kind === 'owner' ? `${r.row.department} › ${r.row.block}` : null),
    },
    {
      key: 'processes',
      header: 'Процессы',
      className: styles.top,
      render: (r) => (r.kind === 'owner' ? processes(r.row.processes) : null),
    },
  ]

  const unmatchedColumns: Column<UnmatchedRow>[] = [
    { key: 'owner', header: 'Владелец', className: styles.top, render: (r) => r.item.owner },
    {
      key: 'processes',
      header: 'Процессы',
      className: styles.top,
      render: (r) => processes(r.item.processes),
    },
  ]

  const cardTitle = (r: TableRow): ReactNode =>
    r.kind === 'group'
      ? columns[0].render(r)
      : (r.row.fio ?? <span className={styles.vacancy}>вакансия</span>)

  const empty =
    data && data.rows.length === 0 && data.unmatched.length === 0
      ? 'Владельцы процессов не назначены. Назначьте владельца в карточке процесса'
      : 'Ничего не найдено'

  return (
    <>
      <div className={mStyles.head}>
        <div className={mStyles.headText}>
          <span className="label">Процессы</span>
          <h2 className={mStyles.title}>Владельцы процессов</h2>
        </div>
      </div>

      {owners.isError ? (
        <Card>
          <div className={styles.failed}>
            <p role="alert">{errorText(owners.error)}</p>
            <Button variant="secondary" onClick={() => void owners.refetch()}>
              Повторить
            </Button>
          </div>
        </Card>
      ) : null}
      {owners.isLoading ? (
        <>
          <ControlPanel active={0} />
          <p className={styles.note}>Загрузка…</p>
        </>
      ) : null}
      {data && summary ? (
        <>
          {data.import === null ? (
            <p className={styles.note} role="status">
              Оргструктура не загружена — владельцы не сопоставлены
            </p>
          ) : null}
          <ControlPanel active={Number(query.trim() !== '')}>
            <div className={styles.toolbar}>
              <Input
                className={styles.search}
                label="Поиск по ФИО, должности или процессу"
                type="search"
                autoComplete="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <span className={cx(styles.summary, !narrow && 'field-row-action')}>
                {summary.people}{' '}
                {plural(summary.people, ['сотрудник', 'сотрудника', 'сотрудников'])}
                {' · '}
                {summary.processes}{' '}
                {plural(summary.processes, ['процесс', 'процесса', 'процессов'])}
              </span>
            </div>
          </ControlPanel>
          {tableRows.length > 0 || unmatchedRows.length === 0 ? (
            <Card>
              <ResponsiveTable<TableRow>
                label="Владельцы процессов"
                columns={columns}
                rows={tableRows}
                rowKey={(r) => r.key}
                // группа «департамент › блок» — строка во всю ширину (на телефоне — карточка группы)
                groupHeader={(r) => (r.kind === 'group' ? r.title : undefined)}
                isGroup={(r) => r.kind === 'group'}
                card={{ title: cardTitle, omit: ['fio'], summary: 'all' }}
                emptyText={empty}
              />
            </Card>
          ) : null}
          {unmatchedRows.length > 0 ? (
            <Card className={styles.section}>
              <div>
                <h3 className={styles.sectionTitle}>{UNMATCHED_TITLE}</h3>
                <p className={styles.groupNote}>{UNMATCHED_NOTE}</p>
              </div>
              <ResponsiveTable<UnmatchedRow>
                label={UNMATCHED_TITLE}
                columns={unmatchedColumns}
                rows={unmatchedRows}
                rowKey={(r) => r.key}
                card={{ title: (r) => r.item.owner, omit: ['owner'], summary: 'all' }}
              />
            </Card>
          ) : null}
        </>
      ) : null}
    </>
  )
}
