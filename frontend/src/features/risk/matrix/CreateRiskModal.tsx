import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import { createRisk, RMK } from '../../../api/riskMatrix'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { useContourPath } from '../../contour/useContour'
import { AssessmentFields } from './AssessmentFields'
import { assessmentShape, EMPTY_ASSESSMENT, toAssessmentIn, type AssessmentValues } from './forms'
import { orNull, ROLE_HINT } from './model'
import { ErrorLine } from './shared'
import { useDictionary } from './hooks'
import styles from './Risk.module.css'

const createSchema = z.object({
  source_id: z.string().min(1, 'Выберите источник'),
  category_id: z.string().min(1, 'Выберите категорию'),
  name: z.string().trim().min(1, 'Укажите название риска').max(2000, 'Не длиннее 2 000 символов'),
  owner_text: z
    .string()
    .trim()
    .min(1, 'Укажите владельца — должность или орган')
    .max(2000, 'Не длиннее 2 000 символов'),
  scenario: z.string().max(5000, 'Не длиннее 5 000 символов'),
  ...assessmentShape,
})

type CreateValues = z.infer<typeof createSchema>

/** Новый риск (FR-R-03): код R-NN выдаёт сервер; обязательны источник, категория, название, владелец, первая оценка. */
export function CreateRiskModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const sources = useDictionary('sources')
  const categories = useDictionary('categories')
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      source_id: '',
      category_id: '',
      name: '',
      owner_text: '',
      scenario: '',
      ...EMPTY_ASSESSMENT,
    },
  })
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = form
  const create = useMutation({
    mutationFn: (values: CreateValues) =>
      createRisk({
        source_id: Number(values.source_id),
        category_id: Number(values.category_id),
        name: values.name.trim(),
        owner_text: values.owner_text.trim(),
        scenario: orNull(values.scenario),
        assessment: toAssessmentIn(values),
      }),
    onSuccess: async (risk) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Риск ${risk.code} создан`)
      navigate(path(`/risks/${risk.code}`))
    },
  })
  const placeholder = { value: '', label: 'Не выбрано' }

  return (
    <Modal
      open
      wide
      title="Новый риск"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-create-form" disabled={create.isPending}>
            {create.isPending ? 'Создаём…' : 'Создать риск'}
          </Button>
        </>
      }
    >
      <form
        id="risk-create-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => create.mutate(values))}
        noValidate
      >
        <p className={styles.hint}>Код R-NN выдаётся автоматически, статус — «Открыт».</p>
        <div className={styles.grid}>
          <Select
            label="Источник"
            options={[placeholder, ...sources.options]}
            error={errors.source_id?.message}
            {...register('source_id')}
          />
          <Select
            label="Категория"
            options={[placeholder, ...categories.options]}
            error={errors.category_id?.message}
            {...register('category_id')}
          />
        </div>
        <Input label="Название" error={errors.name?.message} {...register('name')} />
        <Input
          label="Владелец (должность)"
          placeholder={ROLE_HINT}
          error={errors.owner_text?.message}
          {...register('owner_text')}
        />
        <TextArea label="Сценарий" error={errors.scenario?.message} {...register('scenario')} />
        <h3 className={styles.sectionTitle}>Первая оценка</h3>
        {/* Поля оценки у формы создания — на верхнем уровне, как в AssessmentValues. */}
        <AssessmentFields form={form as unknown as UseFormReturn<AssessmentValues>} />
        <ErrorLine error={sources.error ?? categories.error ?? create.error} />
      </form>
    </Modal>
  )
}
