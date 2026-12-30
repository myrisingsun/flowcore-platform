import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import {
  createProcess,
  fetchNextNumber,
  fetchProcess,
  fetchProcessTree,
  invalidateProcessData,
  patchProcess,
  PK,
  type Process,
  type ProcessCreate,
  type ProcessNode,
  type ProcessPatch,
  type ProcessRole,
} from '../../api/processes'
import { ApiError } from '../../api/client'
import { fetchProcessModel, PMK, type Flow, type TriggerInput } from '../../api/processModel'
import { errorText, fetchTree, QK } from '../../api/reference'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../components'
import { cx } from '../../components/cx'
import {
  hasIntervalErrors,
  intervalErrors,
  intervalRows,
  sameIntervals,
  spanNote,
  spansOf,
  spanText,
  stageLookup,
  type StageLookup,
} from '../process-model/stages'
import {
  codeHint,
  displayCode,
  DURATION_UNIT_OPTIONS,
  flatten,
  FLOW_NO_NAME,
  levelOf,
  PROCESS_FIELD_LABELS as L,
  processOption,
  receiptText,
} from './model'
import { PositionPickerModal, type RolePick } from './PositionPickerModal'
import { ProcessRoleValue } from './ProcessRoleValue'
import { RolesField } from './ProcessRoles'
import { StagesField } from './ProcessStages'
import { mergeRoles, roleRow, sameRoles, type RoleRow } from './roles'
import styles from './Processes.module.css'
import { UnitPicker } from './UnitPicker'

const ROLES: ProcessRole[] = ['owner', 'manager', 'methodologist']
/** Свободные тексты карточки: пустая строка в правке очищает поле. */
const TEXT_FIELDS = [
  'map_code',
  'business_unit',
  'responsible_unit',
  'it_level',
  'direction',
  'note',
  'trigger',
] as const
type TextField = (typeof TEXT_FIELDS)[number]
/** При создании подпроцесса эти поля берутся от родителя. */
const FROM_PARENT = ['business_unit', 'responsible_unit', 'direction', 'it_level'] as const

const NUMBER_RE = /^\d+(?:\.\d+)*$/
/** numeric(8,2): до 999 999,99, не больше двух знаков после запятой (точка или запятая). */
const DURATION_RE = /^\d{1,6}(?:[.,]\d{1,2})?$/

const limit = (max: number) =>
  z
    .string()
    .refine((v) => v.trim().length <= max, `Не более ${max.toLocaleString('ru-RU')} символов`)

const roleSchema = z.object({
  key: z.string().nullable(),
  label: z.string().nullable(),
  via: z.object({ id: z.number(), fio: z.string() }).nullable(),
  /** роль выбрана или очищена в форме */
  touched: z.boolean(),
})
type RoleDraft = z.infer<typeof roleSchema>

const fields = z.object({
  name: z
    .string()
    .refine((v) => v.trim() !== '', 'Укажите название процесса')
    .refine((v) => v.trim().length <= 500, 'Не более 500 символов'),
  number: z
    .string()
    .refine(
      (v) => v.trim() === '' || (v.trim().length <= 50 && NUMBER_RE.test(v.trim())),
      'Номер — цифры через точку, например 2.1.3',
    ),
  kind: limit(200),
  map_code: limit(100),
  business_unit: limit(200),
  responsible_unit: limit(10_000),
  it_level: limit(10_000),
  direction: limit(10_000),
  note: limit(10_000),
  trigger: limit(10_000),
  duration_value: z
    .string()
    .refine(
      (v) => v.trim() === '' || DURATION_RE.test(v.trim()),
      'Число от 0 до 999 999,99, не больше двух знаков после запятой',
    ),
  duration_unit: z.enum(['days', 'workdays', 'hours']),
  /** запуск процесса (правка): '' — событие текстом, иначе id входа */
  trigger_flow: z.string(),
  /** этапы (правка, спринт 56): id этапов из списков */
  stages: z.array(z.object({ from: z.string(), to: z.string() })),
  /** роли процесса (правка, спринт 57): строки задаёт окно выбора, проверять нечего */
  roles: z.custom<RoleRow[]>(),
  owner: roleSchema,
  manager: roleSchema,
  methodologist: roleSchema,
})
type Values = z.infer<typeof fields>

/**
 * Новый процесс верхнего уровня без типа получает тип из названия (сервер); тип — до 200
 * символов, поэтому при длинном названии тип нужно указать. Изменённые этапы проверяются по
 * справочнику `lookup`; тексты ошибок строк показывает `StagesField`.
 */
