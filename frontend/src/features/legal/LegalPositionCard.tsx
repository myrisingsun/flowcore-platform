import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  createLegalPosition,
  deleteLegalPosition,
  fetchLegalPosition,
  LK,
  patchLegalPosition,
  type LegalManagement,
  type LegalPositionDetail,
  type LegalPositionPatch,
} from '../../api/legal'
import { errorText } from '../../api/reference'
import { Button, Chip, Input, Modal, TextArea, useToast } from '../../components'
import { GenerateDialog } from '../jobs/GenerateDialog'
import { PositionPickerModal } from '../processes/PositionPickerModal'
import {
  orNull,
  placeOf,
  rateField,
  rateInput,
  requiredText,
  singleTarget,
  SOURCE_LABELS,
  text,
  toRate,
} from './model'
import styles from './Legal.module.css'
import { useCanEdit } from '../useCanEdit'

/** Управленческая должность связи: название, «департамент · блок», нет в оргструктуре. */
export function ManagementValue({ management }: { management: LegalManagement | null }) {
  if (!management) return <span className={styles.muted}>Без связи</span>
  return (
    <span className={styles.management}>
      <span>{management.name}</span>
      <span className={styles.muted}>{placeOf(management)}</span>
      {management.in_orgchart ? null : <Chip tone="undefined">нет в оргструктуре</Chip>}
    </span>
  )
}

/** После правки: карточка — из ответа, список и «Без юридических» перечитываются. */
function useApply() {
  const queryClient = useQueryClient()
  return async (updated: LegalPositionDetail) => {
    queryClient.setQueryData(LK.position(updated.id), updated)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: LK.positions, exact: true }),
      queryClient.invalidateQueries({ queryKey: LK.unlinked }),
    ])
  }
}

const cardSchema = z.object({
  name: requiredText(300, 'Укажите название должности'),
  rate: rateField,
  functions: text(20000),
  requirements: text(20000),
})
type CardValues = z.infer<typeof cardSchema>

const valuesOf = (p: LegalPositionDetail): CardValues => ({
  name: p.name,
  rate: rateInput(p.rate),
  functions: p.functions ?? '',
  requirements: p.requirements ?? '',
})

const CONTENT_HINT =
  'По строке на пункт. Пусто — в ДИ попадёт текст связанной управленческой должности (показан серым).'

