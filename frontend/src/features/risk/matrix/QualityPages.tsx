import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router-dom'
import { z } from 'zod'
import {
  fetchFlags,
  fetchQuestions,
  patchQuestion,
  RMK,
  type RiskFlag,
  type RiskFlagKind,
  type RiskQuestion,
  type RiskQuestionStatus,
} from '../../../api/riskMatrix'
import {
  Button,
  Card,
  Chip,
  ControlPanel,
  Input,
  Modal,
  Select,
  TextArea,
  useToast,
} from '../../../components'
import { useContourPath } from '../../contour/useContour'
import {
  dash,
  dateRu,
  ENTITY_LABELS,
  fieldLabel,
  FLAG_KINDS,
  FLAG_LABELS,
  flagLabel,
  orNull,
  parseRiskCodes,
  QUESTION_STATUS_LABELS,
  QUESTION_STATUS_TONES,
  QUESTION_STATUSES,
  ROLE_HINT,
} from './model'
import { ErrorLine, Loading, PageHead, RiskGate } from './shared'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import styles from './Risk.module.css'
import { useCanEdit } from '../../useCanEdit'

// ---------- флаги качества ----------

/** «Риски → Флаги качества» (FR-R-07): открытые пометки по всем объектам контура. */
export function FlagsPage() {
  return (
    <RiskGate title="Флаги качества">
      <Flags />
    </RiskGate>
  )
}

function Flags() {
  const path = useContourPath()
  const [params, setParams] = useSearchParams()
  const kind = (FLAG_KINDS as string[]).includes(params.get('kind') ?? '')
    ? (params.get('kind') as RiskFlagKind)
    : ''
  const flags = useQuery({ queryKey: RMK.flags(kind), queryFn: () => fetchFlags(kind) })
  return (
    <div className={styles.page}>
      <PageHead title="Флаги качества" />
      <Card>
        <section className={styles.section} aria-label="Открытые флаги">
          <ControlPanel active={Number(kind !== '')}>
            <div className={styles.grid}>
              <Select
                label="Тип пометки"
                options={[
                  { value: '', label: 'Все' },
                  ...FLAG_KINDS.map((k) => ({ value: k, label: FLAG_LABELS[k] })),
                ]}
                value={kind}
                onChange={(event) =>
                  setParams(event.target.value ? { kind: event.target.value } : {}, {
                    replace: true,
                  })
                }
              />
            </div>
          </ControlPanel>
          <p className={styles.hint}>
            Пометки [уточнить …], [разрыв …], [расхождение …] распознаются в текстовых полях; флаг
            снимается правкой текста.
          </p>
          {flags.data ? (
            <p className={styles.counters}>Открытых флагов: {flags.data.length}</p>
          ) : null}
          <ErrorLine error={flags.error} />
          {flags.isLoading ? <Loading /> : null}
          {flags.data ? (
            <ResponsiveTable<RiskFlag>
              id="risk.flags"
              label="Открытые флаги"
              card={{ title: ['risk', 'object'], summary: ['kind', 'field', 'text'] }}
              rows={flags.data}
              rowKey={(row) => String(row.id)}
              emptyText="Открытых флагов нет"
              columns={[
                {
                  key: 'object',
                  header: 'Объект',
                  required: true,
                  render: (row) => `${ENTITY_LABELS[row.entity] ?? row.entity} ${row.entity_key}`,
                },
                {
                  key: 'risk',
                  header: 'Риск',
                  required: true,
                  render: (row) =>
                    row.risk_code ? (
                      <Link to={path(`/risks/${row.risk_code}?tab=flags`)}>{row.risk_code}</Link>
                    ) : (
                      '—'
                    ),
                },
                { key: 'field', header: 'Поле', render: (row) => fieldLabel(row.field) },
                {
                  key: 'kind',
                  header: 'Тип',
                  render: (row) => <Chip tone="undefined">{flagLabel(row.kind)}</Chip>,
                },
                {
                  key: 'text',
                  header: 'Пометка',
                  render: (row) => <span className={styles.clamp}>{dash(row.text)}</span>,
                },
                {
                  key: 'origin',
                  header: 'Источник',
                  render: (row) => (row.from_import ? 'Книга v3' : 'Правка'),
                },
                { key: 'date', header: 'Найден', render: (row) => dateRu(row.created_at) },
              ]}
            />
          ) : null}
        </section>
      </Card>
    </div>
  )
}

// ---------- вопросы калибровки ----------

/** «Риски → Вопросы калибровки» (FR-R-08): статус, адресат, ответ; переход к переоценке риска. */
export function QuestionsPage() {
  return (
    <RiskGate title="Вопросы калибровки">
      <Questions />
    </RiskGate>
  )
}