const schemaOf = (root: boolean, process: Process | null, lookup: StageLookup) =>
  fields.superRefine((v, ctx) => {
    if (
      process &&
      !sameIntervals(v.stages, intervalRows(process.stages)) &&
      hasIntervalErrors(intervalErrors(v.stages, lookup, true))
    )
      ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Проверьте этапы' })
    if (root && v.kind.trim() === '' && v.name.trim().length > 200)
      ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Укажите тип (до 200 символов)' })
  })

const EMPTY_ROLE: RoleDraft = { key: null, label: null, via: null, touched: false }

const keyOf = (p: Process, role: ProcessRole): string | null => p[`${role}_key`] ?? null

/** Значение выбора «Запуск процесса»: id запускающего входа или '' — событие текстом. */
const EVENT = ''
const triggerFlowOf = (p: Process): string =>
  p.trigger_input ? String(p.trigger_input.flow_id) : EVENT

/** Срок для API: «2,5» → «2.5»; пусто — null. */
const durationOf = (raw: string): string | null => {
  const value = raw.trim().replace(',', '.')
  return value === '' ? null : value
}

function valuesOf(p: Process): Values {
  const text = (f: TextField) => p[f] ?? ''
  return {
    name: p.name,
    // номер и тип в правке не меняются (и не проверяются)
    number: '',
    kind: '',
    ...(Object.fromEntries(TEXT_FIELDS.map((f) => [f, text(f)])) as Record<TextField, string>),
    duration_value:
      p.duration_value === null || p.duration_value === undefined
        ? ''
        : String(p.duration_value).replace('.', ','),
    duration_unit: p.duration_unit,
    trigger_flow: triggerFlowOf(p),
    stages: intervalRows(p.stages),
    roles: rolesOf(p),
    ...(Object.fromEntries(
      ROLES.map((role) => [
        role,
        { key: keyOf(p, role), label: p[role], via: null, touched: false },
      ]),
    ) as Record<ProcessRole, RoleDraft>),
  }
}

function emptyValues(parent: Process | null): Values {
  const values: Values = {
    name: '',
    number: '',
    kind: '',
    ...(Object.fromEntries(TEXT_FIELDS.map((f) => [f, ''])) as Record<TextField, string>),
    duration_value: '',
    duration_unit: 'days',
    trigger_flow: EVENT,
    stages: [],
    roles: [],
    owner: EMPTY_ROLE,
    manager: EMPTY_ROLE,
    methodologist: EMPTY_ROLE,
  }
  if (parent) for (const f of FROM_PARENT) values[f] = parent[f] ?? ''
  return values
}

/** Роль изменена: другая должность, выбор через сотрудника или очищен текст из файла. */
function roleChanged(process: Process, role: ProcessRole, d: RoleDraft): boolean {
  if (!d.touched) return false
  return (
    d.key !== keyOf(process, role) || d.via !== null || (d.key === null && process[role] !== null)
  )
}

const rolesOf = (p: Process): RoleRow[] => (p.roles ?? []).map(roleRow)
const rolesBody = (rows: readonly RoleRow[]) =>
  rows.map((r) => ({ role: r.role, position_key: r.key }))

/** Правка: только изменённые поля; роли — ключом должности (null — очистить), через сотрудника — id. */
function patchOf(process: Process, v: Values): ProcessPatch {
  const body: ProcessPatch = {}
  const name = v.name.trim()
  if (name !== process.name.trim()) body.name = name
  for (const f of TEXT_FIELDS) {
    const next = v[f].trim()
    if (next !== (process[f] ?? '').trim()) body[f] = next
  }
  const value = durationOf(v.duration_value)
  if ((value === null ? null : Number(value)) !== (process.duration_value ?? null))
    body.duration_value = value
  // единица без срока ничего не значит
  if (value !== null && v.duration_unit !== process.duration_unit)
    body.duration_unit = v.duration_unit
  // запускающий вход — только при смене выбора; null — триггер снова только текстом
  if (v.trigger_flow !== triggerFlowOf(process))
    body.trigger_flow_id = v.trigger_flow === EVENT ? null : Number(v.trigger_flow)
  if (!sameIntervals(v.stages, intervalRows(process.stages)))
    body.stages = v.stages.map((s) => ({
      from_stage_id: Number(s.from),
      to_stage_id: Number(s.to),
    }))
  // набор ролей заменяется целиком; перед записью — слияние со свежим (`saveEdit`)
  if (!sameRoles(v.roles, rolesOf(process))) body.roles = rolesBody(v.roles)
  for (const role of ROLES) {
    const d = v[role]
    if (!roleChanged(process, role, d)) continue
    body[`${role}_key`] = d.key
    if (d.via) body.via_person = { ...body.via_person, [role]: d.via.id }
  }
  return body
}

