import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useParams } from 'react-router-dom'
import {
  fetchAction,
  fetchActionJournal,
  patchAction,
  RAK,
  type RiskActionCard,
  type RiskActionJournalEntry,
  type RiskActionPatch,
  type RiskActionStatus,
  type RiskDueChange,
} from '../../../api/riskActions'
import { Button, Card, Chip, Input, Select, TextArea, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useContourPath } from '../../contour/useContour'
import { ChecksModal, PositionsModal } from '../linking/PickerModals'
import { PositionLine } from '../linking/shared'
import {
  dash,
  dateRu,
  dateTimeRu,
  ENTITY_LABELS,
  orNull,
  parseRiskCodes,
  zoneLabel,
  zoneTone,
} from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import { useDictionary, useLegalEntities, usePositionOptions } from '../matrix/hooks'
import matrixStyles from '../matrix/Risk.module.css'
import { DeleteActionModal, RescheduleModal, TransitionModal } from './ActionModals'
import { EvidenceSection } from './EvidenceSection'
import { budgetOut, cardSchema, effectOptions, effectOut, type CardValues } from './forms'
import { useCardUpdate } from './hooks'
import {
  ACTION_STATUS_LABELS,
  actionFieldLabel,
  journalValue,
  NO_FIO_HINT,
  ORIGIN_LABELS,
  rub,
} from './model'
import { ActionRisks, ActionStatusChip, OverdueMark, PositionText, TransfersBadge } from './shared'
import { useCanEdit } from '../../useCanEdit'

/** Карточка мероприятия M-NNNN (FR-A-01, 05, 06): поля, переходы, перенос срока, доказательства. */
export function ActionCardPage() {
  const { code = '' } = useParams()
  return (
    <RiskGate title={`Мероприятие ${code}`}>
      <ActionCardView code={code} />
    </RiskGate>
  )
}

type Dialog =
  | { kind: 'transition'; target: RiskActionStatus }
  | { kind: 'reschedule' }
  | { kind: 'delete' }
  | { kind: 'responsible' }
  | { kind: 'co' }
  | { kind: 'entities' }

const CLOSED: RiskActionStatus[] = ['done', 'confirmed', 'cancelled']

