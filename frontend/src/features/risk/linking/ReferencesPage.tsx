import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { useSearchParams } from 'react-router-dom'
import { z } from 'zod'
import {
  assignmentQuery,
  createAssignment,
  createLegalEntity,
  createObject,
  createVnd,
  deleteAssignment,
  deleteLegalEntity,
  deleteObject,
  deleteVnd,
  fetchAssignments,
  fetchObjects,
  fetchVnd,
  patchAssignment,
  patchLegalEntity,
  patchObject,
  patchVnd,
  RLK,
  type RiskAssignment,
  type RiskFundType,
  type RiskObject,
  type RiskVnd,
  type RiskVndStatus,
} from '../../../api/riskLinking'
import { fetchLegalEntities, RMK, type RiskLegalEntity } from '../../../api/riskMatrix'
import {
  Button,
  Card,
  Chip,
  ControlPanel,
  Input,
  Modal,
  Select,
  Tabs,
  TextArea,
  useToast,
} from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useLegalEntities, useProcessOptions } from '../matrix/hooks'
import { dash, dateRu, orNull, ROLE_HINT } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import {
  ASSIGNMENT_SOURCE_LABELS,
  FUND_TYPE_LABELS,
  PROCESS_STATUS_LABELS,
  VND_STATUSES,
  VND_STATUS_LABELS,
  type PositionLike,
} from './model'
import { AssignedChip, PositionLine, PositionSearch, RiskCodes } from './shared'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Справочники'

const TABS = [
  { id: 'vnd', label: 'ВНД' },
  { id: 'entities', label: 'Юрлица' },
  { id: 'objects', label: 'Объекты' },
  { id: 'assignments', label: 'Назначения' },
]

/** «Риски → Справочники» (S19): ВНД, юрлица, объекты, назначения на должности. */
export function ReferencesPage() {
  return (
    <RiskGate title={TITLE}>
      <References />
    </RiskGate>
  )
}

function References() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab')! : 'vnd'
  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE} />
      <Tabs
        items={TABS}
        value={tab}
        onChange={(id) => setParams({ tab: id }, { replace: true })}
        label="Справочники"
      />
      {tab === 'vnd' ? <VndTab /> : null}
      {tab === 'entities' ? <EntitiesTab /> : null}
      {tab === 'objects' ? <ObjectsTab /> : null}
      {tab === 'assignments' ? <AssignmentsTab /> : null}
    </div>
  )
}

/** Обновить всё, что зависит от справочников увязки (карточки, отчёт, списки). */
function useRefresh() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: RMK.all }),
      queryClient.invalidateQueries({ queryKey: RMK.legalEntities }),
    ])
}

/** Удаление записи справочника: используемое — 409 с текстом сервера. */
function useRemove<T>(remove: (item: T) => Promise<void>, message: string) {
  const refresh = useRefresh()
  const toast = useToast()
  return useMutation({
    mutationFn: remove,
    onSuccess: async () => {
      await refresh()
      toast.show(message)
    },
  })
}

function Section({
  title,
  action,
  hint,
  children,
}: {
  title: string
  action?: ReactNode
  hint?: ReactNode
  children: ReactNode
}) {
  // Добавление — администратор и пользователь; гость справочники только читает (ADR-22).
  const canEdit = useCanEdit()
  return (
    <Card>
      <section className={matrixStyles.section} aria-label={title}>
        <div className={matrixStyles.sectionHead}>
          <h3 className={matrixStyles.sectionTitle}>{title}</h3>
          {canEdit ? action : null}
        </div>
        {hint ? <p className={matrixStyles.hint}>{hint}</p> : null}
        {children}
      </section>
    </Card>
  )
}

