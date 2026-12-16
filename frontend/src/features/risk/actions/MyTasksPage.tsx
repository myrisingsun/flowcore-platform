import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  fetchMyTasks,
  patchTask,
  RAK,
  type RiskAction,
  type RiskMyRisk,
  type RiskTask,
} from '../../../api/riskActions'
import { RMK } from '../../../api/riskMatrix'
import { Button, Card, Chip, Metric, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { positionName } from '../linking/model'
import { dateRu, dateTimeRu, zoneLabel, zoneTone } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { ActionRisks, ActionStatusChip, OverdueMark, PlanGapChip } from './shared'
import styles from './Actions.module.css'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Мои задачи'

/** «Мои задачи» (FR-A-08): по должностям пользователя; без назначений — всё (scope=all). */
export function MyTasksPage() {
  return (
    <RiskGate title={TITLE}>
      <MyTasks />
    </RiskGate>
  )
}

function MyTasks() {
  const path = useContourPath()
  const tasks = useQuery({ queryKey: RAK.myTasks, queryFn: fetchMyTasks })
  if (tasks.isLoading)
    return (
      <div className={matrixStyles.page}>
        <PageHead title={TITLE} />
        <Loading />
      </div>
    )
  if (!tasks.data)
    return (
      <div className={matrixStyles.page}>
        <PageHead title={TITLE} />
        <ErrorLine error={tasks.error} />
      </div>
    )
  const data = tasks.data
  const actionLink = (row: RiskAction) => (
    <Link to={path(`/risk-actions/${row.code}`)}>{row.code}</Link>
  )
  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE} />
      <p className={matrixStyles.hint}>
        {data.scope === 'all'
          ? 'Назначений на должности нет — показаны все мероприятия и риски контура.'
          : `По должностям: ${data.positions.map(positionName).join(', ')}.`}
      </p>
      <Card>
        <section className={styles.metrics} aria-label="Счётчики задач">
          <Metric label="Мои мероприятия" value={data.counts.actions} />
          <Metric label="Просрочено" value={data.counts.overdue} />
          <Metric label="Мои риски" value={data.counts.risks} />
          <Metric label="Переоценить риск" value={data.counts.reassess} />
          <Metric label="Неназначенные" value={data.counts.unassigned} />
          <Metric label="Ждут подтверждения" value={data.counts.confirmations} />
        </section>
      </Card>

      <Card>
        <section className={matrixStyles.section} aria-label="Ждут действия">
          <h3 className={matrixStyles.sectionTitle}>Ждут действия</h3>
          <ReassessTasks tasks={data.pending.reassess} />
          <div className={matrixStyles.sectionHead}>
            <span className="label">
              Неназначенные мероприятия: {data.pending.unassigned.length}
            </span>
            {data.pending.unassigned.length > 0 ? (
              <Link to={path('/risk-unassigned')}>Назначить</Link>
            ) : null}
          </div>
          <span className="label">Ждут подтверждения контролем</span>
          <ResponsiveTable<RiskAction>
            id="risk.my-tasks.done"
            card={{ title: ['code', 'name'] }}
            scroll
            rows={data.pending.confirmations}
            rowKey={(row) => row.code}
            emptyText="Нет мероприятий, ждущих подтверждения"
            columns={[
              { key: 'code', header: 'Код', required: true, render: actionLink },
              {
                key: 'name',
                header: 'Мероприятие',
                required: true,
                render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
              },
              { key: 'risks', header: 'Риски', render: (row) => <ActionRisks risks={row.risks} /> },
              { key: 'fact', header: 'Выполнено', render: (row) => dateRu(row.due_fact) },
            ]}
          />
        </section>
      </Card>

      <Card>
        <section className={matrixStyles.section} aria-label="Мои мероприятия">
          <h3 className={matrixStyles.sectionTitle}>Мои мероприятия</h3>
          <div className={matrixStyles.scroll}>
            <ResponsiveTable<RiskAction>
              id="risk.my-tasks.actions"
              card={{ title: ['code', 'name'], summary: ['status', 'due', 'overdue'] }}
              rows={data.actions}
              rowKey={(row) => row.code}
              emptyText="Мероприятий нет"
              columns={[
                { key: 'code', header: 'Код', required: true, render: actionLink },
                {
                  key: 'name',
                  header: 'Мероприятие',
                  required: true,
                  render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
                },
                {
                  key: 'risks',
                  header: 'Риски',
                  render: (row) => <ActionRisks risks={row.risks} />,
                },
                { key: 'due', header: 'Срок', render: (row) => dateRu(row.due_plan) },
                {
                  key: 'status',
                  header: 'Статус',
                  render: (row) => <ActionStatusChip status={row.status} />,
                },
                {
                  key: 'overdue',
                  header: 'Просрочка',
                  render: (row) => <OverdueMark overdue={row.overdue} days={row.overdue_days} />,
                },
              ]}
            />
          </div>
        </section>
      </Card>

      <Card>
        <section className={matrixStyles.section} aria-label="Мои риски">
          <h3 className={matrixStyles.sectionTitle}>Мои риски</h3>
          <ResponsiveTable<RiskMyRisk>
            id="risk.my-tasks.risks"
            card={{ title: ['code', 'name'], summary: ['zone', 'plan', 'overdue'] }}
            scroll
            rows={data.risks}
            rowKey={(row) => row.code}
            emptyText="Рисков нет"
            columns={[
              {
                key: 'code',
                header: 'Код',
                required: true,
                render: (row) => <Link to={path(`/risks/${row.code}`)}>{row.code}</Link>,
              },
              {
                key: 'name',
                header: 'Риск',
                required: true,
                render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
              },
              {
                key: 'zone',
                header: 'Зона',
                render: (row) =>
                  row.zone_code ? (
                    <Chip tone={zoneTone(row.zone_code)}>{zoneLabel(row.zone_code)}</Chip>
                  ) : (
                    '—'
                  ),
              },
              {
                key: 'plan',
                header: 'План',
                render: (row) => (row.no_plan ? <PlanGapChip gaps={row.plan_gaps} /> : '—'),
              },
              {
                key: 'actions',
                header: 'Мероприятий',
                numeric: true,
                render: (row) => row.actions,
              },
              {
                key: 'overdue',
                header: 'Просрочено',
                numeric: true,
                render: (row) => row.actions_overdue,
              },
            ]}
          />
        </section>
      </Card>
    </div>
  )
}