function Questions() {
  const canEdit = useCanEdit()
  const path = useContourPath()
  const [params, setParams] = useSearchParams()
  const status = (QUESTION_STATUSES as string[]).includes(params.get('status') ?? '')
    ? (params.get('status') as RiskQuestionStatus)
    : ''
  const [editing, setEditing] = useState<RiskQuestion | null>(null)
  const questions = useQuery({
    queryKey: RMK.questions(status),
    queryFn: () => fetchQuestions(status),
  })
  return (
    <div className={styles.page}>
      <PageHead title="Вопросы калибровки" />
      <Card>
        <section className={styles.section} aria-label="Вопросы">
          <ControlPanel active={Number(status !== '')}>
            <div className={styles.grid}>
              <Select
                label="Статус"
                options={[
                  { value: '', label: 'Все' },
                  ...QUESTION_STATUSES.map((s) => ({ value: s, label: QUESTION_STATUS_LABELS[s] })),
                ]}
                value={status}
                onChange={(event) =>
                  setParams(event.target.value ? { status: event.target.value } : {}, {
                    replace: true,
                  })
                }
              />
            </div>
          </ControlPanel>
          <ErrorLine error={questions.error} />
          {questions.isLoading ? <Loading /> : null}
          {questions.data ? (
            <ResponsiveTable<RiskQuestion>
              id="risk.questions"
              label="Вопросы"
              card={{ title: ['number', 'question'], summary: ['status', 'addressee', 'risks'] }}
              rows={questions.data}
              rowKey={(row) => String(row.id)}
              emptyText="Вопросов нет"
              columns={[
                {
                  key: 'number',
                  header: '№',
                  required: true,
                  numeric: true,
                  render: (row) => row.number,
                },
                {
                  key: 'question',
                  header: 'Вопрос',
                  required: true,
                  render: (row) => <span className={styles.clamp}>{row.question}</span>,
                },
                { key: 'addressee', header: 'Адресат', render: (row) => dash(row.addressee) },
                {
                  key: 'status',
                  header: 'Статус',
                  render: (row) => (
                    <Chip tone={QUESTION_STATUS_TONES[row.status]}>
                      {QUESTION_STATUS_LABELS[row.status]}
                    </Chip>
                  ),
                },
                {
                  key: 'answer',
                  header: 'Ответ',
                  render: (row) => <span className={styles.clamp}>{dash(row.answer)}</span>,
                },
                { key: 'date', header: 'Дата ответа', render: (row) => dateRu(row.answered_on) },
                {
                  key: 'risks',
                  header: 'Риски — переоценка',
                  render: (row) =>
                    row.risk_codes.length === 0 ? (
                      '—'
                    ) : (
                      <span className={styles.links}>
                        {row.risk_codes.map((code) => (
                          <Link
                            key={code}
                            to={path(`/risks/${code}?tab=assessment&reassess=1`)}
                            aria-label={`Переоценить ${code}`}
                          >
                            {code}
                          </Link>
                        ))}
                      </span>
                    ),
                },
                ...(canEdit
                  ? [
                      {
                        key: 'edit',
                        header: '',
                        render: (row: RiskQuestion) => (
                          <Button variant="text" onClick={() => setEditing(row)}>
                            Изменить
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          ) : null}
        </section>
      </Card>
      {editing ? <QuestionModal question={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  )
}

const questionSchema = z.object({
  status: z.enum(['open', 'answered', 'closed']),
  addressee: z.string().max(2000, 'Не длиннее 2 000 символов'),
  answer: z.string().max(5000, 'Не длиннее 5 000 символов'),
  answered_on: z
    .string()
    .refine((raw) => raw === '' || /^\d{4}-\d{2}-\d{2}$/.test(raw), 'Дата — ДД.ММ.ГГГГ'),
  risk_codes: z.string().superRefine((raw, ctx) => {
    const { invalid } = parseRiskCodes(raw)
    if (invalid.length > 0)
      ctx.addIssue({
        code: 'custom',
        message: `Неверные коды: ${invalid.join(', ')}. Формат — R-01`,
      })
  }),
})
type QuestionValues = z.infer<typeof questionSchema>

function QuestionModal({ question, onClose }: { question: RiskQuestion; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<QuestionValues>({
    resolver: zodResolver(questionSchema),
    defaultValues: {
      status: question.status,
      addressee: question.addressee ?? '',
      answer: question.answer ?? '',
      answered_on: question.answered_on ?? '',
      risk_codes: question.risk_codes.join(', '),
    },
  })
  const save = useMutation({
    mutationFn: (values: QuestionValues) =>
      patchQuestion(question.number, {
        status: values.status,
        addressee: orNull(values.addressee),
        answer: orNull(values.answer),
        answered_on: values.answered_on || null,
        risk_codes: parseRiskCodes(values.risk_codes).codes,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Вопрос ${question.number} сохранён`)
      onClose()
    },
  })
  return (
    <Modal
      open
      wide
      title={`Вопрос ${question.number}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-question-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-question-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <p className={styles.text}>{question.question}</p>
        {question.purpose ? <p className={styles.meta}>Цель: {question.purpose}</p> : null}
        <div className={styles.grid}>
          <Select
            label="Статус"
            options={QUESTION_STATUSES.map((s) => ({ value: s, label: QUESTION_STATUS_LABELS[s] }))}
            {...register('status')}
          />
          <Input
            label="Дата ответа"
            type="date"
            error={errors.answered_on?.message}
            {...register('answered_on')}
          />
        </div>
        <Input
          label="Адресат"
          placeholder={ROLE_HINT}
          error={errors.addressee?.message}
          {...register('addressee')}
        />
        <TextArea label="Ответ" error={errors.answer?.message} {...register('answer')} />
        <Input
          label="Связанные риски"
          placeholder="R-01, R-02"
          error={errors.risk_codes?.message}
          {...register('risk_codes')}
        />
        <p className={styles.hint}>
          Ответ меняет оценку? Откройте связанный риск по ссылке в таблице — сразу откроется
          переоценка.
        </p>
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}
