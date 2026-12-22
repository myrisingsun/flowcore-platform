import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  useFieldArray,
  useForm,
  useWatch,
  type FieldErrors,
  type FieldPath,
  type Resolver,
} from 'react-hook-form'
import { useNavigate, useParams } from 'react-router-dom'
import {
  calculateRequest,
  createRequest,
  fetchParamsSchema,
  fetchRequest,
  requestErrorText,
  RQK,
  updateRequest,
  type ParamsSchema,
  type RequestDraft,
  type RequestOut,
} from '../../api/requests'
import { Button, Card, Input, Select, useToast } from '../../components'
import { cx } from '../../components/cx'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { atLeast } from '../../styles/breakpoints'
import {
  buildFormSchema,
  draftHighlights,
  emptyValues,
  evaluateWarnings,
  fieldKind,
  fromDraft,
  fromRequest,
  groupParams,
  hasUserInput,
  K_FIELD,
  toBody,
  type FormValues,
} from './paramsForm'
import { useContour } from '../contour/useContour'
import { TemplateButtons } from '../imports/TemplateButtons'
import { RequestImport } from './RequestImport'
import { useCanWrite } from './useCanWrite'
import styles from './Requests.module.css'

type SectionId =
  'sec-requisites' | 'sec-object' | 'sec-params' | 'sec-phases' | 'sec-milestones' | 'sec-special'

/** Разделы формы; `fields` — что проверяется кнопкой «Далее» в пошаговом режиме (< 768). */
const SECTIONS: Array<{ id: SectionId; title: string; fields: Array<FieldPath<FormValues>> }> = [
  {
    id: 'sec-requisites',
    title: 'Реквизиты и основание',
    fields: ['request_date', 'initiator', 'basis'],
  },
  { id: 'sec-object', title: 'Сведения об объекте', fields: ['object_name', 'object_type'] },
  { id: 'sec-params', title: 'Базовые параметры P01–P26', fields: ['params'] },
  { id: 'sec-phases', title: 'Фазы и коэффициент одновременности', fields: ['phases', 'k'] },
  { id: 'sec-milestones', title: 'Вехи КСГ', fields: ['milestones'] },
  { id: 'sec-special', title: 'Особые условия', fields: ['special_conditions'] },
]

const STEPS_ID = 'request-steps'

/** Путь первого поля с ошибкой внутри ветки ошибок RHF (`params.P03`, `milestones.0.name`). */
function errorPath(error: unknown, path: string): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  if ('type' in error && 'message' in error) return path
  for (const [key, child] of Object.entries(error)) {
    if (key === 'ref' || key === 'root') continue
    const found = errorPath(child, `${path}.${key}`)
    if (found) return found
  }
  return undefined
}

/** Первый раздел, в котором есть ошибка проверки (порядок — как в форме). */
function firstInvalidSection(errors: FieldErrors<FormValues>): SectionId | undefined {
  const keys = Object.keys(errors)
  return SECTIONS.find((section) =>
    section.fields.some((field) => keys.includes(field.split('.')[0])),
  )?.id
}

const ATTENTION_TITLE = 'Не распознано в загруженном файле — проверьте значение'

export function RequestFormPage() {
  const params = useParams()
  const id = params.id ? Number(params.id) : null
  const schemaQuery = useQuery({
    queryKey: RQK.schema,
    queryFn: fetchParamsSchema,
    staleTime: Infinity,
  })
  const requestQuery = useQuery({
    queryKey: RQK.one(id ?? 0),
    queryFn: () => fetchRequest(id as number),
    enabled: id !== null,
  })

  const failure = schemaQuery.error ?? requestQuery.error
  if (failure)
    return (
      <p role="alert" className={styles.error}>
        {requestErrorText(failure)}
      </p>
    )
  if (!schemaQuery.data || (id !== null && !requestQuery.data))
    return <p className={styles.muted}>Загружаем форму…</p>
  return (
    <RequestForm
      key={requestQuery.data?.id ?? 'new'}
      schema={schemaQuery.data}
      request={requestQuery.data ?? null}
    />
  )
}