/** Этапы за время правки изменил кто-то ещё: ничего не записано. */
const STAGES_CHANGED = 'stages-changed'
type Saved = { process: Process; rolesMerged: boolean }

/**
 * Сохранение правки. Этапы и роли заменяются набором, а снимок `process` мог устареть, поэтому
 * перед записью процесс перечитывается: к свежим ролям применяются только свои добавления и
 * удаления; чужая правка этапов останавливает сохранение — интервалы не объединить.
 */
async function saveEdit(process: Process, v: Values): Promise<Saved | typeof STAGES_CHANGED> {
  const body = patchOf(process, v)
  if (!body.roles && !body.stages)
    return { process: await patchProcess(process.number, body), rolesMerged: false }
  const fresh = await fetchProcess(process.number)
  if (body.stages) {
    const now = intervalRows(fresh.stages)
    if (sameIntervals(v.stages, now)) delete body.stages
    else if (!sameIntervals(now, intervalRows(process.stages))) return STAGES_CHANGED
  }
  let rolesMerged = false
  if (body.roles) {
    const now = rolesOf(fresh)
    const merged = mergeRoles(rolesOf(process), v.roles, now)
    rolesMerged = !sameRoles(rolesOf(process), now)
    if (sameRoles(merged, now)) delete body.roles
    else body.roles = rolesBody(merged)
  }
  // всё введённое уже на сервере — записывать нечего
  const saved = Object.keys(body).length > 0 ? await patchProcess(process.number, body) : fresh
  return { process: saved, rolesMerged }
}

/**
 * Создание: только заполненные поля; тип — только у процесса верхнего уровня. Код по карте
 * (ADR-24): не трогали — ключа нет, код подставит сервер под блокировкой контура (подсказка в
 * форме могла устареть); изменён — введённое значение, пусто — null.
 */
function createOf(parent: Process | null, v: Values, codeEdited: boolean): ProcessCreate {
  const body: ProcessCreate = { name: v.name.trim() }
  if (parent) body.parent_number = parent.number
  const number = v.number.trim()
  if (number) body.number = number
  if (!parent && v.kind.trim()) body.kind = v.kind.trim()
  for (const f of TEXT_FIELDS) {
    const text = v[f].trim()
    if (f !== 'map_code' && text) body[f] = text
  }
  if (codeEdited) body.map_code = v.map_code.trim() || null
  const value = durationOf(v.duration_value)
  if (value !== null) {
    body.duration_value = value
    body.duration_unit = v.duration_unit
  }
  for (const role of ROLES) {
    const d = v[role]
    if (!d.key) continue
    body[`${role}_key`] = d.key
    if (d.via) body.via_person = { ...body.via_person, [role]: d.via.id }
  }
  return body
}

/**
 * Роль в форме — компактно: подпись и «Выбрать» (окно выбора должности), значение под ними
 * (свободного текста нет, ADR-15).
 */
function RoleField({
  label,
  value,
  onChoose,
}: {
  label: string
  value: RoleDraft
  onChoose: () => void
}) {
  return (
    <div className={styles.roleEdit} role="group" aria-label={label}>
      <div className={styles.roleHead}>
        <span className={styles.roleLabel}>{label}</span>
        <Button
          variant="secondary"
          className={styles.roleChoose}
          aria-label={`Выбрать из структуры: ${label}`}
          onClick={onChoose}
        >
          Выбрать
        </Button>
      </div>
      <p className={styles.roleValue}>
        {value.label || <span className={styles.muted}>Не указан</span>}
      </p>
      {value.via ? <span className={styles.roleNote}>через сотрудника {value.via.fio}</span> : null}
      {value.key === null && value.label ? (
        <span className={styles.roleNote}>Текст из файла — выберите должность из структуры</span>
      ) : null}
    </div>
  )
}

/**
 * Подпись входа в «Запуск процесса»: «Получение «…» от …»; вход без названия (ADR-31) — источником:
 * «код — название» процесса, номер с пометкой (нет в перечне) или внешняя сторона.
 */