function DeleteModal({
  position,
  onClose,
  onDeleted,
}: {
  position: LegalPositionDetail
  onClose: () => void
  onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: () => deleteLegalPosition(position.id),
    onSuccess: async () => {
      onDeleted()
      queryClient.removeQueries({ queryKey: LK.position(position.id) })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LK.positions, exact: true }),
        queryClient.invalidateQueries({ queryKey: LK.unlinked }),
      ])
      toast.show('Должность удалена')
    },
  })
  return (
    <Modal
      open
      title="Удалить должность?"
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
      <p>
        «{position.name}» · {position.legal_entity}
      </p>
      {remove.error ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

function CardBody({
  position,
  onClose,
  onDirty,
}: {
  position: LegalPositionDetail
  onClose: () => void
  /** Есть несохранённые изменения — закрытие окна спрашивает подтверждение. */
  onDirty: (dirty: boolean) => void
}) {
  const toast = useToast()
  // Гость видит карточку без правки, связи и удаления (ADR-22).
  const canEdit = useCanEdit()
  const readOnlyHintId = useId()
  const apply = useApply()
  const [picking, setPicking] = useState(false)
  const [removing, setRemoving] = useState(false)
  // строка файла связки определяется юрлицом, подразделением и названием: их меняет только файл
  const fromFile = position.source === 'file'
  const suggested = position.suggested
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, isDirty },
  } = useForm<CardValues>({ resolver: zodResolver(cardSchema), defaultValues: valuesOf(position) })
  useEffect(() => {
    onDirty(isDirty)
  }, [isDirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])

  const link = useMutation({
    mutationFn: (key: string | null) => patchLegalPosition(position.id, { management_key: key }),
    onSuccess: async (updated) => {
      await apply(updated)
      toast.show(updated.management ? 'Связь сохранена' : 'Связь снята')
    },
  })
  const save = useMutation({
    mutationFn: (values: CardValues) => {
      const body: LegalPositionPatch = {
        ...(fromFile ? {} : { name: values.name, rate: toRate(values.rate) }),
        functions: orNull(values.functions),
        requirements: orNull(values.requirements),
      }
      return patchLegalPosition(position.id, body)
    },
    onSuccess: async (updated) => {
      reset(valuesOf(updated))
      await apply(updated)
      toast.show('Должность сохранена')
    },
  })
  // копируются только непустые части: поле, для которого у управленческой нет текста, остаётся
  const fill = () => {
    if (suggested.functions) setValue('functions', suggested.functions, { shouldDirty: true })
    if (suggested.requirements)
      setValue('requirements', suggested.requirements, { shouldDirty: true })
  }
  const hasSuggested = Boolean(suggested.functions || suggested.requirements)

  return (
    <>
      <dl className={styles.fields}>
        <div>
          <dt className="label">Юридическое лицо</dt>
          <dd>{position.legal_entity}</dd>
        </div>
        <div>
          <dt className="label">Подразделение (юр.)</dt>
          <dd>{position.subdivision || '—'}</dd>
        </div>
        <div>
          <dt className="label">Источник</dt>
          <dd>{SOURCE_LABELS[position.source]}</dd>
        </div>
        <div>
          <dt className="label">Статус</dt>
          <dd>
            <Chip tone={position.is_active ? 'input' : 'neutral'}>
              {position.is_active ? 'активна' : 'неактивна'}
            </Chip>
          </dd>
        </div>
      </dl>

      <section className={styles.block} aria-label="Управленческая должность">
        <h3 className={styles.subTitle}>Управленческая должность</h3>
        {position.management ? (
          <ManagementValue management={position.management} />
        ) : (
          <p className={styles.muted}>Не связана</p>
        )}
        {canEdit ? (
          <div className={styles.actions}>
            <Button variant="secondary" disabled={link.isPending} onClick={() => setPicking(true)}>
              Выбрать управленческую
            </Button>
          </div>
        ) : null}
        {link.error ? (
          <p role="alert" className={styles.error}>
            {errorText(link.error)}
          </p>
        ) : null}
      </section>

      <form
        className={`${styles.form} ${styles.block}`}
        aria-label="Правка должности"
        noValidate
        onSubmit={handleSubmit((values) => save.mutate(values))}
      >
        <div className={styles.row}>
          <Input
            className={styles.grow}
            label="Название должности"
            readOnly={fromFile || !canEdit}
            {...(fromFile ? { 'aria-describedby': readOnlyHintId } : {})}
            error={errors.name?.message}
            {...register('name')}
          />
          <Input
            className={styles.narrow}
            label="Количество ставок"
            inputMode="decimal"
            readOnly={fromFile || !canEdit}
            {...(fromFile ? { 'aria-describedby': readOnlyHintId } : {})}
            error={errors.rate?.message}
            {...register('rate')}
          />
        </div>
        {fromFile && canEdit ? (
          <p id={readOnlyHintId} className={styles.hint}>
            Название и ставки должности из файла связки меняются в файле связки.
          </p>
        ) : null}
        <TextArea
          label="Функции"
          rows={5}
          placeholder={suggested.functions || undefined}
          hint={canEdit ? CONTENT_HINT : undefined}
          readOnly={!canEdit}
          error={errors.functions?.message}
          {...register('functions')}
        />
        <TextArea
          label="Требования"
          rows={4}
          placeholder={suggested.requirements || undefined}
          hint={canEdit ? CONTENT_HINT : undefined}
          readOnly={!canEdit}
          error={errors.requirements?.message}
          {...register('requirements')}
        />
        {position.management && !hasSuggested ? (
          <p className={styles.hint}>
            У управленческой должности нет функций и требований в функциональной матрице.
          </p>
        ) : null}
        {save.error ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
        {canEdit ? (
          <div className={styles.actions}>
            <Button type="submit" disabled={save.isPending || !isDirty}>
              {save.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
            {position.management ? (
              <Button variant="secondary" disabled={!hasSuggested} onClick={fill}>
                Заполнить из управленческой
              </Button>
            ) : null}
            {fromFile ? null : (
              <Button
                variant="text"
                className={styles.actionsEnd}
                onClick={() => setRemoving(true)}
              >
                Удалить должность
              </Button>
            )}
          </div>
        ) : null}
      </form>

      {picking ? (
        <PositionPickerModal
          role="Управленческая должность"
          currentKey={position.management_key}
          canClear={position.management_key !== null}
          clearLabel="Снять связь"
          // в связь уходит только ключ должности (выбор через сотрудника — тоже без ФИО)
          onPick={(pick) => link.mutate(pick ? pick.key : null)}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {removing ? (
        <DeleteModal position={position} onClose={() => setRemoving(false)} onDeleted={onClose} />
      ) : null}
    </>
  )
}

/**
 * Карточка юридической должности (гость — только просмотр, ADR-22): связь с управленческой (окно выбора спринта 27),
 * правка функций и требований ДИ — приоритетнее того, что даёт управленческая («Заполнить из
 * управленческой» копирует его в поля). Название и ставки строки из файла связки — только в
 * файле; ручная должность переименовывается и удаляется.
 */
export function LegalPositionCard({ id, onClose }: { id: number; onClose: () => void }) {
  const canEdit = useCanEdit()
  const detail = useQuery({ queryKey: LK.position(id), queryFn: () => fetchLegalPosition(id) })
  const position = detail.data
  const [dirty, setDirty] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [generating, setGenerating] = useState(false)
  // Esc, клик по фону, «Закрыть»: несохранённая правка не теряется молча (как в карточке процесса)
  const requestClose = () => (dirty ? setConfirming(true) : onClose())
  return (
    <>
      <Modal
        open
        wide
        title={position?.name ?? 'Юридическая должность'}
        onClose={requestClose}
        actions={
          <>
            {canEdit && position?.is_active ? (
              <Button variant="secondary" onClick={() => setGenerating(true)}>
                Сформировать ДИ
              </Button>
            ) : null}
            <Button variant="text" onClick={requestClose} aria-label="Закрыть карточку должности">
              Закрыть
            </Button>
          </>
        }
      >
        {detail.isLoading ? (
          <p className={styles.muted} role="status">
            Загрузка…
          </p>
        ) : !position ? (
          <p role="alert" className={styles.error}>
            {errorText(detail.error)}
          </p>
        ) : (
          <CardBody position={position} onClose={onClose} onDirty={setDirty} />
        )}
      </Modal>
      {generating && position ? (
        <GenerateDialog
          {...singleTarget(position)}
          // ДИ строится по сохранённым данным должности
          note={
            dirty
              ? 'Несохранённые изменения карточки в ДИ не попадут — сначала сохраните их.'
              : undefined
          }
          onClose={() => setGenerating(false)}
        />
      ) : null}
      <Modal
        open={confirming}
        title="Закрыть без сохранения?"
        onClose={() => setConfirming(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Продолжить правку
            </Button>
            <Button onClick={onClose}>Закрыть без сохранения</Button>
          </>
        }
      >
        <p className={styles.muted}>Изменения должности не сохранены и будут потеряны.</p>
      </Modal>
    </>
  )
}

const newSchema = z.object({
  legal_entity: requiredText(300, 'Укажите юридическое лицо'),
  subdivision: text(300).trim(),
  name: requiredText(300, 'Укажите должность'),
  rate: rateField,
})
type NewValues = z.infer<typeof newSchema>

const NEW_FORM_ID = 'legal-position-new'

/** Ручная юридическая должность: связь и содержание ДИ — в её карточке. */
export function NewLegalPositionModal({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (id: number) => void
}) {
  const toast = useToast()
  const apply = useApply()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<NewValues>({
    resolver: zodResolver(newSchema),
    defaultValues: { legal_entity: '', subdivision: '', name: '', rate: '' },
  })
  const create = useMutation({
    mutationFn: (values: NewValues) =>
      createLegalPosition({
        legal_entity: values.legal_entity,
        subdivision: values.subdivision,
        name: values.name,
        rate: toRate(values.rate),
      }),
    onSuccess: async (created) => {
      await apply(created)
      toast.show('Должность добавлена')
      onCreated(created.id)
    },
  })
  return (
    <Modal
      open
      title="Новая юридическая должность"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={NEW_FORM_ID} disabled={create.isPending}>
            {create.isPending ? 'Добавляем…' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={NEW_FORM_ID}
        className={styles.form}
        aria-label="Новая юридическая должность"
        noValidate
        onSubmit={handleSubmit((values) => create.mutate(values))}
      >
        <Input
          label="Юридическое лицо"
          error={errors.legal_entity?.message}
          {...register('legal_entity')}
        />
        <Input
          label="Подразделение (юр.)"
          error={errors.subdivision?.message}
          {...register('subdivision')}
        />
        <div className={styles.row}>
          <Input
            className={styles.grow}
            label="Должность"
            error={errors.name?.message}
            {...register('name')}
          />
          <Input
            className={styles.narrow}
            label="Количество ставок"
            inputMode="decimal"
            error={errors.rate?.message}
            {...register('rate')}
          />
        </div>
        {create.error ? (
          <p role="alert" className={styles.error}>
            {errorText(create.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