function RequestForm({ schema, request }: { schema: ParamsSchema; request: RequestOut | null }) {
  const canWrite = useCanWrite()
  const { path, calcEnabled } = useContour()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [current, setCurrent] = useState<SectionId>(SECTIONS[0].id)
  // Телефон (< 768): пошаговая форма — один раздел на экран, «Назад / Далее» внизу.
  const stepped = !atLeast(useBreakpoint(), 'md')
  const stepIndex = SECTIONS.findIndex((section) => section.id === current)
  const lastStep = stepIndex === SECTIONS.length - 1
  const stepList = useRef<HTMLDivElement>(null)

  const formSchema = useMemo(() => buildFormSchema(schema), [schema])
  const groups = useMemo(() => groupParams(schema), [schema])
  const {
    register,
    handleSubmit,
    control,
    reset,
    getValues,
    subscribe,
    trigger,
    setFocus,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema) as unknown as Resolver<FormValues>,
    defaultValues: request ? fromRequest(request, schema) : emptyValues(schema),
  })
  const { fields, append, remove } = useFieldArray({ control, name: 'milestones' })
  const watchedParams = useWatch({ control, name: 'params' })
  const watchedPhases = useWatch({ control, name: 'phases' })

  // Подсветка полей, не распознанных в загруженном файле; снимается при первом редактировании.
  const [highlighted, setHighlighted] = useState<ReadonlySet<string>>(new Set())
  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: ({ name, type }) => {
          if (type !== 'change' || !name) return
          setHighlighted((prev) => {
            if (!prev.has(name)) return prev
            const next = new Set(prev)
            next.delete(name)
            return next
          })
        },
      }),
    [subscribe],
  )
  const attention = (path: string, className?: string) =>
    highlighted.has(path)
      ? { className: cx(className, styles.attention), title: ATTENTION_TITLE }
      : { className }
  const hasInput = useCallback(() => hasUserInput(getValues()), [getValues])
  const applyDraft = (draft: RequestDraft) => {
    reset(fromDraft(draft, schema))
    setHighlighted(draftHighlights(draft, schema))
  }

  const warnings = useMemo(() => evaluateWarnings(watchedParams, schema), [watchedParams, schema])
  const filled = schema.object_params.filter((p) => (watchedParams[p.code] ?? '').trim() !== '')
  const blocked = warnings.length > 0

  const save = useMutation({
    mutationFn: (values: FormValues) => {
      const body = toBody(values, schema)
      return request ? updateRequest(request.id, body) : createRequest(body)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RQK.all }),
  })
  const calc = useMutation({
    mutationFn: calculateRequest,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RQK.all }),
  })
  const pending = save.isPending || calc.isPending
  const errorMessage = save.error ?? calc.error

  // Шаг сменился — текущий пункт степпера прокручивается в видимую часть полосы.
  useEffect(() => {
    const list = stepList.current
    const button = list?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!list || !button || list.scrollWidth <= list.clientWidth) return
    list.scrollTo?.({ left: button.offsetLeft - (list.clientWidth - button.offsetWidth) / 2 })
  }, [current])

  const goTo = (sectionId: SectionId) => {
    setCurrent(sectionId)
    // Телефон: новый шаг начинается со степпера (он прокручивается под шапку).
    if (stepped) document.getElementById(STEPS_ID)?.scrollIntoView?.({ block: 'start' })
    else
      document.getElementById(sectionId)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  // Ошибка в другом разделе: в пошаговом режиме открываем этот шаг.
  // Поле с ошибкой в другом шаге: фокус — после того, как шаг смонтирован (иначе у RHF нет ref).
  // Новый объект на каждую ошибку — эффект срабатывает один раз на запрос фокуса.
  const [focusRequest, setFocusRequest] = useState<{ field: FieldPath<FormValues> } | null>(null)
  useEffect(() => {
    if (focusRequest) setFocus(focusRequest.field)
  }, [focusRequest, setFocus])

  const onInvalid = (invalid: FieldErrors<FormValues>) => {
    const target = firstInvalidSection(invalid)
    if (!stepped || !target || target === current) return // фокус ставит сам RHF
    const section = SECTIONS.find((item) => item.id === target)
    const field = section?.fields
      .map((name) => errorPath(invalid[name as keyof FormValues], name))
      .find(Boolean)
    goTo(target)
    if (field) setFocusRequest({ field: field as FieldPath<FormValues> })
  }

  const onSave = handleSubmit(async (values) => {
    calc.reset()
    try {
      const saved = await save.mutateAsync(values)
      toast.show(`Запрос ${saved.number} сохранён`)
      if (!request) navigate(path(`/requests/${saved.id}/edit`), { replace: true })
    } catch {
      /* текст ошибки показывает save.error */
    }
  }, onInvalid)

  const onCalculate = handleSubmit(async (values) => {
    try {
      const saved = await save.mutateAsync(values)
      await calc.mutateAsync(saved.id)
      navigate(path(`/requests/${saved.id}/result`))
    } catch {
      /* текст ошибки показывает save.error / calc.error */
    }
  }, onInvalid)

  const next = async () => {
    // Просмотр (viewer): поля не редактируются — проверка шага не нужна.
    if (!canWrite || (await trigger(SECTIONS[stepIndex].fields))) goTo(SECTIONS[stepIndex + 1].id)
  }

  const sectionCards: Record<SectionId, ReactNode> = {
    'sec-requisites': (
      <Card id="sec-requisites" className={styles.section}>
        <SectionHead no="01" title="Реквизиты и основание" />
        <div className={styles.grid3}>
          <Input
            label="Номер запроса"
            value={request?.number ?? 'Присваивается при сохранении'}
            readOnly
            disabled
          />
          <Input
            label="Дата"
            type="date"
            error={errors.request_date?.message}
            {...attention('request_date')}
            {...register('request_date')}
          />
          <Input label="Инициатор" {...attention('initiator')} {...register('initiator')} />
          <Input label="Основание" {...attention('basis', styles.span2)} {...register('basis')} />
        </div>
      </Card>
    ),
    'sec-object': (
      <Card id="sec-object" className={styles.section}>
        <SectionHead no="02" title="Сведения об объекте" />
        <div className={styles.grid3}>
          <Input
            label="Наименование объекта"
            error={errors.object_name?.message}
            {...attention('object_name', styles.span2)}
            {...register('object_name')}
          />
          <Input label="Тип объекта" {...attention('object_type')} {...register('object_type')} />
        </div>
      </Card>
    ),
    'sec-params': (
      <Card id="sec-params" className={styles.section}>
        <SectionHead no="03" title="Базовые параметры P01–P26" />
        {groups.map((group) => (
          <div key={group.title} className={styles.group}>
            <span className="label">{group.title}</span>
            <div className={styles.groupGrid}>
              {group.params.map((param) => {
                const kind = fieldKind(param, schema)
                const message = errors.params?.[param.code]?.message
                const label = `${param.code} · ${param.name}`
                if (kind === 'enum')
                  return (
                    <Select
                      key={param.code}
                      label={label}
                      error={message}
                      options={[
                        { value: '', label: '— не выбрано —' },
                        ...schema.enums[param.code].map((v) => ({ value: v, label: v })),
                      ]}
                      {...attention(`params.${param.code}`)}
                      {...register(`params.${param.code}`)}
                    />
                  )
                return (
                  <Input
                    key={param.code}
                    label={label}
                    unit={param.unit}
                    type={kind === 'date' ? 'date' : 'text'}
                    inputMode={kind === 'number' ? 'decimal' : undefined}
                    error={message}
                    {...attention(`params.${param.code}`)}
                    {...register(`params.${param.code}`)}
                  />
                )
              })}
            </div>
            {warnings
              .filter((w) => group.params.some((p) => p.code === w.fields[0]))
              .map((w) => (
                <div key={w.key} className={styles.note} role="alert">
                  <span className={styles.noteDot} />
                  {w.message}
                </div>
              ))}
          </div>
        ))}
      </Card>
    ),
    'sec-phases': (
      <Card id="sec-phases" className={styles.section}>
        <SectionHead no="04" title="Фазы объекта" />
        <div className={styles.phases}>
          {schema.phases.map((phase) => (
            <label
              key={phase.code}
              {...attention(
                `phases.${phase.code}`,
                cx(styles.phase, watchedPhases[phase.code] && styles.phaseOn),
              )}
            >
              <span className={styles.phaseTop}>
                {phase.code}
                <input type="checkbox" {...register(`phases.${phase.code}`)} />
              </span>
              <span className={styles.phaseName}>{phase.name}</span>
            </label>
          ))}
        </div>
        <div className={styles.kRow}>
          <Input
            label={`${K_FIELD.code} · ${K_FIELD.name}`}
            unit={K_FIELD.unit}
            inputMode="decimal"
            placeholder="1"
            error={errors.k?.message}
            {...attention('k')}
            {...register('k')}
          />
        </div>
        <p className={styles.muted}>Если коэффициент не указан, он принимается равным 1.</p>
      </Card>
    ),
    'sec-milestones': (
      <Card id="sec-milestones" className={styles.section}>
        <div className={styles.msTop}>
          <SectionHead no="05" title="Вехи КСГ" />
          <Button
            variant="text"
            onClick={() => append({ name: '', start: '', end: '', phase: '' })}
          >
            + Добавить веху
          </Button>
        </div>
        {fields.length === 0 ? (
          <p className={styles.muted}>Вехи не добавлены.</p>
        ) : (
          // Узкая карточка (< 720 px, контейнерный запрос) — каждая веха карточкой, поля в колонку
          <div className={styles.msList}>
            <div className={styles.msHead} aria-hidden="true">
              <span>№</span>
              <span>Веха</span>
              <span>Начало</span>
              <span>Окончание</span>
              <span>Фаза</span>
              <span />
            </div>
            {fields.map((field, index) => (
              <div key={field.id} className={styles.msRow}>
                <span className={styles.msNo}>
                  <span className={styles.msLabel}>Веха </span>
                  {index + 1}
                </span>
                <label className={styles.msName}>
                  <span className={styles.msLabel}>Название</span>
                  <input
                    className={styles.plain}
                    aria-label={`Название вехи ${index + 1}`}
                    {...register(`milestones.${index}.name`)}
                  />
                  {errors.milestones?.[index]?.name ? (
                    <span role="alert" className={styles.error}>
                      {errors.milestones[index]?.name?.message}
                    </span>
                  ) : null}
                </label>
                <label className={styles.msField}>
                  <span className={styles.msLabel}>Начало</span>
                  <input
                    type="date"
                    className={styles.plain}
                    aria-label={`Начало вехи ${index + 1}`}
                    {...register(`milestones.${index}.start`)}
                  />
                </label>
                <label className={styles.msField}>
                  <span className={styles.msLabel}>Окончание</span>
                  <input
                    type="date"
                    className={styles.plain}
                    aria-label={`Окончание вехи ${index + 1}`}
                    {...register(`milestones.${index}.end`)}
                  />
                </label>
                <label className={styles.msField}>
                  <span className={styles.msLabel}>Фаза</span>
                  <select
                    className={styles.plain}
                    aria-label={`Фаза вехи ${index + 1}`}
                    {...register(`milestones.${index}.phase`)}
                  >
                    <option value="">—</option>
                    {schema.phases.map((phase) => (
                      <option key={phase.code} value={phase.code}>
                        {phase.code} · {phase.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  variant="text"
                  className={styles.msRemove}
                  aria-label={`Удалить веху ${index + 1}`}
                  onClick={() => remove(index)}
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    ),
    'sec-special': (
      <Card id="sec-special" className={styles.section}>
        <SectionHead no="06" title="Особые условия" />
        <textarea
          aria-label="Особые условия"
          {...attention('special_conditions', styles.textarea)}
          {...register('special_conditions')}
        />
      </Card>
    ),
  }

  const statusText = errorMessage
    ? requestErrorText(errorMessage)
    : blocked
      ? `Расчёт недоступен: ${warnings.length === 1 ? 'есть несогласованность' : 'есть несогласованности'} в разделе 03. Запрос можно сохранить и вернуться к нему позже.`
      : 'Проверки согласованности пройдены.'

  const calcButton = calcEnabled ? (
    <Button
      variant="accent"
      disabled={pending || blocked}
      title={blocked ? 'Устраните предупреждения в разделе 03' : undefined}
      onClick={onCalculate}
    >
      {calc.isPending ? 'Считаем…' : 'Рассчитать'}
    </Button>
  ) : null
  const saveButton = (
    <Button variant="secondary" type="submit" disabled={pending}>
      {save.isPending && !calc.isPending ? 'Сохраняем…' : 'Сохранить'}
    </Button>
  )

  return (
    <form
      className={styles.formRoot}
      onSubmit={onSave}
      noValidate
      aria-label="Запрос на расчёт численности"
    >
      <div className={styles.headText}>
        <span className="label">
          {request ? `Запрос ${request.number}` : 'Новый запрос · черновик'}
        </span>
        <h2 className={styles.title}>{request?.object_name || 'Новый запрос'}</h2>
      </div>
      {!canWrite ? (
        <p className={styles.sub} role="status">
          Режим просмотра: изменять запросы могут администратор и пользователь.
        </p>
      ) : null}
      {request ? null : canWrite ? (
        <RequestImport
          schema={schema}
          hasInput={hasInput}
          onApply={applyDraft}
          hasPhases={Object.values(watchedPhases).some(Boolean)}
          onGoToPhases={() => goTo('sec-phases')}
        />
      ) : (
        <TemplateButtons template="request" example="request" />
      )}

      <div className={styles.formLayout}>
        <Card id={STEPS_ID} className={styles.steps} aria-label="Разделы запроса">
          <span className="label">
            {stepped ? `Шаг ${stepIndex + 1} из ${SECTIONS.length}` : 'Разделы'}
          </span>
          <div className={styles.stepList} ref={stepList}>
            {SECTIONS.map((section, index) => (
              <button
                key={section.id}
                type="button"
                className={`${styles.step} ${current === section.id ? styles.stepCurrent : ''}`}
                aria-current={current === section.id ? 'step' : undefined}
                onClick={() => goTo(section.id)}
              >
                <span className={styles.stepMark}>{index + 1}</span>
                <span className={styles.stepTitle}>{section.title}</span>
              </button>
            ))}
          </div>
          <div className={styles.progress}>
            Заполнено {filled.length} из {schema.object_params.length} параметров. Пустые числовые
            значения считаются нулём.
          </div>
        </Card>

        <fieldset className={styles.fieldset} disabled={!canWrite || pending}>
          <div className={styles.sections}>
            {stepped ? (
              // ключ — шаг: поля нового шага монтируются заново, а не переиспользуют элементы
              // прежнего («Номер запроса» с value стал бы неуправляемым полем следующего шага)
              <Fragment key={current}>{sectionCards[current]}</Fragment>
            ) : (
              SECTIONS.map((section) => (
                <Fragment key={section.id}>{sectionCards[section.id]}</Fragment>
              ))
            )}
          </div>
        </fieldset>
      </div>

      {stepped ? (
        <div className={cx(styles.bar, styles.stepBar)} aria-label="Переход по шагам">
          {canWrite ? (
            <span
              className={`${styles.barText} ${blocked || errorMessage ? styles.barBlocked : ''}`}
              role="status"
            >
              {statusText}
            </span>
          ) : null}
          <Button
            variant="secondary"
            disabled={stepIndex === 0}
            onClick={() => goTo(SECTIONS[stepIndex - 1].id)}
          >
            Назад
          </Button>
          {canWrite ? saveButton : null}
          {!lastStep ? (
            <Button onClick={() => void next()}>Далее</Button>
          ) : canWrite ? (
            calcButton
          ) : null}
        </div>
      ) : canWrite ? (
        <div className={styles.bar}>
          <span
            className={`${styles.barText} ${blocked || errorMessage ? styles.barBlocked : ''}`}
            role="status"
          >
            {statusText}
          </span>
          {saveButton}
          {calcButton}
        </div>
      ) : null}
    </form>
  )
}

function SectionHead({ no, title }: { no: string; title: string }) {
  return (
    <div className={styles.sectionHead}>
      <span className={styles.sectionNo}>{no}</span>
      <h3 className={styles.sectionTitle}>{title}</h3>
    </div>
  )
}