function inputLabel(input: Omit<TriggerInput, 'flow_id'>): string {
  if (input.name.trim()) return receiptText(input)
  if (input.source_number)
    return input.source_name
      ? `${displayCode({ map_code: input.source_map_code, number: input.source_number })} — ${input.source_name}`
      : `${input.source_number} (нет в перечне)`
  return input.source_text?.trim() || FLOW_NO_NAME
}

/**
 * Варианты «Запуск процесса»: событие текстом и входы процесса (`inputLabel`). Текущий
 * запускающий вход есть в списке и до загрузки связей (из `trigger_input`) — выбор не сбивается.
 */
function triggerOptionsOf(
  process: Process,
  flows: readonly Flow[] | undefined,
  tree: readonly ProcessNode[] | undefined,
): Array<{ value: string; label: string }> {
  const byNumber = new Map(flatten(tree ?? []).map((p) => [p.number, p]))
  const options = (flows ?? [])
    .filter((f) => f.target_number === process.number)
    .map((f) => ({
      value: String(f.id),
      label: inputLabel({
        name: f.name,
        source_number: f.source_number,
        source_name: (f.source_number && byNumber.get(f.source_number)?.name) || null,
        source_map_code: (f.source_number && byNumber.get(f.source_number)?.map_code) || null,
        source_text: f.source_text,
      }),
    }))
  const current = process.trigger_input
  if (current && !options.some((o) => o.value === String(current.flow_id)))
    options.unshift({ value: String(current.flow_id), label: inputLabel(current) })
  return [{ value: EVENT, label: 'Событие (текст)' }, ...options]
}

/** 409 «Код … уже у процесса …» — ошибка поля «Код по карте», а не всей формы. */
const isCodeConflict = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409 && error.message.startsWith('Код ')

export type FormSection = 'main' | 'stages'

export type ProcessFormMode =
  | { mode: 'edit'; process: Process }
  /** parent = null — процесс верхнего уровня (новый тип) */
  | { mode: 'create'; parent: Process | null }

/**
 * Форма процесса (спринт 33, ADR-23) — одна для создания и правки, все поля карточки, сетка в
 * 3 колонки (спринт 34). При создании номер и код по карте предлагает сервер (можно изменить,
 * ADR-24), поля подразделений, направления и ИТ — от родителя; в запрос — только заполненные
 * поля. При правке — только изменённые; номер, родитель и тип не меняются. Ошибки сервера
 * (409, 422) — текстом под формой; дубль кода по схеме — под «Код по карте». В правке у триггера
 * — выбор «Запуск процесса»: событие текстом или один из входов процесса (спринт 35, ADR-25),
 * текст остаётся уточнением.
 */
