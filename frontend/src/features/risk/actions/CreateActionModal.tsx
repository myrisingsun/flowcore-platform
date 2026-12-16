import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { createAction } from '../../../api/riskActions'
import type { RiskPositionRef } from '../../../api/riskLinking'
import { RMK } from '../../../api/riskMatrix'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { PositionLine, PositionSearch } from '../linking/shared'
import { orNull, parseRiskCodes } from '../matrix/model'
import { ErrorLine } from '../matrix/shared'
import { useDictionary } from '../matrix/hooks'
import matrixStyles from '../matrix/Risk.module.css'
import { budgetOut, createSchema, effectOptions, effectOut, type CreateValues } from './forms'
import { NO_FIO_HINT } from './model'

/** Новое мероприятие (ручной ввод): код M-NNNN выдаёт сервер; риски обязательны. */
export function CreateActionModal({
  riskCode,
  onClose,
}: {
  /** Риск, из карточки которого создаётся мероприятие */
  riskCode?: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const types = useDictionary('action_types')
  const [responsible, setResponsible] = useState<RiskPositionRef | null>(null)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      name: '',
      risk_codes: riskCode ?? '',
      action_type_id: '',
      effect: '',
      due_plan: '',
      budget: '',
      escalation: false,
      purpose: '',
    },
  })
  const create = useMutation({
    mutationFn: (values: CreateValues) =>
      createAction({
        name: values.name.trim(),
        risk_codes: parseRiskCodes(values.risk_codes).codes,
        action_type_id: values.action_type_id ? Number(values.action_type_id) : null,
        effect: effectOut(values.effect),
        responsible_position_key: responsible?.key ?? null,
        due_plan: values.due_plan || null,
        budget: budgetOut(values.budget),
        escalation: values.escalation,
        purpose: orNull(values.purpose),
      }),
    onSuccess: async (card) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Мероприятие ${card.code} создано`)
      navigate(path(`/risk-actions/${card.code}`))
    },
  })
  return (
    <Modal
      open
      wide
      title={riskCode ? `Новое мероприятие к риску ${riskCode}` : 'Новое мероприятие'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-action-create" disabled={create.isPending}>
            {create.isPending ? 'Создаём…' : 'Создать'}
          </Button>
        </>
      }
    >
      <form
        id="risk-action-create"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => create.mutate(values))}
        noValidate
      >
        <p className={matrixStyles.hint}>
          Код M-NNNN выдаётся автоматически. С ответственным и сроком мероприятие сразу
          «Запланировано».
        </p>
        <TextArea
          label="Название"
          hint={NO_FIO_HINT}
          error={errors.name?.message}
          {...register('name')}
        />
        <div className={matrixStyles.grid}>
          <Input
            label="Риски (коды через запятую)"
            placeholder="R-01, R-02"
            error={errors.risk_codes?.message}
            {...register('risk_codes')}
          />
          <Select
            label="Тип"
            options={[{ value: '', label: 'Не указан' }, ...types.options]}
            {...register('action_type_id')}
          />
          <Select label="Эффект" options={effectOptions} {...register('effect')} />
          <Input
            label="Срок (план)"
            type="date"
            error={errors.due_plan?.message}
            {...register('due_plan')}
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
        <div className={matrixStyles.section} role="group" aria-label="Ответственный">
          <span className="label">Ответственный (должность)</span>
          {responsible ? (
            <div className={matrixStyles.cardHead}>
              <PositionLine position={responsible} />
              <Button variant="text" onClick={() => setResponsible(null)}>
                Снять должность
              </Button>
            </div>
          ) : (
            <PositionSearch label="Найти должность ответственного" onPick={setResponsible} />
          )}
        </div>
        <TextArea
          label="Цель / описание"
          hint={NO_FIO_HINT}
          error={errors.purpose?.message}
          {...register('purpose')}
        />
        <ErrorLine error={create.error ?? types.error} />
      </form>
    </Modal>
  )
}