function ActionCardView({ code }: { code: string }) {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const card = useQuery({ queryKey: RAK.card(code), queryFn: () => fetchAction(code) })
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)

  if (card.isLoading)
    return (
      <div className={matrixStyles.page}>
        <PageHead title={`Мероприятие ${code}`} />
        <Loading text="Загружаем карточку…" />
      </div>
    )
  if (!card.data)
    return (
      <div className={matrixStyles.page}>
        <PageHead title={`Мероприятие ${code}`} />
        <ErrorLine error={card.error} />
        <Link to={path('/risk-actions')}>К реестру исполнения</Link>
      </div>
    )
  const data = card.data
  const merged = Boolean(data.merged_into)
  // Слитое мероприятие и роль «гость» — только просмотр (ADR-22).
  const locked = merged || !canEdit
  const canReschedule = !locked && data.due_plan !== null && !CLOSED.includes(data.status)

  return (
    <div className={matrixStyles.page}>
      <Link to={path('/risk-actions')} className={matrixStyles.meta}>
        ← Реестр исполнения
      </Link>
      <PageHead title={`${data.code} · ${data.name}`}>
        {canReschedule ? (
          <Button variant="secondary" onClick={() => setDialog({ kind: 'reschedule' })}>
            Перенести срок
          </Button>
        ) : null}
        {data.origin === 'manual' && !locked ? (
          <Button variant="text" onClick={() => setDialog({ kind: 'delete' })}>
            Удалить мероприятие
          </Button>
        ) : null}
      </PageHead>

      <Card>
        <div className={matrixStyles.section}>
          <div className={matrixStyles.cardHead}>
            <ActionStatusChip status={data.status} />
            {data.zone_code ? (
              <Chip tone={zoneTone(data.zone_code)}>{`Зона: ${zoneLabel(data.zone_code)}`}</Chip>
            ) : null}
            <OverdueMark overdue={data.overdue} days={data.overdue_days} />
            {data.frequent_transfers ? <TransfersBadge count={data.transfers} frequent /> : null}
            {data.requires_confirmation ? <Chip>Нужно подтверждение контролем</Chip> : null}
            <span className={matrixStyles.meta}>{ORIGIN_LABELS[data.origin]}</span>
          </div>
          {merged ? (
            <p className={matrixStyles.text} role="status">
              Мероприятие слито с{' '}
              <Link to={path(`/risk-actions/${data.merged_into}`)}>{data.merged_into}</Link>{' '}
              {dateRu(data.merged_at)}. Изменения недоступны.
            </p>
          ) : null}
          {data.merged_from.length > 0 ? (
            <p className={matrixStyles.text}>Объединено из: {data.merged_from.join(', ')}</p>
          ) : null}
          {data.cancel_reason ? (
            <p className={matrixStyles.text}>Причина отмены: {data.cancel_reason}</p>
          ) : null}
          {data.confirmation ? (
            <p className={matrixStyles.text}>
              Подтверждено {dateTimeRu(data.confirmation.confirmed_at)}
              {data.confirmation.position ? (
                <>
                  {' '}
                  контролем: <PositionText position={data.confirmation.position} />
                </>
              ) : null}
              {data.confirmation.comment ? `. ${data.confirmation.comment}` : ''}
            </p>
          ) : null}
          {!locked && data.allowed_transitions.length > 0 ? (
            <div className={matrixStyles.toolbar} role="group" aria-label="Сменить статус">
              <span className={matrixStyles.meta}>Перевести в:</span>
              {data.allowed_transitions.map((target) => (
                <Button
                  key={target}
                  variant={target === 'cancelled' ? 'text' : 'secondary'}
                  onClick={() => setDialog({ kind: 'transition', target })}
                >
                  {ACTION_STATUS_LABELS[target]}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </Card>

      <FieldsForm card={data} />
      <PeopleSection card={data} onEdit={(kind) => setDialog({ kind })} />
      <DueSection card={data} />
      <EvidenceSection card={data} />
      <JournalSection code={data.code} />

      {dialog?.kind === 'transition' ? (
        <TransitionModal card={data} target={dialog.target} onClose={close} />
      ) : null}
      {dialog?.kind === 'reschedule' ? <RescheduleModal card={data} onClose={close} /> : null}
      {dialog?.kind === 'delete' ? <DeleteActionModal card={data} onClose={close} /> : null}
      {dialog?.kind === 'responsible' || dialog?.kind === 'co' || dialog?.kind === 'entities' ? (
        <PickerDialog card={data} kind={dialog.kind} onClose={close} />
      ) : null}
    </div>
  )
}

const initialValues = (card: RiskActionCard): CardValues => ({
  name: card.name,
  risk_codes: card.risks.map((r) => r.code).join(', '),
  action_type_id: card.action_type ? String(card.action_type.id) : '',
  effect: card.effect ?? '',
  due_plan: card.due_plan ?? '',
  due_fact: card.due_fact ?? '',
  budget: card.budget === null ? '' : String(card.budget).replace('.', ','),
  escalation: card.escalation,
  purpose: card.purpose ?? '',
  result_comment: card.result_comment ?? '',
})

/** Тело PATCH: только изменённые поля (назначенный срок меняется только переносом). */
function changedFields(initial: CardValues, values: CardValues): RiskActionPatch {
  const body: RiskActionPatch = {}
  if (values.name.trim() !== initial.name.trim()) body.name = values.name.trim()
  const codes = parseRiskCodes(values.risk_codes).codes
  if ([...codes].sort().join() !== parseRiskCodes(initial.risk_codes).codes.sort().join())
    body.risk_codes = codes
  if (values.action_type_id !== initial.action_type_id)
    body.action_type_id = values.action_type_id ? Number(values.action_type_id) : null
  if (values.effect !== initial.effect) body.effect = effectOut(values.effect)
  if (values.due_plan !== initial.due_plan) body.due_plan = values.due_plan || null
  if (values.due_fact !== initial.due_fact) body.due_fact = values.due_fact || null
  if (budgetOut(values.budget) !== budgetOut(initial.budget)) body.budget = budgetOut(values.budget)
  if (values.escalation !== initial.escalation) body.escalation = values.escalation
  if (values.purpose.trim() !== initial.purpose.trim()) body.purpose = orNull(values.purpose)
  if (values.result_comment.trim() !== initial.result_comment.trim())
    body.result_comment = orNull(values.result_comment)
  return body
}

function FieldsForm({ card }: { card: RiskActionCard }) {
  const canEdit = useCanEdit()
  const toast = useToast()
  const types = useDictionary('action_types')
  const onSaved = useCardUpdate(card.code)
  const initial = initialValues(card)
  const editable = !card.merged_into && canEdit
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<CardValues>({
    resolver: zodResolver(cardSchema),
    defaultValues: initial,
    values: initial,
  })
  const save = useMutation({
    mutationFn: (values: CardValues) => {
      const body = changedFields(initial, values)
      return Object.keys(body).length === 0 ? Promise.resolve(card) : patchAction(card.code, body)
    },
    onSuccess: async (updated) => {
      await onSaved(updated)
      toast.show(`Мероприятие ${updated.code} сохранено`)
    },
  })
  // Назначенный срок меняется только переносом с причиной (FR-A-05).
  const dueLocked = card.due_plan !== null
  return (
    <Card>
      <form
        className={matrixStyles.section}
        aria-label="Поля мероприятия"
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <h3 className={matrixStyles.sectionTitle}>Мероприятие</h3>
        <fieldset className={matrixStyles.fieldset} disabled={!editable}>
          <div className={matrixStyles.form}>
            <TextArea
              label="Название"
              hint={NO_FIO_HINT}
              error={errors.name?.message}
              {...register('name')}
            />
            <div className={matrixStyles.grid}>
              <Input
                label="Риски (коды через запятую)"
                error={errors.risk_codes?.message}
                {...register('risk_codes')}
              />
              <Select
                label="Тип"
                options={[
                  { value: '', label: 'Не указан' },
                  ...types.options,
                  // Значение карточки — даже если его нет среди действующих.
                  ...(card.action_type &&
                  !types.options.some((o) => o.value === String(card.action_type?.id))
                    ? [{ value: String(card.action_type.id), label: card.action_type.name }]
                    : []),
                ]}
                {...register('action_type_id')}
              />
              <Select label="Эффект" options={effectOptions} {...register('effect')} />
              <Input
                label="Срок (план)"
                type="date"
                readOnly={dueLocked}
                title={dueLocked ? 'Назначенный срок меняется кнопкой «Перенести срок»' : undefined}
                error={errors.due_plan?.message}
                {...register('due_plan')}
              />
              <Input
                label="Срок (факт)"
                type="date"
                error={errors.due_fact?.message}
                {...register('due_fact')}
              />
              <Input
                label="Бюджет"
                unit="₽"
                inputMode="decimal"
                error={errors.budget?.message}
                {...register('budget')}
              />
              <label className={matrixStyles.switch}>
                <input type="checkbox" {...register('escalation')} />
                Эскалация на генерального директора
              </label>
            </div>
            {dueLocked ? (
              <p className={matrixStyles.hint}>
                Назначенный срок меняется кнопкой «Перенести срок» — с причиной.
              </p>
            ) : null}
            <TextArea
              label="Цель / описание"
              hint={NO_FIO_HINT}
              error={errors.purpose?.message}
              {...register('purpose')}
            />
            <TextArea
              label="Комментарий результата"
              hint={NO_FIO_HINT}
              error={errors.result_comment?.message}
              {...register('result_comment')}
            />
          </div>
        </fieldset>
        <div className={matrixStyles.cardHead}>
          <span className={matrixStyles.meta}>Риски:</span>
          <ActionRisks risks={card.risks} />
          {card.budget !== null ? (
            <span className={matrixStyles.meta}>Бюджет: {rub(card.budget)}</span>
          ) : null}
        </div>
        {editable ? (
          <div className={matrixStyles.toolbar}>
            <Button type="submit" disabled={!isDirty || save.isPending}>
              {save.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
          </div>
        ) : null}
        <ErrorLine error={save.error ?? types.error} />
      </form>
    </Card>
  )
}

function PeopleSection({
  card,
  onEdit,
}: {
  card: RiskActionCard
  onEdit: (kind: 'responsible' | 'co' | 'entities') => void
}) {
  const canEdit = useCanEdit()
  const editable = !card.merged_into && canEdit
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Исполнители и юрлица">
        <h3 className={matrixStyles.sectionTitle}>Исполнители и юрлица</h3>
        <p className={matrixStyles.hint}>
          Хранятся должности; сотрудник — по действующему назначению на должность.
        </p>
        <div className={matrixStyles.sectionHead}>
          <span className="label">Ответственный</span>
          {editable ? (
            <Button variant="text" onClick={() => onEdit('responsible')}>
              Изменить ответственного
            </Button>
          ) : null}
        </div>
        {card.responsible_position ? (
          <PositionLine position={card.responsible_position} />
        ) : (
          <p className={matrixStyles.meta}>
            {card.responsible_text
              ? `Текст книги: ${card.responsible_text} (должность не сопоставлена)`
              : 'Не назначен'}
          </p>
        )}
        <div className={matrixStyles.sectionHead}>
          <span className="label">Соисполнители</span>
          {editable ? (
            <Button variant="text" onClick={() => onEdit('co')}>
              Изменить соисполнителей
            </Button>
          ) : null}
        </div>
        <ChosenPositionsView card={card} />
        <div className={matrixStyles.sectionHead}>
          <span className="label">Юрлица</span>
          {editable ? (
            <Button variant="text" onClick={() => onEdit('entities')}>
              Изменить юрлица
            </Button>
          ) : null}
        </div>
        <p className={matrixStyles.text}>
          {card.legal_entities.length === 0
            ? 'Не отмечены — по применимости рисков'
            : card.legal_entities.map((e) => e.name).join(', ')}
        </p>
      </section>
    </Card>
  )
}

function ChosenPositionsView({ card }: { card: RiskActionCard }) {
  if (card.co_executors.length === 0) return <p className={matrixStyles.meta}>Нет</p>
  return (
    <ul className={matrixStyles.plainList}>
      {card.co_executors.map((p) => (
        <li key={p.key}>
          <PositionLine position={p} />
        </li>
      ))}
    </ul>
  )
}

function PickerDialog({
  card,
  kind,
  onClose,
}: {
  card: RiskActionCard
  kind: 'responsible' | 'co' | 'entities'
  onClose: () => void
}) {
  const onSaved = useCardUpdate(card.code)
  const marked = useMemo(
    () => card.legal_entities.map((e) => ({ ...e, sort: 0, coefficient: null, is_active: true })),
    [card.legal_entities],
  )
  const entities = useLegalEntities(marked)
  const save = async (body: RiskActionPatch) => onSaved(await patchAction(card.code, body))
  if (kind === 'entities')
    return (
      <ChecksModal
        title={`Юрлица мероприятия ${card.code}`}
        legend="Юрлица"
        hint="Без отметок — по применимости рисков мероприятия."
        options={entities.options}
        loading={entities.isLoading}
        error={entities.error}
        initial={card.legal_entities.map((e) => String(e.id))}
        onSave={(values) => save({ legal_entity_ids: values.map(Number) })}
        onClose={onClose}
      />
    )
  if (kind === 'responsible')
    return (
      <PositionsModal
        title={`Ответственный за ${card.code}`}
        initial={card.responsible_position ? [card.responsible_position] : []}
        multiple={false}
        onSave={(keys) => save({ responsible_position_key: keys[0] ?? null })}
        onClose={onClose}
      />
    )
  return (
    <PositionsModal
      title={`Соисполнители ${card.code}`}
      initial={card.co_executors}
      multiple
      onSave={(keys) => save({ co_executor_keys: keys })}
      onClose={onClose}
    />
  )
}

function DueSection({ card }: { card: RiskActionCard }) {
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Сроки и переносы">
        <h3 className={matrixStyles.sectionTitle}>Сроки и переносы</h3>
        <p className={matrixStyles.text}>
          План: {dateRu(card.due_plan)} · факт: {dateRu(card.due_fact)} · переносов:{' '}
          <TransfersBadge count={card.transfers} frequent={card.frequent_transfers} />
        </p>
        <ResponsiveTable<RiskDueChange>
          id="risk.action.due-changes"
          card={{ title: ['at'], summary: ['old', 'new', 'reason', 'by'] }}
          scroll
          rows={card.due_changes}
          rowKey={(row) => String(row.number)}
          emptyText="Переносов не было"
          columns={[
            { key: 'n', header: '№', required: true, numeric: true, render: (row) => row.number },
            { key: 'old', header: 'Было', render: (row) => dateRu(row.old_due) },
            { key: 'new', header: 'Стало', render: (row) => dateRu(row.new_due) },
            {
              key: 'reason',
              header: 'Причина',
              render: (row) => <span className={matrixStyles.clamp}>{row.reason}</span>,
            },
            { key: 'at', header: 'Когда', render: (row) => dateTimeRu(row.changed_at) },
            { key: 'by', header: 'Кто (логин)', render: (row) => dash(row.changed_by) },
          ]}
        />
      </section>
    </Card>
  )
}

function JournalSection({ code }: { code: string }) {
  const journal = useQuery({
    queryKey: RAK.journal(code),
    queryFn: () => fetchActionJournal(code),
  })
  const positions = usePositionOptions()
  const names = useMemo(
    () => new Map(positions.options.map((o) => [o.value, o.label])),
    [positions.options],
  )
  const show = (row: RiskActionJournalEntry, value: string | null) =>
    dash(journalValue(row.field, value, (key) => names.get(key)))
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Журнал мероприятия">
        <h3 className={matrixStyles.sectionTitle}>Журнал</h3>
        <ErrorLine error={journal.error} />
        {journal.isLoading ? <Loading /> : null}
        {journal.data ? (
          <div className={matrixStyles.scroll}>
            <ResponsiveTable<RiskActionJournalEntry>
              id="risk.action.journal"
              card={{ title: ['ts'], summary: ['entity', 'field', 'old', 'new'] }}
              rows={journal.data}
              rowKey={(row) => String(row.id)}
              emptyText="Записей нет"
              columns={[
                { key: 'ts', header: 'Когда', required: true, render: (row) => dateTimeRu(row.ts) },
                { key: 'user', header: 'Кто', render: (row) => dash(row.user) },
                {
                  key: 'entity',
                  header: 'Объект',
                  render: (row) => `${ENTITY_LABELS[row.entity] ?? row.entity} ${row.entity_key}`,
                },
                { key: 'field', header: 'Поле', render: (row) => actionFieldLabel(row.field) },
                {
                  key: 'old',
                  header: 'Было',
                  render: (row) => (
                    <span className={matrixStyles.clamp}>{show(row, row.old_value)}</span>
                  ),
                },
                {
                  key: 'new',
                  header: 'Стало',
                  render: (row) => (
                    <span className={matrixStyles.clamp}>{show(row, row.new_value)}</span>
                  ),
                },
                { key: 'comment', header: 'Комментарий', render: (row) => dash(row.comment) },
              ]}
            />
          </div>
        ) : null}
      </section>
    </Card>
  )
}