export function ProcessForm({
  onDone,
  onCancel,
  onDirty,
  onPending,
  formId,
  section = 'main',
  onSection,
  hideActions = false,
  ...target
}: ProcessFormMode & {
  /** Сохранено. В правке карточки режим не выключается — решает карточка (ADR-40). */
  onDone: (saved: Process) => void
  onCancel: () => void
  /** Есть несохранённые изменения — закрытие окна спрашивает подтверждение. */
  onDirty: (dirty: boolean) => void
  /** Запрос сохранения в пути — подвал карточки блокирует кнопки. */
  onPending?: (pending: boolean) => void
  /** id формы: кнопка «Сохранить» подвала карточки отправляет её атрибутом `form` */
  formId?: string
  /** видимая часть формы: вкладка карточки «Основное» или «Этапы и роли» (спринт 56) */
  section?: FormSection
  /** ошибка на другой вкладке — показать её */
  onSection?: (section: FormSection) => void
  /** без своих «Отмена» / «Сохранить» — они в подвале карточки */
  hideActions?: boolean
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const source = target.mode === 'edit' ? target.process : null
  /** этапы сервера после «Обновить данные»: с ними сравнивается введённое */
  const [serverStages, setServerStages] = useState<Process['stages'] | null>(null)
  const editing = source && serverStages ? { ...source, stages: serverStages } : source
  /** этапы на сервере изменились после входа в правку: сохранение остановлено */
  const [stagesStale, setStagesStale] = useState(false)
  const parent = target.mode === 'create' ? target.parent : null
  const [picking, setPicking] = useState<ProcessRole | null>(null)
  // запуск процесса (правка): входы процесса — связи, где он получатель; этапы справочника
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel, enabled: !!editing })
  const stages = model.data?.stages ?? []
  const {
    register,
    handleSubmit,
    control,
    setValue,
    setError,
    setFocus,
    resetField,
    getFieldState,
    formState: { errors, isDirty, dirtyFields, isSubmitted },
  } = useForm<Values>({
    resolver: zodResolver(
      schemaOf(target.mode === 'create' && parent === null, editing, stageLookup(stages)),
    ),
    defaultValues: editing ? valuesOf(editing) : emptyValues(parent),
  })
  const roles = useWatch({
    control,
    compute: (v: Values) => ({
      owner: v.owner,
      manager: v.manager,
      methodologist: v.methodologist,
    }),
  })
  const stageRows = useWatch({ control, name: 'stages' })
  // правка: есть изменённые поля; этапы сравниваются с сервером (`serverStages`); создание — любое
  // изменение формы
  const fieldsDirty = useWatch({
    control,
    compute: (v: Values) =>
      source !== null && Object.keys(patchOf(source, v)).some((key) => key !== 'stages'),
  })
  const dirty = editing
    ? fieldsDirty || !sameIntervals(stageRows, intervalRows(editing.stages))
    : isDirty
  useEffect(() => {
    onDirty(dirty)
  }, [dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])

  // номер и код нового процесса — подсказка сервера, пока их не изменили вручную
  // (подстановка — не изменение формы)
  const next = useQuery({
    queryKey: PK.nextNumber(parent?.number ?? null),
    queryFn: () => fetchNextNumber(parent?.number ?? null),
    enabled: !editing,
    gcTime: 0,
  })
  useEffect(() => {
    if (!next.data) return
    if (!getFieldState('number').isDirty) resetField('number', { defaultValue: next.data.number })
    if (!getFieldState('map_code').isDirty)
      resetField('map_code', { defaultValue: next.data.map_code ?? '' })
  }, [next.data, getFieldState, resetField])
  // пояснение — только к подсказке: свой код пользователя не поясняется
  const hint = editing || dirtyFields.map_code ? undefined : codeHint(parent, next.data?.map_code)

  const tree = useQuery({
    queryKey: PK.tree,
    queryFn: fetchProcessTree,
    staleTime: 60_000,
    enabled: !!editing,
  })
  const triggerFlow = useWatch({ control, name: 'trigger_flow' })
  const roleRows = useWatch({ control, name: 'roles' })
  // справочник расчёта: пустой или недоступный — поля остаются текстовыми
  const unitTree = useQuery({ queryKey: QK.tree, queryFn: fetchTree, staleTime: 60_000 })
  const units = unitTree.data ?? []
  const [businessUnit, responsibleUnit] = useWatch({
    control,
    name: ['business_unit', 'responsible_unit'],
  })
  const triggerOptions = editing ? triggerOptionsOf(editing, model.data?.flows, tree.data) : []

  const save = useMutation({
    mutationFn: async (v: Values): Promise<Saved | typeof STAGES_CHANGED> =>
      editing
        ? saveEdit(editing, v)
        : {
            process: await createProcess(createOf(parent, v, getFieldState('map_code').isDirty)),
            rolesMerged: false,
          },
    onSuccess: async (result) => {
      if (result === STAGES_CHANGED) {
        setStagesStale(true)
        onSection?.('stages')
        return
      }
      const { process: saved, rolesMerged } = result
      await invalidateProcessData(queryClient)
      toast.show(
        !editing
          ? `Процесс ${saved.number} создан`
          : rolesMerged
            ? 'Процесс сохранён. Роли изменил кто-то ещё — ваша и чужая правки объединены'
            : 'Процесс сохранён',
      )
      onDone(saved)
    },
    onError: (error) => {
      if (!isCodeConflict(error)) return
      flushSync(() => onSection?.('main'))
      setError('map_code', { type: 'server', message: error.message })
    },
  })
  // на время запроса поля заблокированы и фокус теряют; после отказа он возвращается
  const sentFrom = useRef<HTMLElement | null>(null)
  const failure = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (save.isPending || !save.error) return
    if (isCodeConflict(save.error)) setFocus('map_code')
    else {
      const lost = () => document.activeElement?.matches('body, :disabled') ?? true
      if (lost()) sentFrom.current?.focus()
      // «Сохранить» в подвале карточки ещё заблокирована — фокус на причину отказа
      if (lost()) failure.current?.focus()
    }
  }, [save.isPending, save.error, setFocus])
  /** «Обновить данные»: этапы — с сервера для сравнения, введённое остаётся в полях */
  const refresh = useMutation({
    mutationFn: () => fetchProcess((source as Process).number),
    onSuccess: async (fresh) => {
      await invalidateProcessData(queryClient)
      setServerStages(fresh.stages ?? [])
      setStagesStale(false)
    },
  })
  // «Обновить данные» после нажатия исчезает — фокус остаётся на сообщении
  const notice = useRef<HTMLDivElement>(null)
  const noticeShown = stagesStale || serverStages !== null
  useEffect(() => {
    if (noticeShown) notice.current?.focus()
  }, [noticeShown, stagesStale])
  /** в полях — те же этапы, что на сервере */
  const stagesTaken = sameIntervals(stageRows, intervalRows(serverStages ?? undefined))
  const serverSpans = spansOf(serverStages ?? [], stageLookup(stages))
  const pending = save.isPending || refresh.isPending
  useEffect(() => {
    onPending?.(pending)
  }, [pending, onPending])
  useEffect(() => () => onPending?.(false), [onPending])
  const submit = handleSubmit(
    (v) => {
      // повторное нажатие во время сохранения (кнопка подвала не знает о запросе) — без дубля
      if ((dirty || !editing) && !pending) save.mutate(v)
    },
    (invalid) =>
      onSection?.(Object.keys(invalid).some((key) => key !== 'stages') ? 'main' : 'stages'),
  )
  const setRole = (role: ProcessRole, pick: RolePick | null) =>
    setValue(
      role,
      pick
        ? { key: pick.key, label: pick.label, via: pick.via, touched: true }
        : { ...EMPTY_ROLE, touched: true },
      { shouldDirty: true },
    )

  const codeInput = (
    <Input
      label={L.map_code}
      maxLength={100}
      placeholder={!editing && next.isLoading ? 'Подбираем код…' : undefined}
      hint={hint}
      error={errors.map_code?.message}
      {...register('map_code')}
    />
  )
  const nameInput = (
    <Input label={L.name} maxLength={500} error={errors.name?.message} {...register('name')} />
  )

  return (
    <form
      id={formId}
      className={styles.editForm}
      aria-label={editing ? 'Правка процесса' : 'Новый процесс'}
      onSubmit={(event) => {
        sentFrom.current = document.activeElement as HTMLElement | null
        void submit(event)
      }}
      noValidate
    >
      {/* запрос в пути: набранное после нажатия «Сохранить» пропало бы */}
      <fieldset className={styles.formFields} disabled={pending}>
        <div className={styles.formSection} hidden={section !== 'main'}>
          {editing ? (
            // правка: номера и типа нет — код в строке названия
            <div className={styles.formGrid}>
              <div className={styles.formSpan2}>{nameInput}</div>
              {codeInput}
            </div>
          ) : (
            <>
              {nameInput}
              <div className={styles.formGrid}>
                <Input
                  label="Номер"
                  inputMode="decimal"
                  maxLength={50}
                  placeholder={next.isLoading ? 'Подбираем номер…' : undefined}
                  error={errors.number?.message}
                  {...register('number')}
                />
                {codeInput}
                {parent ? (
                  <p className={cx(styles.muted, styles.formNote)}>
                    Родитель — {parent.number} «{parent.name}»
                    {parent.kind ? `, тип — «${parent.kind}»` : ''}. Номер предложен свободный;
                    после создания он не меняется.
                  </p>
                ) : (
                  <Input
                    label="Тип бизнес-процесса"
                    maxLength={200}
                    placeholder="По умолчанию — название"
                    error={errors.kind?.message}
                    {...register('kind')}
                  />
                )}
              </div>
              {parent ? null : (
                <p className={styles.muted}>
                  Процесс верхнего уровня — новый тип процессов. Номер предложен свободный; после
                  создания он не меняется.
                </p>
              )}
            </>
          )}
          {editing && levelOf(editing) === 0 ? (
            <p className={styles.muted}>
              Переименование не меняет тип у процессов ветки; тип меняется через Excel
            </p>
          ) : null}
          <div className={styles.formGrid}>
            {units.length > 0 ? (
              <UnitPicker
                tree={units}
                businessUnit={businessUnit}
                responsibleUnit={responsibleUnit}
                labels={{ businessUnit: L.business_unit, responsibleUnit: L.responsible_unit }}
                errors={{
                  businessUnit: errors.business_unit?.message,
                  responsibleUnit: errors.responsible_unit?.message,
                }}
                onChange={(next) => {
                  for (const [field, value] of Object.entries(next))
                    setValue(field as 'business_unit' | 'responsible_unit', value, {
                      shouldDirty: true,
                    })
                }}
              />
            ) : (
              <>
                <Input
                  label={L.business_unit}
                  maxLength={200}
                  error={errors.business_unit?.message}
                  {...register('business_unit')}
                />
                <Input
                  label={L.responsible_unit}
                  error={errors.responsible_unit?.message}
                  {...register('responsible_unit')}
                />
              </>
            )}
            <Input
              label={L.direction}
              error={errors.direction?.message}
              {...register('direction')}
            />
          </div>
          <div className={styles.formGrid}>
            {ROLES.map((role) => (
              <RoleField
                key={role}
                label={L[role]}
                value={roles[role]}
                onChoose={() => setPicking(role)}
              />
            ))}
          </div>
          {picking ? (
            <PositionPickerModal
              role={L[picking]}
              currentKey={roles[picking].key}
              canClear={roles[picking].key !== null || roles[picking].label !== null}
              onPick={(pick) => setRole(picking, pick)}
              onClose={() => setPicking(null)}
            />
          ) : null}
          {/* уровень ИТ и срок — число и единица рядом */}
          <div className={styles.formGrid}>
            {/* текст из загруженного файла; оценка ИТ — вкладка «ИТ» (спринт 51) */}
            <Input
              label={`${L.it_level} (из файла)`}
              error={errors.it_level?.message}
              {...register('it_level')}
            />
            <Input
              label={L.duration}
              inputMode="decimal"
              placeholder="Например, 5 или 2,5"
              error={errors.duration_value?.message}
              {...register('duration_value')}
            />
            <Select
              label={L.duration_unit}
              options={DURATION_UNIT_OPTIONS}
              {...register('duration_unit')}
            />
          </div>
          {editing ? (
            <div className={styles.formGrid}>
              <Select
                label="Запуск процесса"
                options={triggerOptions}
                {...register('trigger_flow')}
              />
              <div className={styles.formSpan2}>
                <TextArea
                  label={triggerFlow === EVENT ? L.trigger : 'Уточнение триггера'}
                  rows={2}
                  hint={
                    triggerFlow === EVENT
                      ? 'Условие или событие, с которого начинается процесс'
                      : 'Процесс запускает выбранный вход; текст — уточнение'
                  }
                  error={errors.trigger?.message}
                  {...register('trigger')}
                />
              </div>
            </div>
          ) : (
            <TextArea
              label={L.trigger}
              rows={2}
              hint="Условие или событие, с которого начинается процесс"
              error={errors.trigger?.message}
              {...register('trigger')}
            />
          )}
          <TextArea label={L.note} rows={2} error={errors.note?.message} {...register('note')} />
        </div>
        {editing && levelOf(editing) > 0 ? (
          <div className={styles.formSection} hidden={section !== 'stages'}>
            <StagesField
              stages={stages}
              loading={model.isLoading}
              error={model.data ? null : model.error}
              rows={stageRows}
              complete={isSubmitted}
              onChange={(rows) =>
                setValue('stages', rows, { shouldDirty: true, shouldValidate: isSubmitted })
              }
            />
            <RolesField
              owner={
                roles.owner.touched ? (
                  roles.owner.label || <span className={styles.muted}>Не указан</span>
                ) : (
                  <ProcessRoleValue process={editing} role="owner" vacancyChipOnly />
                )
              }
              rows={roleRows}
              onChange={(rows) => setValue('roles', rows, { shouldDirty: true })}
            />
          </div>
        ) : null}
      </fieldset>
      <p className={styles.muted}>
        Изменения сохраняются версиями в истории процесса. Загрузка карты из Excel заменяет значения
        полей.
      </p>
      {errors.stages ? (
        <p role="alert" className={styles.error}>
          Не сохранено: проверьте этапы на вкладке «Этапы и роли».
        </p>
      ) : null}
      {noticeShown ? (
        <div ref={notice} role="alert" tabIndex={-1} className={styles.notice}>
          {stagesStale ? (
            <>
              <p>
                Пока карточка была открыта, этапы процесса изменил кто-то ещё. Ваши изменения не
                записаны. Обновите данные: введённое вами останется в полях.
              </p>
              <Button
                variant="secondary"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                {refresh.isPending ? 'Обновляем…' : 'Обновить данные'}
              </Button>
              {refresh.error ? <p>{errorText(refresh.error)}</p> : null}
            </>
          ) : stagesTaken ? (
            <p>В полях — этапы с сервера. Роли и остальные поля не изменились.</p>
          ) : (
            <>
              <p>
                Данные обновлены. Сейчас этапы процесса:{' '}
                {serverSpans.map((s) => `${spanText(s)} (${spanNote(s)})`).join('; ') ||
                  'не указаны'}
                . «Сохранить» запишет этапы из полей. Чтобы оставить этапы с сервера, возьмите их:
                роли и остальные поля не изменятся.
              </p>
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => {
                  setValue('stages', intervalRows(serverStages ?? undefined), {
                    shouldDirty: true,
                    shouldValidate: isSubmitted,
                  })
                  // кнопка исчезает — фокус остаётся на сообщении
                  notice.current?.focus()
                }}
              >
                Взять этапы с сервера
              </Button>
            </>
          )}
        </div>
      ) : null}
      {save.error && !isCodeConflict(save.error) ? (
        <p ref={failure} role="alert" tabIndex={-1} className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      {hideActions ? null : (
        <div className={styles.editActions}>
          <Button variant="text" onClick={onCancel}>
            Отмена
          </Button>
          <Button type="submit" disabled={(editing !== null && !dirty) || save.isPending}>
            {save.isPending
              ? editing
                ? 'Сохраняем…'
                : 'Создаём…'
              : editing
                ? 'Сохранить'
                : 'Создать процесс'}
          </Button>
        </div>
      )}
    </form>
  )
}

