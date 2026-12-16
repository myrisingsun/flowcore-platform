import type {
  HomeAudit,
  HomeItSystems,
  HomeProcesses,
  HomeRequestItem,
  HomeRequests,
  HomeStructure,
} from '../../api/home'
import {
  IconItSystems,
  IconLog,
  IconProcesses,
  IconRequests,
  IconStructure,
} from '../../components/icons'
import { cx } from '../../components/cx'
import { useContourPath } from '../contour/useContour'
import { MaturityZoneChip } from '../maturity/MaturityChip'
import { fmtAvg, fmtDate, fmtDateTime, fmtDelta, fmtFteDelta, fmtInt, plural } from './format'
import { blockNote } from './blockNote'
import { Bar, HomeCard, InnerLink, KeyNumber, Num, Stat } from './parts'
import styles from './Home.module.css'

const BU_TOP = 4

/** «Расчёт численности» (Застройщик): показатели за год и последние 5 запросов. */
export function RequestsBlock({ data }: { data: HomeRequests }) {
  const path = useContourPath()
  const note = blockNote(data, 'Запросов на расчёт пока нет')
  const year = data.year ?? new Date().getFullYear()
  return (
    <HomeCard
      title="Расчёт численности"
      icon={<IconRequests />}
      to={path('/requests')}
      label="Расчёт численности: открыть реестр запросов"
      tone="dark"
      wide
    >
      {note ?? (
        <div className={styles.split}>
          <div className={styles.stack}>
            <KeyNumber
              label={`Запросов за ${year} год`}
              value={data.requests_in_year}
              format={fmtInt}
            />
            <div className={styles.stats}>
              <Stat
                label="прирост, шт. ед."
                value={data.total_delta_units}
                format={fmtDelta}
                animate={false}
              />
              <Stat
                label="прирост, FTE"
                value={data.total_delta_fte}
                format={fmtFteDelta}
                animate={false}
              />
              <Stat
                label="должностей без норматива"
                value={data.positions_undefined_norm}
                format={fmtInt}
                alert
              />
            </div>
          </div>
          <div className={styles.stack}>
            <span className={cx('label', styles.keyLabel)}>Последние запросы</span>
            {data.latest.length === 0 ? (
              <p className={styles.note}>Запросов ещё нет</p>
            ) : (
              <ol className={styles.list}>
                {data.latest.map((item) => (
                  <li key={item.id}>
                    <LatestRequest item={item} />
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </HomeCard>
  )
}

function LatestRequest({ item }: { item: HomeRequestItem }) {
  const path = useContourPath()
  const to =
    item.latest_version_id !== null
      ? path(`/versions/${item.latest_version_id}`)
      : path(`/requests/${item.id}/result`)
  const version = item.version_no !== null ? `, версия ${item.version_no}` : ''
  return (
    <InnerLink
      to={to}
      className={styles.row}
      label={`Запрос ${item.number} «${item.object_name}»${version}: открыть результат расчёта`}
    >
      <span className={styles.rowMain}>
        <span className={styles.rowTitle} title={item.object_name}>
          {item.object_name}
        </span>
        <span className={styles.rowMeta}>
          {`№ ${item.number} · ${fmtDate(item.request_date)}${item.version_no !== null ? ` · в. ${item.version_no}` : ''}`}
        </span>
      </span>
      <span className={styles.rowValue}>
        {item.delta_units !== null ? `${fmtDelta(item.delta_units)} шт. ед.` : '—'}
      </span>
    </InnerLink>
  )
}

/** «Оргструктура»: численность по факту, дата структуры, крупнейшие БЮ полосками. */
export function StructureBlock({ data }: { data: HomeStructure }) {
  const path = useContourPath()
  const note = blockNote(data, 'Оргструктура ещё не загружена — раздел «Загрузки»')
  const top = [...data.business_units].sort((a, b) => b.fact_total - a.fact_total).slice(0, BU_TOP)
  const max = Math.max(1, ...top.map((bu) => bu.fact_total))
  return (
    <HomeCard
      title="Оргструктура"
      icon={<IconStructure />}
      to={path(data.available ? '/structure' : '/imports')}
      label={
        data.available
          ? 'Оргструктура: открыть функциональную структуру'
          : 'Оргструктура не загружена: открыть загрузки'
      }
    >
      {note ?? (
        <div className={styles.stack}>
          <KeyNumber
            label="Численность по факту"
            value={data.fact_total}
            format={fmtInt}
            hint={data.structure_date ? `на ${fmtDate(data.structure_date)}` : undefined}
          />
          {top.length > 0 ? (
            <ul className={styles.bus} aria-label="Крупнейшие бизнес-юниты">
              {top.map((bu) => (
                <li key={bu.id} className={styles.bu}>
                  <span className={styles.buName} title={bu.name}>
                    {bu.name}
                  </span>
                  <Num value={bu.fact_total} format={fmtInt} className={styles.buValue} />
                  <span className={styles.buTrack} aria-hidden="true">
                    <span
                      className={styles.buFill}
                      style={{ width: `${(bu.fact_total / max) * 100}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </HomeCard>
  )
}

/** «Процессы»: всего, требуют уточнения, средняя зрелость и ИТ-зрелость с зонами. */
export function ProcessesBlock({ data }: { data: HomeProcesses }) {
  const path = useContourPath()
  const note = blockNote(data, 'Карта процессов ещё не загружена — раздел «Загрузки»')
  const maturity = data.maturity
  const it = data.it_maturity
  return (
    <HomeCard
      title="Процессы"
      icon={<IconProcesses />}
      to={path('/processes')}
      label="Процессы: открыть карту процессов"
      wide
    >
      {note ?? (
        <div className={styles.split}>
          <div className={styles.stack}>
            <KeyNumber label="Процессов на карте" value={data.total} format={fmtInt} />
            <div className={styles.stats}>
              <Stat
                label="требуют уточнения"
                value={data.needs_clarification}
                format={fmtInt}
                alert
              />
            </div>
          </div>
          <div className={styles.tiles}>
            <InnerLink
              to={path('/maturity')}
              className={styles.tile}
              label={`Средняя зрелость процессов: ${fmtAvg(maturity?.avg)} из 5. Открыть зрелость`}
            >
              <span className={cx('label', styles.keyLabel)}>Средняя зрелость</span>
              <span className={styles.tileValue}>
                {maturity?.avg !== null && maturity?.avg !== undefined ? (
                  <Num value={maturity.avg} format={fmtAvg} className={styles.display} />
                ) : (
                  <span className={cx(styles.display, styles.muted)}>—</span>
                )}
                <span className={styles.keyHint}>из 5</span>
              </span>
              {maturity?.avg !== null && maturity?.avg !== undefined ? (
                <span className={styles.tileZone}>
                  <MaturityZoneChip value={maturity.avg} />
                </span>
              ) : null}
              <span className={styles.caption}>
                {maturity ? `оценено ${maturity.assessed} из ${maturity.total}` : 'нет оценок'}
              </span>
            </InnerLink>
            <InnerLink
              to={path('/it-maturity')}
              className={styles.tile}
              label={`ИТ-зрелость: ${fmtAvg(it?.avg)} из 5. Открыть ИТ-зрелость`}
            >
              <span className={cx('label', styles.keyLabel)}>ИТ-зрелость</span>
              <span className={styles.tileValue}>
                {it?.avg !== null && it?.avg !== undefined ? (
                  <Num value={it.avg} format={fmtAvg} className={styles.display} />
                ) : (
                  <span className={cx(styles.display, styles.muted)}>—</span>
                )}
                <span className={styles.keyHint}>из 5</span>
              </span>
              {it ? (
                <Bar
                  label={`Зоны ИТ-зрелости: недостаточно ${it.zones.low}, эффективно ${it.zones.ok}, избыточно ${it.zones.high}, без оценки ${it.zones.unassessed}`}
                  segments={[
                    { key: 'low', value: it.zones.low, tone: 'zone_low', label: 'Недостаточно' },
                    { key: 'ok', value: it.zones.ok, tone: 'zone_ok', label: 'Эффективно' },
                    { key: 'high', value: it.zones.high, tone: 'zone_high', label: 'Избыточно' },
                    {
                      key: 'none',
                      value: it.zones.unassessed,
                      tone: 'none',
                      label: 'Без оценки',
                    },
                  ]}
                />
              ) : null}
              <span className={styles.caption}>
                {it ? `оценено ${it.assessed} из ${it.total}` : 'нет оценок'}
              </span>
            </InnerLink>
          </div>
        </div>
      )}
    </HomeCard>
  )
}

/** «ИТ-системы»: число активных систем справочника. */
export function ItSystemsBlock({ data }: { data: HomeItSystems }) {
  const path = useContourPath()
  const note = blockNote(data, 'Справочник ИТ-систем пуст')
  return (
    <HomeCard
      title="ИТ-системы"
      icon={<IconItSystems />}
      to={path('/it-systems')}
      label="ИТ-системы: открыть справочник"
    >
      {note ?? (
        <KeyNumber
          label="Активных систем"
          value={data.active}
          format={fmtInt}
          hint={plural(data.active, ['система', 'системы', 'систем'])}
        />
      )}
    </HomeCard>
  )
}

const ENTITY_LABELS: Record<string, string> = {
  position: 'Должность',
  driver: 'Драйвер',
  setting: 'Параметр',
}

/** «Последние изменения»: 5 записей журнала (логин автора, без ФИО). */
export function AuditBlock({ data, wide }: { data: HomeAudit; wide?: boolean }) {
  const path = useContourPath()
  const note = blockNote(data, 'Изменений пока нет')
  const empty = !note && data.items.length === 0
  return (
    <HomeCard
      title="Последние изменения"
      icon={<IconLog />}
      to={path('/audit')}
      label="Последние изменения: открыть журнал изменений"
      wide={wide}
    >
      {note ??
        (empty ? (
          <p className={styles.note}>Изменений пока нет</p>
        ) : (
          <div className={styles.stack}>
            <ol className={styles.list}>
              {data.items.map((item, index) => {
                const subject = `${ENTITY_LABELS[item.entity] ?? item.entity} ${item.entity_key}`
                return (
                  <li key={`${item.at}-${index}`} className={styles.row}>
                    <span className={styles.rowMain}>
                      <span className={styles.rowTitle} title={subject}>
                        {subject}
                      </span>
                      <span className={styles.rowMeta} title={item.field}>
                        {`${fmtDateTime(item.at)} · ${item.field} · ${item.author_login ?? 'система'}`}
                      </span>
                    </span>
                  </li>
                )
              })}
            </ol>
            <span
              className={styles.caption}
            >{`Всего записей в журнале: ${fmtInt(data.total)}`}</span>
          </div>
        ))}
    </HomeCard>
  )
}
