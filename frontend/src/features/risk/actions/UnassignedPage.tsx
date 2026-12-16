import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router-dom'
import { z } from 'zod'
import { ApiError } from '../../../api/client'
import {
  bulkAssignActions,
  fetchUnassigned,
  mergeActions,
  RAK,
  type RiskAction,
  type RiskActionBulkIn,
  type RiskUnassignedGroup,
} from '../../../api/riskActions'
import type { RiskPositionRef } from '../../../api/riskLinking'
import { RMK } from '../../../api/riskMatrix'
import { Button, Card, Chip, Input, Modal, TextArea, useToast } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { PositionLine, PositionSearch, RiskCodes } from '../linking/shared'
import { dash, dateRu } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { optionalDate } from './forms'
import { ACTIONS_BULK_MAX, MERGE_MAX, NO_FIO_HINT } from './model'
import { ActionRisks } from './shared'
import { BulkBar } from '../shared/BulkBar'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import styles from './Actions.module.css'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Неназначенные мероприятия'

/** «Неназначенные» (FR-A-03): группы по должности владельца риска, назначение, слияние дублей. */
export function UnassignedPage() {
  return (
    <RiskGate title={TITLE}>
      <Unassigned />
    </RiskGate>
  )
}

function Unassigned() {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const groups = useQuery({ queryKey: RAK.unassigned, queryFn: fetchUnassigned })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<'assign' | 'merge' | null>(null)
  const all = useMemo(() => (groups.data ?? []).flatMap((g) => g.actions), [groups.data])
  // Отметки — только у мер, которые ещё в списке (после назначения меры из него уходят).
  const chosen = all.filter((a) => selected.has(a.code))
  const tooMany = chosen.length > ACTIONS_BULK_MAX
  const toggle = (codes: string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current)
      for (const code of codes) {
        if (on) next.add(code)
        else next.delete(code)
      }
      return next
    })
  const done = () => {
    setDialog(null)
    setSelected(new Set())
  }

  return (
    <div className={matrixStyles.page}>
      <Link to={path('/risk-actions')} className={matrixStyles.meta}>
        ← Реестр исполнения
      </Link>
      <PageHead title={TITLE} />
      <p className={matrixStyles.hint}>
        Мероприятия без ответственного и срока по должности владельца риска. Назначение
        ответственного и срока переводит меру в «Запланировано».
      </p>
      {canEdit && chosen.length > 0 ? (
        <BulkBar label="Действия с выбранными">
          <span>Выбрано: {chosen.length}</span>
          <Button variant="secondary" disabled={tooMany} onClick={() => setDialog('assign')}>
            Назначить ответственного и срок
          </Button>
          <Button
            variant="secondary"
            disabled={chosen.length < 2 || chosen.length > MERGE_MAX + 1}
            onClick={() => setDialog('merge')}
          >
            Объединить дубли
          </Button>
          {tooMany ? (
            <span role="status" className={matrixStyles.error}>
              За раз — не больше {ACTIONS_BULK_MAX} мероприятий.
            </span>
          ) : null}
          <Button variant="text" onClick={() => setSelected(new Set())}>
            Снять выбор
          </Button>
        </BulkBar>
      ) : null}
      <ErrorLine error={groups.error} />
      {groups.isLoading ? <Loading /> : null}
      {groups.data && groups.data.length === 0 ? (
        <Card>
          <p className={matrixStyles.text}>Неназначенных мероприятий нет.</p>
        </Card>
      ) : null}
      {(groups.data ?? []).map((group) => (
        <Group
          key={group.owner_position_key ?? group.label}
          group={group}
          selected={selected}
          onToggle={toggle}
        />
      ))}
      {dialog === 'assign' ? (
        <AssignModal actions={chosen} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === 'merge' ? (
        <MergeModal actions={chosen} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </div>
  )
}

function Group({
  group,
  selected,
  onToggle,
}: {
  group: RiskUnassignedGroup
  selected: Set<string>
  onToggle: (codes: string[], on: boolean) => void
}) {
  // Гость читает список: без отметок и действий (ADR-22).
  const canEdit = useCanEdit()
  const path = useContourPath()
  const codes = group.actions.map((a) => a.code)
  const allOn = codes.length > 0 && codes.every((code) => selected.has(code))
  return (
    <Card>
      <section className={styles.group} aria-label={`Группа: ${group.label}`}>
        <div className={styles.groupHead}>
          <h3 className={matrixStyles.sectionTitle}>
            {group.owner_position ? <PositionLine position={group.owner_position} /> : group.label}
          </h3>
          <Chip>{`Мероприятий: ${group.count}`}</Chip>
          <span className={matrixStyles.meta}>Риски:</span>
          <RiskCodes codes={group.risks} />
        </div>
        <ResponsiveTable<RiskAction>
          id="risk.unassigned"
          label={`Мероприятия группы: ${group.label}`}
          card={{
            lead: canEdit ? 'check' : undefined,
            title: ['code', 'name'],
            summary: ['risks', 'due', 'text'],
          }}
          selection={
            canEdit
              ? {
                  isSelected: (row) => selected.has(row.code),
                  onToggle: (row) => onToggle([row.code], !selected.has(row.code)),
                  label: (row) => `Выбрать ${row.code}`,
                }
              : undefined
          }
          rows={group.actions}
          rowKey={(row) => row.code}
          columns={[
            ...(canEdit
              ? [
                  {
                    key: 'check',
                    header: '',
                    render: (row: RiskAction) => (
                      <input
                        type="checkbox"
                        className={matrixStyles.check}
                        aria-label={`Выбрать ${row.code}`}
                        checked={selected.has(row.code)}
                        onChange={(event) => onToggle([row.code], event.target.checked)}
                      />
                    ),
                  },
                ]
              : []),
            {
              key: 'code',
              header: 'Код',
              required: true,
              render: (row) => <Link to={path(`/risk-actions/${row.code}`)}>{row.code}</Link>,
            },
            {
              key: 'name',
              header: 'Мероприятие',
              required: true,
              render: (row) => <span className={matrixStyles.clamp}>{row.name}</span>,
            },
            { key: 'risks', header: 'Риски', render: (row) => <ActionRisks risks={row.risks} /> },
            {
              key: 'text',
              header: 'Ответственный (книга)',
              render: (row) => (
                <span className={matrixStyles.clamp}>{dash(row.responsible_text)}</span>
              ),
            },
            { key: 'due', header: 'Срок', render: (row) => dateRu(row.due_plan) },
          ]}
        />
        {canEdit ? (
          <div className={matrixStyles.toolbar}>
            <Button variant="text" onClick={() => onToggle(codes, !allOn)}>
              {allOn ? 'Снять выбор в группе' : 'Выбрать все в группе'}
            </Button>
          </div>
        ) : null}
      </section>
    </Card>
  )
}

const assignSchema = z.object({
  due_plan: optionalDate,
  reason: z.string().max(2000, 'Не длиннее 2 000 символов'),
})
type AssignValues = z.infer<typeof assignSchema>

/** Массовое назначение ответственного и/или срока (≤ 200) одной транзакцией. */
function AssignModal({
  actions,
  onClose,
  onDone,
}: {
  actions: RiskAction[]
  onClose: () => void
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [position, setPosition] = useState<RiskPositionRef | null>(null)
  const [empty, setEmpty] = useState(false)
  // Смена уже назначенного срока — перенос: причина обязательна.
  const withDue = actions.some((a) => a.due_plan !== null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<AssignValues>({
    resolver: zodResolver(assignSchema),
    defaultValues: { due_plan: '', reason: '' },
  })
  const assign = useMutation({
    mutationFn: (body: RiskActionBulkIn) => bulkAssignActions(body),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(
        `Назначено: изменено мероприятий ${result.changed}, запланировано ${result.planned}`,
      )
      onDone()
    },
  })
  const submit = (values: AssignValues) => {
    if (!position && !values.due_plan) {
      setEmpty(true)
      return
    }
    setEmpty(false)
    if (withDue && values.due_plan && !values.reason.trim()) {
      setError('reason', { message: 'У части мер срок уже назначен — укажите причину переноса' })
      return
    }
    const body: RiskActionBulkIn = { codes: actions.map((a) => a.code) }
    if (position) body.responsible_position_key = position.key
    if (values.due_plan) body.due_plan = values.due_plan
    if (values.reason.trim()) body.reason = values.reason.trim()
    assign.mutate(body)
  }
  return (
    <Modal
      open
      wide
      title={`Назначить: ${actions.length} мероприятий`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-actions-assign" disabled={assign.isPending}>
            {assign.isPending ? 'Назначаем…' : 'Назначить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-actions-assign"
        className={matrixStyles.form}
        onSubmit={handleSubmit(submit)}
        noValidate
      >
        <div className={matrixStyles.section} role="group" aria-label="Ответственный">
          <span className="label">Ответственный (должность)</span>
          {position ? (
            <div className={matrixStyles.cardHead}>
              <PositionLine position={position} />
              <Button variant="text" onClick={() => setPosition(null)}>
                Снять должность
              </Button>
            </div>
          ) : (
            <PositionSearch label="Найти должность ответственного" onPick={setPosition} />
          )}
        </div>
        <Input
          label="Срок (план)"
          type="date"
          error={errors.due_plan?.message}
          {...register('due_plan')}
        />
        {withDue ? (
          <TextArea
            label="Причина переноса (для мер с назначенным сроком)"
            hint={NO_FIO_HINT}
            error={errors.reason?.message}
            {...register('reason')}
          />
        ) : null}
        {empty ? (
          <p role="alert" className={matrixStyles.error}>
            Выберите ответственного или срок
          </p>
        ) : null}
        <ErrorLine error={assign.error} />
        <ItemErrors error={assign.error} />
      </form>
    </Modal>
  )
}

function ItemErrors({ error }: { error: unknown }) {
  const items = error instanceof ApiError ? error.itemErrors : []
  if (items.length === 0) return null
  return (
    <ul className={matrixStyles.errorList}>
      {items.map((item) => (
        <li key={item.code}>{`${item.code}: ${item.message}`}</li>
      ))}
    </ul>
  )
}

/** Слияние дублей: остаётся выбранная мера со всеми связями с рисками; остальные — слиты. */
function MergeModal({
  actions,
  onClose,
  onDone,
}: {
  actions: RiskAction[]
  onClose: () => void
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [target, setTarget] = useState(actions[0]?.code ?? '')
  const merge = useMutation({
    mutationFn: () =>
      mergeActions({
        target_code: target,
        source_codes: actions.map((a) => a.code).filter((code) => code !== target),
      }),
    onSuccess: async (card) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Мероприятия объединены в ${card.code}: рисков ${card.risks.length}`)
      onDone()
    },
  })
  return (
    <Modal
      open
      wide
      title="Объединить дубли"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={!target || merge.isPending} onClick={() => merge.mutate()}>
            {merge.isPending ? 'Объединяем…' : 'Объединить'}
          </Button>
        </>
      }
    >
      <div className={matrixStyles.form}>
        <p className={matrixStyles.text}>
          Выберите мероприятие, которое останется. Связи с рисками и юрлица остальных перейдут к
          нему; остальные будут отмечены слитыми и скроются из реестра.
        </p>
        <fieldset className={matrixStyles.fieldset}>
          <legend className={matrixStyles.legend}>Остаётся</legend>
          {actions.map((action) => (
            <label key={action.code} className={styles.radio}>
              <input
                type="radio"
                name="merge-target"
                value={action.code}
                checked={target === action.code}
                onChange={() => setTarget(action.code)}
              />
              {`${action.code} · ${action.name} · риски: ${action.risks.map((r) => r.code).join(', ') || '—'}`}
            </label>
          ))}
        </fieldset>
        <ErrorLine error={merge.error} />
      </div>
    </Modal>
  )
}
