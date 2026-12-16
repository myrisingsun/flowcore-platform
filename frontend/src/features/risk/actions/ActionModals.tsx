import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import {
  changeActionStatus,
  deleteAction,
  RAK,
  rescheduleAction,
  type RiskActionCard,
  type RiskActionStatus,
  type RiskActionStatusIn,
} from '../../../api/riskActions'
import { RMK } from '../../../api/riskMatrix'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { positionName, positionPlace } from '../linking/model'
import { dateRu } from '../matrix/model'
import { ErrorLine } from '../matrix/shared'
import { todayIso } from '../matrix/forms'
import matrixStyles from '../matrix/Risk.module.css'
import { optionalDate, reasonField, requiredDate } from './forms'
import { useCardUpdate } from './hooks'
import { ACTION_STATUS_LABELS, isReturn, NO_FIO_HINT } from './model'

const transitionSchema = z.object({
  reason: z.string().max(2000, 'Не длиннее 2 000 символов'),
  comment: z.string().max(2000, 'Не длиннее 2 000 символов'),
  control_position_key: z.string(),
  due_fact: optionalDate,
})
type TransitionValues = z.infer<typeof transitionSchema>

/**
 * Переход статуса (allowed_transitions карточки): «Отменено» — с причиной, возврат в работу —
 * с комментарием, «Подтверждено» — с должностью контроля, если подтверждение обязательно
 * (оранжевая и красная зона, FR-A-06). Ошибку перехода сервер присылает текстом (422).
 */
export function TransitionModal({
  card,
  target,
  onClose,
}: {
  card: RiskActionCard
  target: RiskActionStatus
  onClose: () => void
}) {
  const toast = useToast()
  const onSaved = useCardUpdate(card.code)
  const needsReason = target === 'cancelled'
  const needsComment = isReturn(card.status, target)
  const confirming = target === 'confirmed'
  const needsControl = confirming && card.requires_confirmation
  const schema = transitionSchema.superRefine((values, ctx) => {
    if (needsReason && !values.reason.trim())
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Укажите причину отмены' })
    if (needsComment && !values.comment.trim())
      ctx.addIssue({ code: 'custom', path: ['comment'], message: 'Возврат — с комментарием' })
    if (needsControl && !values.control_position_key)
      ctx.addIssue({
        code: 'custom',
        path: ['control_position_key'],
        message: 'Выберите должность контроля: подтверждение обязательно',
      })
  })
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<TransitionValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      reason: '',
      comment: '',
      control_position_key: '',
      due_fact: target === 'done' ? (card.due_fact ?? todayIso()) : '',
    },
  })
  const save = useMutation({
    mutationFn: (values: TransitionValues) => {
      const body: RiskActionStatusIn = { status: target }
      if (needsReason) body.reason = values.reason.trim()
      if (values.comment.trim()) body.comment = values.comment.trim()
      if (confirming && values.control_position_key)
        body.control_position_key = values.control_position_key
      if (target === 'done' && values.due_fact) body.due_fact = values.due_fact
      return changeActionStatus(card.code, body)
    },
    onSuccess: async (updated) => {
      await onSaved(updated)
      toast.show(`${updated.code}: ${ACTION_STATUS_LABELS[updated.status]}`)
      onClose()
    },
  })
  const controlOptions = [
    { value: '', label: 'Не выбрана' },
    ...card.control_positions.map((p) => ({
      value: p.key,
      label: [positionName(p), positionPlace(p)].filter(Boolean).join(' · '),
    })),
  ]
  return (
    <Modal
      open
      title={`${card.code}: «${ACTION_STATUS_LABELS[card.status]}» → «${ACTION_STATUS_LABELS[target]}»`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-action-transition" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Перевести'}
          </Button>
        </>
      }
    >
      <form
        id="risk-action-transition"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        {target === 'done' ? (
          <>
            <p className={matrixStyles.hint}>
              Для «Выполнено» нужен результат: файл, ссылка или комментарий результата в карточке.
            </p>
            <Input
              label="Срок (факт)"
              type="date"
              error={errors.due_fact?.message}
              {...register('due_fact')}
            />
          </>
        ) : null}
        {confirming ? (
          <>
            <p className={matrixStyles.hint}>
              {card.requires_confirmation
                ? 'Подтверждение контролем обязательно: выберите должность контроля рисков мероприятия.'
                : 'Подтверждение контролем для зоны рисков не обязательно; должность можно указать.'}
            </p>
            {card.control_positions.length === 0 ? (
              <p className={matrixStyles.error} role="status">
                У рисков мероприятия не указаны должности контроля — заполните их в карточке риска.
              </p>
            ) : null}
            <Select
              label="Должность контроля"
              options={controlOptions}
              error={errors.control_position_key?.message}
              {...register('control_position_key')}
            />
          </>
        ) : null}
        {needsReason ? (
          <TextArea
            label="Причина отмены"
            hint={NO_FIO_HINT}
            error={errors.reason?.message}
            {...register('reason')}
          />
        ) : null}
        <TextArea
          label={needsComment ? 'Комментарий возврата' : 'Комментарий'}
          hint={NO_FIO_HINT}
          error={errors.comment?.message}
          {...register('comment')}
        />
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}