/** Подтверждение закрытия окна (или выхода из правки) с несохранёнными изменениями. */
export function ConfirmDiscard({
  open,
  onStay,
  onDiscard,
  title = 'Закрыть без сохранения?',
  discardLabel = 'Закрыть без сохранения',
  text = 'Изменения процесса не сохранены и будут потеряны.',
}: {
  open: boolean
  onStay: () => void
  onDiscard: () => void
  /** заголовок: «Готово» карточки — «Выйти из правки без сохранения?» (окно остаётся) */
  title?: string
  /** кнопка отказа от изменений: «Готово» карточки — «Выйти без сохранения» (окно остаётся) */
  discardLabel?: string
  text?: string
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onStay}
      actions={
        <>
          <Button variant="secondary" onClick={onStay}>
            Продолжить правку
          </Button>
          <Button onClick={onDiscard}>{discardLabel}</Button>
        </>
      }
    >
      <p className={styles.muted}>{text}</p>
    </Modal>
  )
}

const TOP = ''

/** Заголовок окна нового процесса: новый тип, процесс в типе (новая колонка карты), подпроцесс. */
const createTitle = (parent: Process | null) =>
  !parent
    ? 'Новый тип'
    : levelOf(parent) === 0
      ? `Новый процесс в типе «${parent.name}»`
      : `Новый подпроцесс · ${parent.number}`