/** Задачи «Переоценить риск»: переход к переоценке, отметка выполненной или отмена. */
function ReassessTasks({ tasks }: { tasks: RiskTask[] }) {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const queryClient = useQueryClient()
  const toast = useToast()
  const close = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'done' | 'cancelled' }) =>
      patchTask(id, status),
    onSuccess: async (task) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(task.status === 'done' ? 'Задача выполнена' : 'Задача отменена')
    },
  })
  return (
    <>
      <span className="label">Переоценить риск</span>
      <ResponsiveTable<RiskTask>
        id="risk.my-tasks.reassess"
        card={{ title: ['risk', 'title'] }}
        scroll
        rows={tasks}
        rowKey={(row) => String(row.id)}
        emptyText="Задач на переоценку нет"
        columns={[
          {
            key: 'risk',
            header: 'Риск',
            required: true,
            render: (row) =>
              row.risk_code ? (
                <Link to={path(`/risks/${row.risk_code}?tab=assessment&reassess=1`)}>
                  {`Переоценить ${row.risk_code}`}
                </Link>
              ) : (
                '—'
              ),
          },
          { key: 'title', header: 'Задача', required: true, render: (row) => row.title },
          { key: 'at', header: 'Поставлена', render: (row) => dateTimeRu(row.created_at) },
          // Закрыть задачу — администратор и пользователь; гость только видит её (ADR-22).
          ...(canEdit
            ? [
                {
                  key: 'actions',
                  header: '',
                  render: (row: RiskTask) => (
                    <span className={matrixStyles.rowActions}>
                      <Button
                        variant="text"
                        disabled={close.isPending}
                        onClick={() => close.mutate({ id: row.id, status: 'done' })}
                      >
                        Выполнено
                      </Button>
                      <Button
                        variant="text"
                        disabled={close.isPending}
                        onClick={() => close.mutate({ id: row.id, status: 'cancelled' })}
                      >
                        Отменить
                      </Button>
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
      <ErrorLine error={close.error} />
    </>
  )
}