const rescheduleSchema = (current: string | null) =>
  z.object({
    due_plan: requiredDate('Укажите новый срок').refine(
      (raw) => raw !== current,
      'Новый срок совпадает с текущим',
    ),
    reason: reasonField,
  })
type RescheduleValues = { due_plan: string; reason: string }

/** Перенос назначенного срока — только с причиной (FR-A-05); с третьего — «частые переносы». */
export function RescheduleModal({ card, onClose }: { card: RiskActionCard; onClose: () => void }) {
  const toast = useToast()
  const onSaved = useCardUpdate(card.code)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RescheduleValues>({
    resolver: zodResolver(rescheduleSchema(card.due_plan)),
    defaultValues: { due_plan: card.due_plan ?? '', reason: '' },
  })
  const save = useMutation({
    mutationFn: (values: RescheduleValues) =>
      rescheduleAction(card.code, values.due_plan, values.reason.trim()),
    onSuccess: async (updated) => {
      await onSaved(updated)
      toast.show(
        `Срок ${updated.code} перенесён на ${dateRu(updated.due_plan)}, переносов: ${updated.transfers}`,
      )
      onClose()
    },
  })
  return (
    <Modal
      open
      title={`Перенос срока ${card.code}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-action-reschedule" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Перенести'}
          </Button>
        </>
      }
    >
      <form
        id="risk-action-reschedule"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <p className={matrixStyles.text}>
          Текущий срок: {dateRu(card.due_plan)}. Переносов: {card.transfers}
          {card.transfers >= 2 ? ' — следующий перенос будет отмечен как частый.' : '.'}
        </p>
        <Input
          label="Новый срок"
          type="date"
          error={errors.due_plan?.message}
          {...register('due_plan')}
        />
        <TextArea
          label="Причина переноса"
          hint={NO_FIO_HINT}
          error={errors.reason?.message}
          {...register('reason')}
        />
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}

/** Удаление меры ручного ввода; меры из книги — отмена с причиной (сервер — 409). */
export function DeleteActionModal({
  card,
  onClose,
}: {
  card: RiskActionCard
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const remove = useMutation({
    mutationFn: () => deleteAction(card.code),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: RAK.card(card.code) })
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Мероприятие ${card.code} удалено`)
      navigate(path('/risk-actions'))
    },
  })
  return (
    <Modal
      open
      title={`Удалить мероприятие ${card.code}?`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={matrixStyles.text}>
        Мероприятие ручного ввода удаляется вместе с доказательствами. Мероприятия из книги
        отменяются с причиной.
      </p>
      <ErrorLine error={remove.error} />
    </Modal>
  )
}