function FormModal({
  title,
  formId,
  pending,
  onClose,
  children,
}: {
  title: string
  formId: string
  pending: boolean
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            {pending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  )
}

const tooLong = (max: number) => `Не длиннее ${max.toLocaleString('ru-RU')} символов`
const text = (max: number) => z.string().trim().max(max, tooLong(max))
const required = (max: number, message: string) => text(max).min(1, message)
const decimal = (digits: number) =>
  z
    .string()
    .trim()
    .regex(
      new RegExp(`^(\\d{1,12}([.,]\\d{1,${digits}})?)?$`),
      `Число не меньше 0, до ${digits} знаков после запятой`,
    )
const sortField = z
  .string()
  .trim()
  .regex(/^(\d{1,5})?$/, 'Целое число от 0 до 10 000')
  .refine((v) => v === '' || Number(v) <= 10000, 'Целое число от 0 до 10 000')
const toDecimal = (raw: string) => (raw.trim() ? raw.trim().replace(',', '.') : null)

// ---------- ВНД ----------

const vndSchema = z.object({
  code: text(50),
  name: required(2000, 'Укажите название'),
  status: z.enum(VND_STATUSES as [RiskVndStatus, ...RiskVndStatus[]]),
  process_number: z.string(),
  purpose: text(5000),
  responsible_text: text(500),
  priority: text(50),
})
type VndValues = z.infer<typeof vndSchema>

function VndTab() {
  const canEdit = useCanEdit()
  const [editing, setEditing] = useState<RiskVnd | 'new' | null>(null)
  const list = useQuery({ queryKey: RLK.vnd, queryFn: fetchVnd })
  const remove = useRemove((v: RiskVnd) => deleteVnd(v.id), 'ВНД удалён')
  return (
    <Section
      title="ВНД"
      hint="Регламенты и их процессы. ВНД, связанный с рисками, не удаляется — переведите его в архив."
      action={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Добавить ВНД
        </Button>
      }
    >
      <ErrorLine error={list.error ?? remove.error} />
      {list.isLoading ? <Loading /> : null}
      {list.data ? (
        <div className={matrixStyles.scroll}>
          <ResponsiveTable<RiskVnd>
            id="risk.references.vnd"
            card={{ title: ['code', 'name'] }}
            rows={list.data}
            rowKey={(row) => String(row.id)}
            emptyText="ВНД нет"
            columns={[
              { key: 'code', header: 'Код', required: true, render: (row) => dash(row.code) },
              { key: 'name', header: 'Название', required: true, render: (row) => row.name },
              { key: 'status', header: 'Статус', render: (row) => VND_STATUS_LABELS[row.status] },
              {
                key: 'process',
                header: 'Процесс',
                render: (row) =>
                  row.process_number ? (
                    <span className={matrixStyles.cardHead}>
                      {row.process_number}
                      {row.process_status === 'gap' ? (
                        <Chip tone="undefined">{PROCESS_STATUS_LABELS.gap}</Chip>
                      ) : null}
                    </span>
                  ) : (
                    '—'
                  ),
              },
              {
                key: 'resp',
                header: 'Ответственный',
                render: (row) => dash(row.responsible_text),
              },
              {
                key: 'risks',
                header: 'Риски',
                render: (row) => <RiskCodes codes={row.risk_codes} />,
              },
              ...(canEdit
                ? [
                    {
                      key: 'actions',
                      header: '',
                      render: (row: RiskVnd) => (
                        <span className={matrixStyles.rowActions}>
                          <Button variant="text" onClick={() => setEditing(row)}>
                            Изменить
                          </Button>
                          <Button
                            variant="text"
                            aria-label={`Удалить ВНД ${row.code ?? row.name}`}
                            disabled={remove.isPending}
                            onClick={() => remove.mutate(row)}
                          >
                            Удалить
                          </Button>
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
      {editing ? (
        <VndModal vnd={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </Section>
  )
}

function VndModal({ vnd, onClose }: { vnd: RiskVnd | null; onClose: () => void }) {
  const refresh = useRefresh()
  const toast = useToast()
  const processes = useProcessOptions()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<VndValues>({
    resolver: zodResolver(vndSchema),
    defaultValues: {
      code: vnd?.code ?? '',
      name: vnd?.name ?? '',
      status: vnd?.status ?? 'draft',
      process_number: vnd?.process_number ?? '',
      purpose: vnd?.purpose ?? '',
      responsible_text: vnd?.responsible_text ?? '',
      priority: vnd?.priority ?? '',
    },
  })
  const save = useMutation({
    mutationFn: (values: VndValues) => {
      const body = {
        code: orNull(values.code),
        name: values.name.trim(),
        status: values.status,
        process_number: orNull(values.process_number),
        purpose: orNull(values.purpose),
        responsible_text: orNull(values.responsible_text),
        priority: orNull(values.priority),
      }
      return vnd ? patchVnd(vnd.id, body) : createVnd(body)
    },
    onSuccess: async () => {
      await refresh()
      toast.show('ВНД сохранён')
      onClose()
    },
  })
  const processOptions = [{ value: '', label: 'Не указан' }, ...processes.options]
  if (vnd?.process_number && !processOptions.some((o) => o.value === vnd.process_number))
    processOptions.push({ value: vnd.process_number, label: `${vnd.process_number} · разрыв` })
  return (
    <FormModal
      title={vnd ? `ВНД ${vnd.code ?? vnd.name}` : 'Новый ВНД'}
      formId="risk-vnd-form"
      pending={save.isPending}
      onClose={onClose}
    >
      <form
        id="risk-vnd-form"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <Input
          label="Код"
          placeholder="Р-2.1-01"
          error={errors.code?.message}
          {...register('code')}
        />
        <TextArea label="Название" error={errors.name?.message} {...register('name')} />
        <Select
          label="Статус"
          options={VND_STATUSES.map((s) => ({ value: s, label: VND_STATUS_LABELS[s] }))}
          {...register('status')}
        />
        <Select label="Процесс" options={processOptions} {...register('process_number')} />
        <TextArea label="Назначение" error={errors.purpose?.message} {...register('purpose')} />
        <Input
          label="Ответственный"
          error={errors.responsible_text?.message}
          {...register('responsible_text')}
        />
        <p className={matrixStyles.hint}>{ROLE_HINT}</p>
        <Input label="Приоритет" error={errors.priority?.message} {...register('priority')} />
        <ErrorLine error={save.error} />
      </form>
    </FormModal>
  )
}

// ---------- юрлица ----------

const entitySchema = z.object({
  name: required(300, 'Укажите наименование'),
  sort: sortField,
  coefficient: decimal(6),
  is_active: z.boolean(),
})
type EntityValues = z.infer<typeof entitySchema>

function EntitiesTab() {
  const canEdit = useCanEdit()
  const [editing, setEditing] = useState<RiskLegalEntity | 'new' | null>(null)
  const list = useQuery({ queryKey: RMK.legalEntities, queryFn: fetchLegalEntities })
  const remove = useRemove((e: RiskLegalEntity) => deleteLegalEntity(e.id), 'Юрлицо удалено')
  return (
    <Section
      title="Юрлица"
      hint="Основная организация контура и объектовые юрлица. Используемое юрлицо не удаляется — снимите отметку «Действует»."
      action={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Добавить юрлицо
        </Button>
      }
    >
      <ErrorLine error={list.error ?? remove.error} />
      {list.isLoading ? <Loading /> : null}
      {list.data ? (
        <ResponsiveTable<RiskLegalEntity>
          id="risk.references.entities"
          rows={list.data}
          rowKey={(row) => String(row.id)}
          emptyText="Юрлиц нет"
          columns={[
            { key: 'name', header: 'Наименование', required: true, render: (row) => row.name },
            { key: 'sort', header: 'Порядок', numeric: true, render: (row) => row.sort },
            {
              key: 'coef',
              header: 'Коэффициент',
              numeric: true,
              render: (row) => dash(row.coefficient),
            },
            {
              key: 'active',
              header: 'Действует',
              render: (row) => (row.is_active ? 'Да' : <Chip tone="undefined">Нет</Chip>),
            },
            ...(canEdit
              ? [
                  {
                    key: 'actions',
                    header: '',
                    render: (row: RiskLegalEntity) => (
                      <span className={matrixStyles.rowActions}>
                        <Button variant="text" onClick={() => setEditing(row)}>
                          Изменить
                        </Button>
                        <Button
                          variant="text"
                          aria-label={`Удалить юрлицо ${row.name}`}
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(row)}
                        >
                          Удалить
                        </Button>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      {editing ? (
        <EntityModal entity={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </Section>
  )
}

function EntityModal({ entity, onClose }: { entity: RiskLegalEntity | null; onClose: () => void }) {
  const refresh = useRefresh()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<EntityValues>({
    resolver: zodResolver(entitySchema),
    defaultValues: {
      name: entity?.name ?? '',
      sort: entity ? String(entity.sort) : '',
      coefficient: entity?.coefficient != null ? String(entity.coefficient) : '',
      is_active: entity?.is_active ?? true,
    },
  })
  const save = useMutation({
    mutationFn: (values: EntityValues) => {
      const body = {
        name: values.name.trim(),
        sort: values.sort ? Number(values.sort) : null,
        coefficient: toDecimal(values.coefficient),
        is_active: values.is_active,
      }
      return entity ? patchLegalEntity(entity.id, body) : createLegalEntity(body)
    },
    onSuccess: async () => {
      await refresh()
      toast.show('Юрлицо сохранено')
      onClose()
    },
  })
  return (
    <FormModal
      title={entity ? entity.name : 'Новое юрлицо'}
      formId="risk-entity-form"
      pending={save.isPending}
      onClose={onClose}
    >
      <form
        id="risk-entity-form"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <Input label="Наименование" error={errors.name?.message} {...register('name')} />
        <Input
          label="Порядок"
          inputMode="numeric"
          error={errors.sort?.message}
          {...register('sort')}
        />
        <Input
          label="Коэффициент"
          inputMode="decimal"
          error={errors.coefficient?.message}
          {...register('coefficient')}
        />
        <label className={matrixStyles.switch}>
          <input type="checkbox" {...register('is_active')} />
          Действует
        </label>
        <ErrorLine error={save.error} />
      </form>
    </FormModal>
  )
}

// ---------- объекты ----------

const objectSchema = z.object({
  name: required(300, 'Укажите название'),
  legal_entity_id: z.string(),
  address: text(1000),
  fund_type: z.enum(['', 'apartments', 'mkd']),
  mop_area: decimal(2),
  sort: sortField,
  is_active: z.boolean(),
})
type ObjectValues = z.infer<typeof objectSchema>

function ObjectsTab() {
  const canEdit = useCanEdit()
  const [editing, setEditing] = useState<RiskObject | 'new' | null>(null)
  const list = useQuery({ queryKey: RLK.objects, queryFn: fetchObjects })
  const remove = useRemove((o: RiskObject) => deleteObject(o.id), 'Объект удалён')
  return (
    <Section
      title="Объекты"
      hint="Объекты юрлиц: адрес, тип фонда, площадь МОП."
      action={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Добавить объект
        </Button>
      }
    >
      <ErrorLine error={list.error ?? remove.error} />
      {list.isLoading ? <Loading /> : null}
      {list.data ? (
        <ResponsiveTable<RiskObject>
          id="risk.references.objects"
          rows={list.data}
          rowKey={(row) => String(row.id)}
          emptyText="Объектов пока нет"
          columns={[
            { key: 'name', header: 'Объект', required: true, render: (row) => row.name },
            { key: 'entity', header: 'Юрлицо', render: (row) => dash(row.legal_entity_name) },
            { key: 'address', header: 'Адрес', render: (row) => dash(row.address) },
            {
              key: 'fund',
              header: 'Тип фонда',
              render: (row) => (row.fund_type ? FUND_TYPE_LABELS[row.fund_type] : '—'),
            },
            {
              key: 'mop',
              header: 'Площадь МОП, м²',
              numeric: true,
              render: (row) => (row.mop_area === null ? '—' : row.mop_area.toLocaleString('ru-RU')),
            },
            {
              key: 'active',
              header: 'Действует',
              render: (row) => (row.is_active ? 'Да' : <Chip tone="undefined">Нет</Chip>),
            },
            ...(canEdit
              ? [
                  {
                    key: 'actions',
                    header: '',
                    render: (row: RiskObject) => (
                      <span className={matrixStyles.rowActions}>
                        <Button variant="text" onClick={() => setEditing(row)}>
                          Изменить
                        </Button>
                        <Button
                          variant="text"
                          aria-label={`Удалить объект ${row.name}`}
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(row)}
                        >
                          Удалить
                        </Button>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      ) : null}
      {editing ? (
        <ObjectModal object={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </Section>
  )
}

function ObjectModal({ object, onClose }: { object: RiskObject | null; onClose: () => void }) {
  const refresh = useRefresh()
  const toast = useToast()
  const entities = useLegalEntities()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ObjectValues>({
    resolver: zodResolver(objectSchema),
    defaultValues: {
      name: object?.name ?? '',
      legal_entity_id: object?.legal_entity_id ? String(object.legal_entity_id) : '',
      address: object?.address ?? '',
      fund_type: object?.fund_type ?? '',
      mop_area: object?.mop_area != null ? String(object.mop_area) : '',
      sort: object ? String(object.sort) : '0',
      is_active: object?.is_active ?? true,
    },
  })
  const save = useMutation({
    mutationFn: (values: ObjectValues) => {
      const body = {
        name: values.name.trim(),
        legal_entity_id: values.legal_entity_id ? Number(values.legal_entity_id) : null,
        address: orNull(values.address),
        fund_type: (values.fund_type || null) as RiskFundType | null,
        mop_area: toDecimal(values.mop_area),
        sort: values.sort ? Number(values.sort) : 0,
        is_active: values.is_active,
      }
      return object ? patchObject(object.id, body) : createObject(body)
    },
    onSuccess: async () => {
      await refresh()
      toast.show('Объект сохранён')
      onClose()
    },
  })
  return (
    <FormModal
      title={object ? object.name : 'Новый объект'}
      formId="risk-object-form"
      pending={save.isPending}
      onClose={onClose}
    >
      <form
        id="risk-object-form"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <Input label="Название" error={errors.name?.message} {...register('name')} />
        <Select
          label="Юрлицо"
          options={[{ value: '', label: 'Не указано' }, ...entities.options]}
          {...register('legal_entity_id')}
        />
        <Input label="Адрес" error={errors.address?.message} {...register('address')} />
        <Select
          label="Тип фонда"
          options={[
            { value: '', label: 'Не указан' },
            { value: 'apartments', label: FUND_TYPE_LABELS.apartments },
            { value: 'mkd', label: FUND_TYPE_LABELS.mkd },
          ]}
          {...register('fund_type')}
        />
        <Input
          label="Площадь МОП"
          unit="м²"
          inputMode="decimal"
          error={errors.mop_area?.message}
          {...register('mop_area')}
        />
        <Input
          label="Порядок"
          inputMode="numeric"
          error={errors.sort?.message}
          {...register('sort')}
        />
        <label className={matrixStyles.switch}>
          <input type="checkbox" {...register('is_active')} />
          Действует
        </label>
        <ErrorLine error={save.error} />
      </form>
    </FormModal>
  )
}

// ---------- назначения ----------

/** Сотрудник назначения — только код или учётная запись; ФИО — только в органиграмме (ADR-07). */
function employeeOf(row: RiskAssignment): string {
  const parts = [
    row.employee_code ? `код ${row.employee_code}` : '',
    row.user_login ? `учётная запись ${row.user_login}` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : 'по строке оргструктуры'
}

function AssignmentsTab() {
  const canEdit = useCanEdit()
  const [params, setParams] = useSearchParams()
  const positionKey = params.get('position') ?? ''
  const active = params.get('active') === 'true'
  const source = params.get('source') ?? ''
  const search = assignmentQuery({
    position_key: positionKey || undefined,
    active: active ? true : undefined,
    source: source === 'org' || source === 'manual' ? source : undefined,
  })
  const list = useQuery({
    queryKey: RLK.assignments(search),
    queryFn: () => fetchAssignments(search),
  })
  const [editing, setEditing] = useState<RiskAssignment | 'new' | null>(null)
  const remove = useRemove((a: RiskAssignment) => deleteAssignment(a.id), 'Назначение удалено')
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  return (
    <Section
      title="Назначения"
      hint="Сотрудник ↔ должность с даты по дату. Владелец риска — должность; назначенный на неё сотрудник ведёт риск. ФИО сотрудников — только в органиграмме."
      action={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Добавить назначение
        </Button>
      }
    >
      <ControlPanel active={Number(source !== '') + Number(active) + Number(positionKey !== '')}>
        <div className={matrixStyles.grid} role="search" aria-label="Фильтры назначений">
          <Select
            label="Источник"
            options={[
              { value: '', label: 'Все' },
              { value: 'org', label: ASSIGNMENT_SOURCE_LABELS.org },
              { value: 'manual', label: ASSIGNMENT_SOURCE_LABELS.manual },
            ]}
            value={source}
            onChange={(event) => set('source', event.target.value)}
          />
          <label className={matrixStyles.switch}>
            <input
              type="checkbox"
              checked={active}
              onChange={(event) => set('active', event.target.checked ? 'true' : '')}
            />
            Только действующие
          </label>
          {positionKey ? (
            <span className={matrixStyles.cardHead}>
              <span className={matrixStyles.meta}>Отбор по одной должности</span>
              <Button variant="text" onClick={() => set('position', '')}>
                Все должности
              </Button>
            </span>
          ) : null}
        </div>
      </ControlPanel>
      <ErrorLine error={list.error ?? remove.error} />
      {list.isLoading ? <Loading /> : null}
      {list.data ? (
        <div className={matrixStyles.scroll}>
          <ResponsiveTable<RiskAssignment>
            id="risk.references.assignments"
            rows={list.data}
            rowKey={(row) => String(row.id)}
            emptyText="Назначений нет"
            columns={[
              {
                key: 'position',
                header: 'Должность',
                required: true,
                render: (row) =>
                  [row.position_name ?? row.position_key, row.department]
                    .filter(Boolean)
                    .join(' · '),
              },
              { key: 'from', header: 'С', render: (row) => dateRu(row.started_on) },
              { key: 'to', header: 'По', render: (row) => dateRu(row.ended_on) },
              {
                key: 'source',
                header: 'Источник',
                render: (row) => ASSIGNMENT_SOURCE_LABELS[row.source],
              },
              {
                key: 'active',
                header: 'Действует',
                render: (row) => (row.active ? <AssignedChip assigned /> : <Chip>Закрыто</Chip>),
              },
              { key: 'employee', header: 'Сотрудник', render: employeeOf },
              { key: 'comment', header: 'Комментарий', render: (row) => dash(row.comment) },
              ...(canEdit
                ? [
                    {
                      key: 'actions',
                      header: '',
                      render: (row: RiskAssignment) => (
                        <span className={matrixStyles.rowActions}>
                          <Button variant="text" onClick={() => setEditing(row)}>
                            {row.source === 'org' ? 'Закрыть датой' : 'Изменить'}
                          </Button>
                          {row.source === 'manual' ? (
                            <Button
                              variant="text"
                              aria-label={`Удалить назначение № ${row.id}`}
                              disabled={remove.isPending}
                              onClick={() => remove.mutate(row)}
                            >
                              Удалить
                            </Button>
                          ) : null}
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
      {editing ? (
        <AssignmentModal
          assignment={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Section>
  )
}

const DATE = /^(\d{4}-\d{2}-\d{2})?$/
const assignmentSchema = z
  .object({
    started_on: z.string().regex(DATE, 'Дата в формате ГГГГ-ММ-ДД'),
    ended_on: z.string().regex(DATE, 'Дата в формате ГГГГ-ММ-ДД'),
    employee_code: z
      .string()
      .trim()
      .max(50, tooLong(50))
      .regex(/^[A-Za-z0-9\-./]*$/, 'Только латиница, цифры и знаки - . /'),
    comment: text(2000),
  })
  .refine((v) => !v.started_on || !v.ended_on || v.ended_on >= v.started_on, {
    path: ['ended_on'],
    message: 'Дата окончания — не раньше даты начала',
  })
type AssignmentValues = z.infer<typeof assignmentSchema>

/**
 * Назначение: ручное — все поля; из оргструктуры — только дата окончания (закрыть).
 * Сотрудник — табельный код (ФИО не вводится и не хранится).
 */
function AssignmentModal({
  assignment,
  onClose,
}: {
  assignment: RiskAssignment | null
  onClose: () => void
}) {
  const refresh = useRefresh()
  const toast = useToast()
  const [position, setPosition] = useState<PositionLike | null>(null)
  const [positionError, setPositionError] = useState('')
  const fromOrg = assignment?.source === 'org'
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<AssignmentValues>({
    resolver: zodResolver(assignmentSchema),
    defaultValues: {
      started_on: assignment?.started_on ?? '',
      ended_on: assignment?.ended_on ?? '',
      employee_code: assignment?.employee_code ?? '',
      comment: assignment?.comment ?? '',
    },
  })
  const save = useMutation({
    mutationFn: (values: AssignmentValues) => {
      if (assignment && fromOrg)
        return patchAssignment(assignment.id, { ended_on: values.ended_on || null })
      const body = {
        started_on: values.started_on || null,
        ended_on: values.ended_on || null,
        employee_code: orNull(values.employee_code),
        comment: orNull(values.comment),
      }
      return assignment
        ? patchAssignment(assignment.id, body)
        : createAssignment({ ...body, position_key: position!.key })
    },
    onSuccess: async () => {
      await refresh()
      toast.show('Назначение сохранено')
      onClose()
    },
  })
  const submit = handleSubmit((values) => {
    if (!assignment && !position) {
      setPositionError('Выберите должность')
      return
    }
    save.mutate(values)
  })
  return (
    <FormModal
      title={assignment ? 'Назначение' : 'Новое назначение'}
      formId="risk-assignment-form"
      pending={save.isPending}
      onClose={onClose}
    >
      <form id="risk-assignment-form" className={matrixStyles.form} onSubmit={submit} noValidate>
        {assignment ? (
          <p className={matrixStyles.text}>
            {[assignment.position_name ?? assignment.position_key, assignment.department]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : (
          <>
            {position ? (
              <PositionLine position={position} />
            ) : (
              <span className={matrixStyles.meta}>Должность не выбрана</span>
            )}
            <PositionSearch
              onPick={(p) => {
                setPosition(p)
                setPositionError('')
              }}
            />
            {positionError ? (
              <span role="alert" className={matrixStyles.error}>
                {positionError}
              </span>
            ) : null}
          </>
        )}
        {fromOrg ? (
          <p className={matrixStyles.hint}>
            Назначение из оргструктуры можно только закрыть датой; остальное меняется загрузкой
            оргструктуры.
          </p>
        ) : null}
        <Input
          label="С даты"
          type="date"
          disabled={fromOrg}
          error={errors.started_on?.message}
          {...register('started_on')}
        />
        <Input
          label="По дату"
          type="date"
          error={errors.ended_on?.message}
          {...register('ended_on')}
        />
        {fromOrg ? null : (
          <>
            <Input
              label="Табельный код сотрудника"
              error={errors.employee_code?.message}
              {...register('employee_code')}
            />
            <TextArea
              label="Комментарий"
              error={errors.comment?.message}
              {...register('comment')}
            />
            <p className={matrixStyles.hint}>Без ФИО: сотрудник — только по коду.</p>
          </>
        )}
        <ErrorLine error={save.error} />
      </form>
    </FormModal>
  )
}
