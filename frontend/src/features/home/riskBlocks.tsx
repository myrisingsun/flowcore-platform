import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import type {
  HomeCommittee,
  HomeExecution,
  HomeHeatCell,
  HomeLinking,
  HomeMeeting,
  HomeMyTasks,
  HomeNotifications,
  HomeRiskRegister,
} from '../../api/home'
import { Chip } from '../../components'
import { cx } from '../../components/cx'
import {
  IconActions,
  IconBell,
  IconCommittee,
  IconFlag,
  IconLinking,
  IconMyTasks,
  IconRiskMap,
  IconRiskRegister,
  IconUploads,
} from '../../components/icons'
import { RISK_IMPORT_HASH } from '../../components/Sidebar'
import { useContourPath } from '../contour/useContour'
import { isZone, ZONE_ORDER, zoneLabel, zoneTone } from '../risk/methodology/model'
import { fmtDate, fmtInt, fmtShare, plural } from './format'
import { blockNote } from './blockNote'
import { Bar, HomeCard, InnerLink, KeyNumber, Stat } from './parts'
import styles from './Home.module.css'

const risksWord = (n: number) => plural(n, ['риск', 'риска', 'рисков'])

/** Книга рисков не загружена: вместо блоков рисков — переход к загрузке матрицы v3. */
export function RisksNotLoaded() {
  const path = useContourPath()
  return (
    <HomeCard
      title="Книга рисков не загружена"
      icon={<IconUploads />}
      to={path(`/imports${RISK_IMPORT_HASH}`)}
      label="Книга рисков не загружена: открыть загрузку матрицы рисков"
      wide
    >
      <p className={styles.note}>
        Загрузите матрицу рисков v3 в разделе «Загрузки» — здесь появятся реестр по зонам, тепловая
        карта, исполнение мероприятий и задачи.
      </p>
    </HomeCard>
  )
}

/** Ошибка сводки рисков целиком (risks.error). */
export function RisksFailed({ error }: { error: string | null }) {
  const path = useContourPath()
  return (
    <HomeCard
      title="Риски"
      icon={<IconRiskRegister />}
      to={path('/risks')}
      label="Риски: открыть реестр рисков"
      wide
    >
      {blockNote({ available: false, error: error ?? 'сервис недоступен' }, '')}
    </HomeCard>
  )
}

