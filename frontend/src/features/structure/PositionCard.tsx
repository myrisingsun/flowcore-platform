import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import {
  CALC_TYPE_LABELS,
  errorText,
  fetchPosition,
  NORM_STATUS_LABELS,
  patchPosition,
  QK,
  type Driver,
  type Position,
} from '../../api/reference'
import { Button, Card, Chip, Input, Select, Tabs, useToast } from '../../components'
import { useContour } from '../contour/useContour'
import { ParticipationSwitch } from './ParticipationSwitch'
import { positionFormSchema, toPositionPatch, type PositionFormValues } from './schemas'
import { driverOptions } from './driverOptions'
import { FunctionsTab, ProcessesTab, RequirementsTab } from './PositionProfile'
import { PositionRisks } from './PositionRisks'
import { usePositionRisksVisible } from './positionModel'
import styles from './Structure.module.css'

const CALC_OPTIONS = (Object.keys(CALC_TYPE_LABELS) as Array<keyof typeof CALC_TYPE_LABELS>).map(
  (value) => ({ value, label: CALC_TYPE_LABELS[value] }),
)

const CARD_TABS = [
  { id: 'params', label: 'Параметры расчёта' },
  { id: 'functions', label: 'Функционал' },
  { id: 'requirements', label: 'Требования' },
  { id: 'processes', label: 'Процессы' },
]
const RISKS_TAB = { id: 'risks', label: 'Риски' }
type CardTab = 'params' | 'functions' | 'requirements' | 'processes' | 'risks'

function toFormValues(p: Position): PositionFormValues {
  return {
    calc_type: p.calc_type,
    driver_code: p.driver_code ?? '',
    norm_input: p.norm_input === null ? '' : String(p.norm_input),
    norm_source: p.norm_source ?? '',
    base_min: String(p.base_min),
  }
}

function PositionForm({
  position,
  drivers,
  canEdit,
}: {
  position: Position
  drivers: Driver[]
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isDirty },
  } = useForm<PositionFormValues>({
    resolver: zodResolver(positionFormSchema),
    defaultValues: toFormValues(position),
  })
  const calcType = useWatch({ control, name: 'calc_type' })
  const isFixed = calcType === 'fixed'

  const save = useMutation({
    mutationFn: (values: PositionFormValues) =>
      patchPosition(position.key, toPositionPatch(values)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.position(position.key) }),
        queryClient.invalidateQueries({ queryKey: QK.tree }),
        queryClient.invalidateQueries({ queryKey: QK.drivers }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show('Изменения сохранены')
    },
  })

  return (
    <form onSubmit={handleSubmit((values) => save.mutate(values))} noValidate>
      <div className={styles.grid}>
        <Select
          label="Тип расчёта"
          options={CALC_OPTIONS}
          disabled={!canEdit}
          error={errors.calc_type?.message}
          {...register('calc_type')}
        />
        <Select
          label="Драйвер"
          options={driverOptions(drivers, '— не выбран —')}
          disabled={!canEdit || isFixed}
          error={errors.driver_code?.message}
          {...register('driver_code')}
        />
        <Input
          label="Норматив"
          inputMode="decimal"
          readOnly={!canEdit}
          disabled={isFixed}
          error={errors.norm_input?.message}
          {...register('norm_input')}
        />
        <Input
          label="Источник норматива"
          readOnly={!canEdit}
          disabled={isFixed}
          {...register('norm_source')}
        />
        <Input
          label="Базовая численность"
          inputMode="numeric"
          readOnly={!canEdit}
          error={errors.base_min?.message}
          {...register('base_min')}
        />
        <div>
          <span className="label">Фаза нагрузки</span>
          <p className={styles.readonly}>{position.load_phase ?? '—'}</p>
        </div>
        <div className={styles.full}>
          <span className="label">Обоснование</span>
          <p className={styles.text}>{position.rationale ?? '—'}</p>
        </div>
      </div>
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      {canEdit ? (
        <div className={styles.actions}>
          <Button type="submit" disabled={!isDirty || save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

export function PositionCard({
  positionKey,
  drivers,
  canEdit,
  focusTitle = false,
}: {
  positionKey: string
  drivers: Driver[]
  canEdit: boolean
  /** Перевести фокус на заголовок после загрузки (одна панель: переход из дерева) */
  focusTitle?: boolean
}) {
  const [tab, setTab] = useState<CardTab>('params')
  // «Риски» — контуры модуля рисков (ADR-09, ADR-39), любая роль (ADR-22)
  const risksVisible = usePositionRisksVisible()
  const { calcEnabled } = useContour()
  const current: CardTab = tab === 'risks' && !risksVisible ? 'params' : tab
  const { data, isLoading, error } = useQuery({
    queryKey: QK.position(positionKey),
    queryFn: () => fetchPosition(positionKey),
  })
  const title = useRef<HTMLHeadingElement>(null)
  const loadedKey = data?.key
  useEffect(() => {
    if (focusTitle && loadedKey) title.current?.focus()
  }, [focusTitle, loadedKey])

  if (isLoading) return <Card>Загрузка…</Card>
  if (error || !data) {
    return (
      <Card>
        <p role="alert" className={styles.error}>
          {errorText(error)}
        </p>
      </Card>
    )
  }

  return (
    <Card>
      <div className={styles.cardStack}>
        <div className={styles.subhead}>
          <div>
            <h3 ref={title} tabIndex={-1} className={styles.cardTitle}>
              {data.name}
            </h3>
            <p className={styles.meta}>
              {[data.business_unit, data.department, data.block].filter(Boolean).join(' · ')} · факт{' '}
              {data.fact}
              {calcEnabled && !data.is_active ? ' · не участвует в расчёте' : ''}
            </p>
          </div>
          <Chip tone={data.norm_status}>{NORM_STATUS_LABELS[data.norm_status]}</Chip>
        </div>
        <Tabs
          label="Разделы карточки должности"
          items={risksVisible ? [...CARD_TABS, RISKS_TAB] : CARD_TABS}
          value={current}
          onChange={(id) => setTab(id as CardTab)}
        />
        {current === 'params' ? (
          <>
            {calcEnabled ? (
              <ParticipationSwitch key={data.key} position={data} canEdit={canEdit} />
            ) : null}
            {/* key: форма пересоздаётся после сохранения и подхватывает свежие значения */}
            <PositionForm
              key={`${data.key}-${data.calc_type}-${data.driver_code}-${data.norm_input}-${data.norm_source}-${data.base_min}`}
              position={data}
              drivers={drivers}
              canEdit={canEdit}
            />
          </>
        ) : null}
        {current === 'functions' ? <FunctionsTab position={data} /> : null}
        {current === 'requirements' ? <RequirementsTab position={data} canEdit={canEdit} /> : null}
        {current === 'processes' ? <ProcessesTab position={data} /> : null}
        {current === 'risks' ? <PositionRisks keys={[data.key]} /> : null}
      </div>
    </Card>
  )
}
