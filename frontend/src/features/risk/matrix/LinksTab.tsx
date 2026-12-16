import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../../api/client'
import {
  fetchChecklist,
  fetchGradeRules,
  putChecklistRisks,
  putGradeRuleRisks,
  RMK,
  type RiskCard,
} from '../../../api/riskMatrix'
import { Button, Card, Input } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { dash } from './model'
import { useRiskReadOnly } from './readOnly'
import { ErrorLine } from './shared'
import styles from './Risk.module.css'

type Target = 'checklist' | 'rule'

/**
 * Привязка/отвязка риска к позиции чек-листа или правилу грейда. Связи у позиции/правила
 * заменяются списком (PUT …/risks), поэтому берём текущий список позиции и меняем один код.
 */
function useLinkMutation(card: RiskCard) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      target,
      number,
      link,
    }: {
      target: Target
      number: number
      link: boolean
    }) => {
      const change = (codes: string[]) =>
        link ? [...new Set([...codes, card.code])] : codes.filter((code) => code !== card.code)
      if (target === 'checklist') {
        const items = await queryClient.fetchQuery({
          queryKey: RMK.checklist(''),
          queryFn: () => fetchChecklist(''),
        })
        const item = items.find((row) => row.number === number)
        if (!item) throw new ApiError(404, `Позиция чек-листа № ${number} не найдена`)
        return putChecklistRisks(number, change(item.risk_codes))
      }
      const rules = await queryClient.fetchQuery({
        queryKey: RMK.rules(''),
        queryFn: () => fetchGradeRules(''),
      })
      const rule = rules.find((row) => row.rule_no === number)
      if (!rule) throw new ApiError(404, `Правило № ${number} не найдено`)
      return putGradeRuleRisks(number, change(rule.risk_codes))
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RMK.all }),
  })
}

const linkSchema = z.object({
  number: z.string().regex(/^\s*\d+\s*$/, 'Укажите номер'),
})

function LinkForm({
  label,
  onLink,
  pending,
}: {
  label: string
  onLink: (number: number) => void
  pending: boolean
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<{ number: string }>({
    resolver: zodResolver(linkSchema),
    defaultValues: { number: '' },
  })
  return (
    <form
      className={styles.toolbar}
      aria-label={label}
      onSubmit={handleSubmit((values) => {
        onLink(Number(values.number))
        reset()
      })}
      noValidate
    >
      <Input
        label={label}
        inputMode="numeric"
        error={errors.number?.message}
        {...register('number')}
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        Привязать
      </Button>
    </form>
  )
}

/** Вкладка «Чек-лист и грейды» (FR-R-11): связи n:m с привязкой и отвязкой. */
export function LinksTab({ card }: { card: RiskCard }) {
  const link = useLinkMutation(card)
  const editable = !useRiskReadOnly(card)
  const unlink = (target: Target, number: number) => (
    <Button
      variant="text"
      disabled={link.isPending}
      onClick={() => link.mutate({ target, number, link: false })}
    >
      Отвязать
    </Button>
  )
  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Позиции чек-листа">
          <h3 className={styles.sectionTitle}>Позиции чек-листа</h3>
          <ResponsiveTable
            id="risk.card.checklist"
            card={{ title: ['number', 'violation'] }}
            rows={card.checklist_items}
            rowKey={(row) => String(row.id)}
            emptyText="Связанных позиций нет"
            columns={[
              { key: 'number', header: '№', required: true, render: (row) => row.number },
              { key: 'grade', header: 'Грейд', render: (row) => dash(row.grade_code) },
              { key: 'area', header: 'Область', render: (row) => dash(row.area) },
              {
                key: 'violation',
                header: 'Нарушение',
                required: true,
                render: (row) => row.violation,
              },
              ...(editable
                ? [
                    {
                      key: 'action',
                      header: '',
                      render: (row: RiskCard['checklist_items'][number]) =>
                        unlink('checklist', row.number),
                    },
                  ]
                : []),
            ]}
          />
          {editable ? (
            <LinkForm
              label="Номер позиции чек-листа"
              pending={link.isPending}
              onLink={(number) => link.mutate({ target: 'checklist', number, link: true })}
            />
          ) : null}
        </section>
      </Card>
      <Card>
        <section className={styles.section} aria-label="Правила грейдов">
          <h3 className={styles.sectionTitle}>Правила грейдов</h3>
          <ResponsiveTable
            id="risk.card.grade-rules"
            card={{ title: ['no', 'trigger'] }}
            rows={card.grade_rules}
            rowKey={(row) => String(row.rule_no)}
            emptyText="Связанных правил нет"
            columns={[
              { key: 'no', header: '№', required: true, render: (row) => row.rule_no },
              { key: 'grade', header: 'Грейд', render: (row) => dash(row.grade_code) },
              { key: 'source', header: 'Источник', render: (row) => dash(row.source) },
              {
                key: 'trigger',
                header: 'Триггер',
                required: true,
                render: (row) => dash(row.trigger),
              },
              ...(editable
                ? [
                    {
                      key: 'action',
                      header: '',
                      render: (row: RiskCard['grade_rules'][number]) => unlink('rule', row.rule_no),
                    },
                  ]
                : []),
            ]}
          />
          {editable ? (
            <LinkForm
              label="Номер правила"
              pending={link.isPending}
              onLink={(number) => link.mutate({ target: 'rule', number, link: true })}
            />
          ) : null}
        </section>
      </Card>
      <ErrorLine error={link.error} />
    </div>
  )
}