/** «Риски»: всего, полоса зон и переходы в реестр по зоне. */
export function RisksBlock({ data }: { data: HomeRiskRegister | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Реестр рисков пуст')
  const zones = data?.by_zone
  return (
    <HomeCard
      title="Риски"
      icon={<IconRiskRegister />}
      to={path('/risks')}
      label="Риски: открыть реестр рисков"
      tone="dark"
      wide
    >
      {note ??
        (data && (
          <div className={styles.stack}>
            <KeyNumber
              label="Рисков в реестре"
              value={data.total}
              format={fmtInt}
              hint={zones && zones.none > 0 ? `${zones.none} без оценки` : undefined}
            />
            {zones ? (
              <>
                <Bar
                  label={`Риски по зонам: ${ZONE_ORDER.map((z) => `${zoneLabel(z)} ${zones[z]}`).join(', ')}, без оценки ${zones.none}`}
                  segments={[
                    ...ZONE_ORDER.map((zone) => ({
                      key: zone,
                      value: zones[zone],
                      tone: `risk_${zone}`,
                      label: zoneLabel(zone),
                    })),
                    { key: 'none', value: zones.none, tone: 'none', label: 'Без оценки' },
                  ]}
                />
                <div className={styles.chips} role="group" aria-label="Риски по зонам">
                  {ZONE_ORDER.map((zone) => (
                    <InnerLink
                      key={zone}
                      to={path(`/risks?zone=${zone}`)}
                      className={styles.chipLink}
                      label={`${zoneLabel(zone)}: ${zones[zone]} ${risksWord(zones[zone])} — открыть реестр`}
                    >
                      <Chip tone={zoneTone(zone)}>{`${zoneLabel(zone)} · ${zones[zone]}`}</Chip>
                    </InnerLink>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        ))}
    </HomeCard>
  )
}

/** Мини-тепловая карта 5×5: строки — уровни 1→5 сверху вниз, колонки — вероятность A→E. */
export function HeatmapBlock({ data }: { data: HomeRiskRegister | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Нет оценённых рисков')
  return (
    <HomeCard
      title="Тепловая карта"
      icon={<IconRiskMap />}
      to={path('/risk-analytics?tab=heatmap')}
      label="Тепловая карта: открыть аналитику рисков"
      wide
    >
      {note ?? (data && <MiniHeatmap cells={data.heatmap} outside={data.heatmap_outside} />)}
    </HomeCard>
  )
}

function MiniHeatmap({ cells, outside }: { cells: HomeHeatCell[]; outside: number }) {
  const path = useContourPath()
  const byCode = new Map(cells.map((cell) => [cell.code, cell]))
  const columns = [...new Set(cells.map((cell) => cell.probability_code))].sort((a, b) =>
    a.localeCompare(b),
  )
  const levels = [...new Set(cells.map((cell) => cell.level))].sort((a, b) => a - b)
  const find = (p: string, level: number) =>
    cells.find((cell) => cell.probability_code === p && cell.level === level) ??
    byCode.get(`${p}${level}`)
  return (
    <div className={styles.heat}>
      <div
        className={styles.heatGrid}
        role="group"
        aria-label="Тепловая карта 5×5: строки — уровень последствий, колонки — вероятность"
        style={{ gridTemplateColumns: `auto repeat(${columns.length}, minmax(0, 1fr))` }}
      >
        <span className={styles.heatAxis} aria-hidden="true" />
        {columns.map((code) => (
          <span key={code} className={styles.heatAxis}>
            {code}
          </span>
        ))}
        {levels.map((level) => (
          <Fragment key={level}>
            <span className={styles.heatAxis}>{level}</span>
            {columns.map((p) => {
              const cell = find(p, level)
              const zone = isZone(cell?.zone_code) ? cell?.zone_code : undefined
              const count = cell?.count ?? 0
              const code = cell?.code ?? `${p}${level}`
              if (count === 0)
                return (
                  <span
                    key={code}
                    className={cx(styles.heatCell, styles.heatEmpty)}
                    data-zone={zone}
                    title={`${code}: рисков нет`}
                  >
                    <span className="visually-hidden">{`${code}: рисков нет`}</span>
                  </span>
                )
              return (
                <Link
                  key={code}
                  to={path(`/risks?priority=${encodeURIComponent(code)}`)}
                  className={cx(styles.inner, styles.heatCell)}
                  data-zone={zone}
                  aria-label={`${code}: ${count} ${risksWord(count)}, зона: ${zoneLabel(zone)} — открыть реестр`}
                  title={code}
                >
                  {count}
                </Link>
              )
            })}
          </Fragment>
        ))}
      </div>
      <div className={styles.heatSide}>
        <div className={styles.legend} aria-label="Зоны">
          {ZONE_ORDER.map((zone) => (
            <span key={zone} className={styles.legendItem}>
              <span className={cx(styles.legendSwatch, styles[`risk_${zone}`])} />
              {zoneLabel(zone)}
            </span>
          ))}
        </div>
        <span className={styles.caption}>{`Вне карты (без оценки): ${outside}`}</span>
      </div>
    </div>
  )
}

/** «Без плана»: риски без плана мероприятий → реестр с фильтром no_plan. */
export function NoPlanBlock({ data }: { data: HomeRiskRegister | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Реестр рисков пуст')
  return (
    <HomeCard
      title="Без плана"
      icon={<IconRiskRegister />}
      to={path('/risks?no_plan=true')}
      label={`Риски без плана мероприятий${data ? `: ${data.no_plan}` : ''} — открыть реестр`}
      tone="accent"
    >
      {note ??
        (data && (
          <KeyNumber
            label="Рисков без плана"
            value={data.no_plan}
            format={fmtInt}
            hint={`из ${fmtInt(data.total)}`}
          />
        ))}
    </HomeCard>
  )
}

/** «Исполнение»: доля в срок, просрочено, без ответственного. */
export function ExecutionBlock({ data }: { data: HomeExecution | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Мероприятий пока нет')
  const share = data?.on_time_share ?? null
  return (
    <HomeCard
      title="Исполнение"
      icon={<IconActions />}
      to={path('/risk-actions')}
      label="Исполнение: открыть реестр исполнения"
    >
      {note ??
        (data && (
          <div className={styles.stack}>
            <KeyNumber
              label="Доля в срок"
              value={share}
              format={fmtShare}
              hint={`из ${fmtInt(data.total)} мероприятий`}
            />
            {share !== null ? (
              <Bar
                label={`Доля мероприятий в срок: ${fmtShare(share)}`}
                segments={[
                  { key: 'on-time', value: share, tone: 'fill', label: 'В срок' },
                  { key: 'rest', value: 1 - share, tone: 'none', label: 'Не в срок' },
                ]}
              />
            ) : null}
            <div className={styles.stats}>
              <Stat
                label="просрочено"
                value={data.overdue}
                format={fmtInt}
                alert
                to={path('/risk-actions?overdue=true')}
                linkLabel={`Просрочено мероприятий: ${data.overdue} — открыть реестр исполнения`}
              />
              <Stat
                label="без ответственного"
                value={data.without_responsible}
                format={fmtInt}
                alert
                to={path('/risk-actions?has_responsible=false')}
                linkLabel={`Без ответственного: ${data.without_responsible} — открыть реестр исполнения`}
              />
            </div>
          </div>
        ))}
    </HomeCard>
  )
}

/** «Мои задачи»: счётчики экрана «Мои задачи». */
export function MyTasksBlock({ data }: { data: HomeMyTasks | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Задач нет')
  const counts = data?.counts
  return (
    <HomeCard
      title="Мои задачи"
      icon={<IconMyTasks />}
      to={path('/my-tasks')}
      label="Мои задачи: открыть"
    >
      {note ??
        (counts ? (
          <div className={styles.stack}>
            <KeyNumber
              label="Мои мероприятия"
              value={counts.actions}
              format={fmtInt}
              hint={data?.scope === 'positions' ? 'по моим должностям' : 'все в контуре'}
            />
            <div className={styles.stats}>
              <Stat label="просрочено" value={counts.overdue} format={fmtInt} alert />
              <Stat label="переоценить" value={counts.reassess} format={fmtInt} />
              <Stat label="неназначенные" value={counts.unassigned} format={fmtInt} />
              <Stat label="ждут подтверждения" value={counts.confirmations} format={fmtInt} />
            </div>
          </div>
        ) : (
          <p className={styles.note}>Задач нет</p>
        ))}
    </HomeCard>
  )
}

/** «Комитет»: ближайшее и последнее заседание. */
export function CommitteeBlock({ data }: { data: HomeCommittee | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Заседаний пока нет')
  return (
    <HomeCard
      title="Комитет"
      icon={<IconCommittee />}
      to={path('/committee')}
      label="Комитет по рискам: открыть заседания"
    >
      {note ??
        (data && (
          <div className={styles.stack}>
            <Meeting caption="Ближайшее" meeting={data.upcoming} empty="не назначено" />
            <Meeting caption="Последнее" meeting={data.last} empty="ещё не было" />
          </div>
        ))}
    </HomeCard>
  )
}

function Meeting({
  caption,
  meeting,
  empty,
}: {
  caption: string
  meeting: HomeMeeting | null
  empty: string
}) {
  const path = useContourPath()
  if (!meeting)
    return (
      <div className={styles.meeting}>
        <span className={cx('label', styles.keyLabel)}>{caption}</span>
        <span className={cx(styles.meetingDate, styles.muted)}>{empty}</span>
      </div>
    )
  const records = `${meeting.records} ${plural(meeting.records, ['запись', 'записи', 'записей'])}`
  return (
    <InnerLink
      to={path(`/committee/${meeting.id}`)}
      className={styles.meeting}
      label={`${caption} заседание ${fmtDate(meeting.meeting_date)}: открыть`}
    >
      <span className={cx('label', styles.keyLabel)}>{caption}</span>
      <span className={styles.meetingDate}>{fmtDate(meeting.meeting_date)}</span>
      <span className={styles.caption} title={meeting.protocol_ref ?? undefined}>
        {meeting.protocol_ref ? `${meeting.protocol_ref} · ${records}` : records}
      </span>
    </InnerLink>
  )
}

/** «Уведомления»: непрочитанные. */
export function NotificationsBlock({ data }: { data: HomeNotifications | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Уведомлений нет')
  return (
    <HomeCard
      title="Уведомления"
      icon={<IconBell />}
      to={path('/risk-notifications')}
      label={`Уведомления${data?.available ? `: непрочитанных ${data.unread}` : ''} — открыть`}
    >
      {note ?? (data && <KeyNumber label="Непрочитанных" value={data.unread} format={fmtInt} />)}
    </HomeCard>
  )
}

const LINK_GROUPS: Array<{ key: keyof NonNullable<HomeLinking['unmatched']>; label: string }> = [
  { key: 'owners', label: 'Владельцы' },
  { key: 'controls', label: 'Контроль' },
  { key: 'responders', label: 'Кто реагирует' },
  { key: 'processes', label: 'Процессы' },
  { key: 'legal_entities', label: 'Юрлица' },
]

/** «Досопоставление»: несопоставленный текст книги по группам. */
export function LinkingBlock({ data }: { data: HomeLinking | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Нет данных для досопоставления')
  const unmatched = data?.unmatched
  const total = unmatched ? LINK_GROUPS.reduce((sum, g) => sum + unmatched[g.key], 0) : 0
  const groups = unmatched ? LINK_GROUPS.filter((g) => unmatched[g.key] > 0) : []
  return (
    <HomeCard
      title="Досопоставление"
      icon={<IconLinking />}
      to={path('/linking')}
      label="Досопоставление: открыть"
    >
      {note ?? (
        <div className={styles.stack}>
          <KeyNumber
            label="Несопоставлено"
            value={unmatched ? total : null}
            format={fmtInt}
            hint={unmatched && total === 0 ? 'всё сопоставлено' : undefined}
          />
          {groups.length > 0 ? (
            <ul className={styles.pairs}>
              {groups.map((g) => (
                <li key={g.key}>
                  <InnerLink
                    to={path(`/linking?group=${g.key}`)}
                    className={styles.pair}
                    label={`${g.label}: несопоставлено ${unmatched?.[g.key]} — открыть`}
                  >
                    <span className={styles.pairLabel}>{g.label}</span>
                    <span className={styles.pairValue}>{unmatched?.[g.key]}</span>
                  </InnerLink>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </HomeCard>
  )
}

/** «Флаги и вопросы»: пометки качества и вопросы калибровки. */
export function FlagsBlock({ data }: { data: HomeRiskRegister | null }) {
  const path = useContourPath()
  const note = blockNote(data, 'Реестр рисков пуст')
  return (
    <HomeCard
      title="Флаги и вопросы"
      icon={<IconFlag />}
      to={path('/flags')}
      label="Флаги качества: открыть"
    >
      {note ??
        (data && (
          <div className={cx(styles.stats, styles.statsColumn)}>
            <Stat
              label="открытых флагов"
              value={data.open_flags}
              format={fmtInt}
              alert
              to={path('/flags')}
              linkLabel={`Открытых флагов качества: ${data.open_flags} — открыть`}
            />
            <Stat
              label="рисков с флагами"
              value={data.risks_with_flags}
              format={fmtInt}
              to={path('/risks?has_flags=true')}
              linkLabel={`Рисков с флагами: ${data.risks_with_flags} — открыть реестр`}
            />
            <Stat
              label="открытых вопросов"
              value={data.open_questions}
              format={fmtInt}
              to={path('/questions?status=open')}
              linkLabel={`Открытых вопросов калибровки: ${data.open_questions} — открыть`}
            />
          </div>
        ))}
    </HomeCard>
  )
}