/**
 * Новый процесс: сначала выбор родителя (процесс дерева или «Новый тип (полоса карты)»),
 * затем форма. Из карточки процесса («Добавить подпроцесс») и с «+» на карте и в перечне
 * родитель уже задан — сразу форма.
 */
export function CreateProcessModal({
  tree,
  parent: preset,
  onCreated,
  onClose,
}: {
  tree: readonly ProcessNode[]
  /** undefined — родителя выбирают в окне; null — верхний уровень */
  parent?: Process | null
  onCreated: (number: string) => void
  onClose: () => void
}) {
  const [parent, setParent] = useState<Process | null | undefined>(preset)
  const [choice, setChoice] = useState(TOP)
  const [dirty, setDirty] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const all = flatten(tree)
  const requestClose = () => (parent !== undefined && dirty ? setConfirming(true) : onClose())

  if (parent === undefined)
    return (
      <Modal
        open
        title="Новый процесс"
        onClose={onClose}
        actions={
          <>
            <Button variant="text" onClick={onClose}>
              Отмена
            </Button>
            <Button onClick={() => setParent(all.find((p) => p.number === choice) ?? null)}>
              Далее
            </Button>
          </>
        }
      >
        <Select
          label="Где создать"
          value={choice}
          options={[{ value: TOP, label: 'Новый тип (полоса карты)' }, ...all.map(processOption)]}
          onChange={(event) => setChoice(event.target.value)}
        />
        <p className={styles.muted}>
          Подпроцесс берёт тип родителя, его подразделения, направление и уровень ИТ можно изменить
          в форме.
        </p>
      </Modal>
    )

  return (
    <>
      <Modal open wide title={createTitle(parent)} onClose={requestClose}>
        <ProcessForm
          mode="create"
          parent={parent}
          onDone={(saved) => onCreated(saved.number)}
          onCancel={requestClose}
          onDirty={setDirty}
        />
      </Modal>
      <ConfirmDiscard open={confirming} onStay={() => setConfirming(false)} onDiscard={onClose} />
    </>
  )
}
