import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router-dom'
import { z } from 'zod'
import {
  fetchChecklist,
  fetchGradeRules,
  patchChecklistItem,
  putChecklistRisks,
  putGradeRuleRisks,
  RMK,
  type RiskChecklistItem,
  type RiskChecklistItemPatch,
  type RiskGradeRuleRow,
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
import { putRulePositions } from '../../../api/riskLinking'
import { PositionsModal } from '../linking/PickerModals'
import { PositionLine } from '../linking/shared'
import { useContourPath } from '../../contour/useContour'
import { dash, parseRiskCodes } from './model'
import { ErrorLine, Loading, PageHead, RiskGate } from './shared'
import { useDictionary } from './hooks'
import { FilterSheet } from '../shared/FilterSheet'
import mobile from '../shared/Mobile.module.css'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { usePhoneLayout } from '../../../hooks/usePhoneLayout'
import styles from './Risk.module.css'
import { useCanEdit } from '../../useCanEdit'

const GRADES = ['A', 'B', 'C'].map((g) => ({ value: g, label: g }))

/**
 * Фильтры реестра. Коды и перечислимые значения — в адресе страницы (ссылкой можно поделиться);
 * свободный текст (поиск, источник) — только в состоянии экрана: там может оказаться ФИО (152-ФЗ).
 * В запрос к API уходит всё: только известные ключи, пустые отброшены.
 */
interface FilterState {
  params: URLSearchParams
  text: Record<string, string>
}

type FieldProps = { value: string; onChange: (event: { target: { value: string } }) => void }
type FieldFn = (key: string) => FieldProps

/** Привязка контролов к состоянию фильтров (экрана или черновика выдвижной панели). */
function bindFields(
  textKeys: string[],
  state: FilterState,
  onChange: (next: FilterState) => void,
): FieldFn {
  return (key) =>
    textKeys.includes(key)
      ? {
          value: state.text[key] ?? '',
          onChange: (event) =>
            onChange({ ...state, text: { ...state.text, [key]: event.target.value } }),
        }
      : {
          value: state.params.get(key) ?? '',
          onChange: (event) => {
            const next = new URLSearchParams(state.params)
            if (event.target.value) next.set(key, event.target.value)
            else next.delete(key)
            onChange({ ...state, params: next })
          },
        }
}

function useFilters(urlKeys: string[], textKeys: string[]) {
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState<Record<string, string>>({})
  const search = useMemo(() => {
    const out = new URLSearchParams()
    for (const key of urlKeys)
      for (const value of params.getAll(key)) if (value.trim()) out.append(key, value.trim())
    for (const key of textKeys) if (text[key]?.trim()) out.append(key, text[key].trim())
    return out.toString()
  }, [params, text, urlKeys, textKeys])
  const state: FilterState = { params, text }
  const apply = (next: FilterState) => {
    if (next.params.toString() !== params.toString()) setParams(next.params, { replace: true })
    if (next.text !== text) setText(next.text)
  }
  const count =
    urlKeys.filter((key) => params.get(key)).length +
    textKeys.filter((key) => text[key]?.trim()).length
  return { search, state, apply, count, textKeys, field: bindFields(textKeys, state, apply) }
}

type Filters = ReturnType<typeof useFilters>

function RiskLinks({ codes }: { codes: string[] }) {
  const path = useContourPath()
  if (codes.length === 0) return <>—</>
  return (
    <span className={styles.links}>
      {codes.map((code) => (
        <Link key={code} to={path(`/risks/${code}`)}>
          {code}
        </Link>
      ))}
    </span>
  )
}

const linksSchema = z.object({
  codes: z.string().superRefine((raw, ctx) => {
    const { invalid } = parseRiskCodes(raw)
    if (invalid.length > 0)
      ctx.addIssue({
        code: 'custom',
        message: `Неверные коды: ${invalid.join(', ')}. Формат — R-01`,
      })
  }),
})

/** Связанные риски (n:m): список заменяет текущий одним запросом. */
function LinksModal({
  title,
  codes,
  onSave,
  onClose,
}: {
  title: string
  codes: string[]
  onSave: (codes: string[]) => Promise<unknown>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<{ codes: string }>({
    resolver: zodResolver(linksSchema),
    defaultValues: { codes: codes.join(', ') },
  })
  const save = useMutation({
    mutationFn: ({ codes: raw }: { codes: string }) => onSave(parseRiskCodes(raw).codes),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show('Связи сохранены')
      onClose()
    },
  })
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-links-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-links-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <Input
          label="Коды рисков"
          placeholder="R-03, R-44"
          error={errors.codes?.message}
          {...register('codes')}
        />
        <p className={styles.hint}>Через запятую; пустое поле — связей нет.</p>
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}

/** Реестр с фильтрами: ≥ 768 — карточка фильтров, < 768 — кнопка «Фильтры (N)» и панель. */
function RegisterLayout({
  title,
  filter,
  filters,
  children,
}: {
  title: string
  filter: Filters
  filters: (field: FieldFn) => ReactNode
  children: ReactNode
}) {
  const phone = usePhoneLayout()
  return (
    <div className={styles.page}>
      <PageHead title={title} />
      <ControlPanel active={filter.count}>
        {phone ? (
          <div className={mobile.controls}>
            <FilterSheet<FilterState>
              count={filter.count}
              value={filter.state}
              onApply={filter.apply}
              reset={() => ({ params: new URLSearchParams(), text: {} })}
            >
              {(draft, setDraft) => (
                <div className={styles.grid} role="search" aria-label="Фильтры">
                  {filters(bindFields(filter.textKeys, draft, setDraft))}
                </div>
              )}
            </FilterSheet>
          </div>
        ) : (
          <Card>
            <div className={styles.grid} role="search" aria-label="Фильтры">
              {filters(filter.field)}
            </div>
          </Card>
        )}
      </ControlPanel>
      <Card>{children}</Card>
    </div>
  )
}

// ---------- чек-лист ----------

const CHECKLIST_KEYS = ['grade', 'area_id', 'category_id', 'risk_code']
const CHECKLIST_TEXT = ['q']

/** «Риски → Чек-лист» (FR-R-11): 175 позиций с фильтрами и связями с рисками. */
export function ChecklistPage() {
  return (
    <RiskGate title="Объектовый чек-лист">
      <Checklist />
    </RiskGate>
  )
}

function Checklist() {
  const canEdit = useCanEdit()
  const filter = useFilters(CHECKLIST_KEYS, CHECKLIST_TEXT)
  const { search } = filter
  const areas = useDictionary('checklist_areas')
  const categories = useDictionary('checklist_categories')
  const [editing, setEditing] = useState<RiskChecklistItem | null>(null)
  const [item, setItem] = useState<RiskChecklistItem | null>(null)
  const list = useQuery({
    queryKey: RMK.checklist(search),
    queryFn: () => fetchChecklist(search),
    placeholderData: keepPreviousData,
  })
  const any = { value: '', label: 'Все' }
  return (
    <RegisterLayout
      title="Объектовый чек-лист"
      filter={filter}
      filters={(field) => (
        <>
          <Input label="Поиск" type="search" {...field('q')} />
          <Select label="Грейд" options={[any, ...GRADES]} {...field('grade')} />
          <Select label="Область" options={[any, ...areas.options]} {...field('area_id')} />
          <Select
            label="Категория"
            options={[any, ...categories.options]}
            {...field('category_id')}
          />
          <Input label="Связан с риском" placeholder="R-01" {...field('risk_code')} />
        </>
      )}
    >
      <section className={styles.section} aria-label="Позиции чек-листа">
        {list.data ? <p className={styles.counters}>Позиций: {list.data.length}</p> : null}
        <ErrorLine error={list.error} />
        {list.isLoading ? <Loading /> : null}
        {list.data ? (
          <ResponsiveTable<RiskChecklistItem>
            id="risk.checklist"
            label="Позиции чек-листа"
            card={{ title: ['number', 'violation'], summary: ['grade', 'area', 'risks'] }}
            rows={list.data}
            rowKey={(row) => String(row.id)}
            emptyText="Позиций по условиям фильтра нет"
            columns={[
              {
                key: 'number',
                header: '№',
                required: true,
                numeric: true,
                render: (row) => row.number,
              },
              { key: 'grade', header: 'Грейд', render: (row) => dash(row.grade_code) },
              { key: 'norm', header: 'Нормо-срок', render: (row) => dash(row.norm_term) },
              { key: 'area', header: 'Область', render: (row) => dash(row.area) },
              { key: 'group', header: 'Группа', render: (row) => dash(row.violation_group) },
              {
                key: 'violation',
                header: 'Нарушение',
                render: (row) => <span className={styles.clamp}>{row.violation}</span>,
              },
              { key: 'category', header: 'Категория', render: (row) => dash(row.category) },
              {
                key: 'basis',
                header: 'Нормативная база',
                render: (row) => <span className={styles.clamp}>{dash(row.legal_basis)}</span>,
              },
              {
                key: 'risks',
                header: 'Риски',
                render: (row) => <RiskLinks codes={row.risk_codes} />,
              },
              ...(canEdit
                ? [
                    {
                      key: 'edit',
                      header: '',
                      render: (row: RiskChecklistItem) => (
                        <span className={styles.rowActions}>
                          <Button
                            variant="text"
                            aria-label={`Изменить позицию ${row.number}`}
                            onClick={() => setItem(row)}
                          >
                            Изменить
                          </Button>
                          <Button
                            variant="text"
                            aria-label={`Связи позиции ${row.number}`}
                            onClick={() => setEditing(row)}
                          >
                            Связи
                          </Button>
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        ) : null}
      </section>
      {item ? <ChecklistItemModal item={item} onClose={() => setItem(null)} /> : null}
      {editing ? (
        <LinksModal
          title={`Позиция № ${editing.number}: связанные риски`}
          codes={editing.risk_codes}
          onSave={(codes) => putChecklistRisks(editing.number, codes)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </RegisterLayout>
  )
}

const tooLong = (max: number) => `Не длиннее ${max.toLocaleString('ru-RU')} символов`
const text = (max: number) => z.string().max(max, tooLong(max))

/** Лимиты — из RiskChecklistItemPatch. */
const itemSchema = z.object({
  grade_code: text(5),
  norm_term: text(5000),
  area_id: z.string(),
  violation_group: text(5000),
  violation: z.string().trim().min(1, 'Укажите нарушение').max(5000, tooLong(5000)),
  category_id: z.string(),
  legal_basis: text(5000),
  update_note: text(5000),
})
type ItemValues = z.infer<typeof itemSchema>
type ItemField = keyof ItemValues

const ITEM_TEXTS: Array<[ItemField, string]> = [
  ['norm_term', 'Нормо-срок'],
  ['violation_group', 'Группа нарушений'],
  ['violation', 'Нарушение'],
  ['legal_basis', 'Нормативная база'],
  ['update_note', 'Примечание об актуализации'],
]

const itemValues = (item: RiskChecklistItem): ItemValues => ({
  grade_code: item.grade_code ?? '',
  norm_term: item.norm_term ?? '',
  area_id: item.area_id === null ? '' : String(item.area_id),
  violation_group: item.violation_group ?? '',
  violation: item.violation,
  category_id: item.category_id === null ? '' : String(item.category_id),
  legal_basis: item.legal_basis ?? '',
  update_note: item.update_note ?? '',
})

/** Правка текстов позиции чек-листа (PATCH /checklist/{number}): уходят только изменённые поля. */
function ChecklistItemModal({ item, onClose }: { item: RiskChecklistItem; onClose: () => void }) {
  const areas = useDictionary('checklist_areas')
  const categories = useDictionary('checklist_categories')
  const title = `Позиция чек-листа № ${item.number}`
  // Форма — после загрузки справочников: выпадающие списки должны знать текущие значения.
  if (!areas.data || !categories.data)
    return (
      <Modal open title={title} onClose={onClose}>
        <ErrorLine error={areas.error ?? categories.error} />
        {areas.error || categories.error ? null : <Loading />}
      </Modal>
    )
  return (
    <ChecklistItemForm
      item={item}
      title={title}
      areas={areas.options}
      categories={categories.options}
      onClose={onClose}
    />
  )
}

function ChecklistItemForm({
  item,
  title,
  areas,
  categories,
  onClose,
}: {
  item: RiskChecklistItem
  title: string
  areas: Array<{ value: string; label: string }>
  categories: Array<{ value: string; label: string }>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const initial = itemValues(item)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ItemValues>({ resolver: zodResolver(itemSchema), defaultValues: initial })
  const save = useMutation({
    mutationFn: (values: ItemValues) => {
      const body: RiskChecklistItemPatch = {}
      if (values.grade_code !== initial.grade_code) body.grade_code = values.grade_code || null
      if (values.area_id !== initial.area_id)
        body.area_id = values.area_id ? Number(values.area_id) : null
      if (values.category_id !== initial.category_id)
        body.category_id = values.category_id ? Number(values.category_id) : null
      for (const [field] of ITEM_TEXTS) {
        if (field === 'violation') continue
        const value = values[field].trim()
        if (value !== initial[field].trim())
          body[
            field as Exclude<ItemField, 'grade_code' | 'area_id' | 'category_id' | 'violation'>
          ] = value || null
      }
      if (values.violation.trim() !== initial.violation.trim())
        body.violation = values.violation.trim()
      return patchChecklistItem(item.number, body)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Позиция № ${item.number} сохранена`)
      onClose()
    },
  })
  const none = { value: '', label: 'Не указано' }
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
          <Button type="submit" form="risk-checklist-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-checklist-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <div className={styles.grid}>
          <Select
            label="Грейд"
            options={[none, ...GRADES]}
            error={errors.grade_code?.message}
            {...register('grade_code')}
          />
          <Select label="Область" options={[none, ...areas]} {...register('area_id')} />
          <Select label="Категория" options={[none, ...categories]} {...register('category_id')} />
        </div>
        {ITEM_TEXTS.map(([field, label]) => (
          <TextArea key={field} label={label} error={errors[field]?.message} {...register(field)} />
        ))}
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}

// ---------- правила грейдов ----------

const RULE_KEYS = ['grade', 'risk_code']
const RULE_TEXT = ['q', 'source']

/** «Риски → Правила грейдов» (FR-R-11): 17 правил активной версии и связи с рисками. */
export function GradeRulesPage() {
  return (
    <RiskGate title="Правила грейдов">
      <GradeRules />
    </RiskGate>
  )
}

function GradeRules() {
  const canEdit = useCanEdit()
  const filter = useFilters(RULE_KEYS, RULE_TEXT)
  const { search } = filter
  const [editing, setEditing] = useState<RiskGradeRuleRow | null>(null)
  const [responders, setResponders] = useState<RiskGradeRuleRow | null>(null)
  const queryClient = useQueryClient()
  const toast = useToast()
  const list = useQuery({
    queryKey: RMK.rules(search),
    queryFn: () => fetchGradeRules(search),
    placeholderData: keepPreviousData,
  })
  const any = { value: '', label: 'Все' }
  return (
    <RegisterLayout
      title="Правила грейдов"
      filter={filter}
      filters={(field) => (
        <>
          <Input label="Поиск" type="search" {...field('q')} />
          <Select label="Грейд" options={[any, ...GRADES]} {...field('grade')} />
          <Input label="Источник" {...field('source')} />
          <Input label="Связан с риском" placeholder="R-01" {...field('risk_code')} />
        </>
      )}
    >
      <section className={styles.section} aria-label="Правила реагирования">
        <p className={styles.hint}>
          Текст правил ведётся в черновике методологии; здесь — связи с рисками и должности «кто
          реагирует» (авто — по тексту, вручную — выбранные; ручные не пересчитываются).
        </p>
        <ErrorLine error={list.error} />
        {list.isLoading ? <Loading /> : null}
        {list.data ? (
          <ResponsiveTable<RiskGradeRuleRow>
            id="risk.grade-rules"
            label="Правила реагирования"
            card={{ title: ['no', 'trigger'], summary: ['grade', 'who', 'risks'] }}
            rows={list.data}
            rowKey={(row) => String(row.rule_no)}
            emptyText="Правил по условиям фильтра нет"
            columns={[
              {
                key: 'no',
                header: '№',
                required: true,
                numeric: true,
                render: (row) => row.rule_no,
              },
              { key: 'source', header: 'Источник', render: (row) => dash(row.source) },
              {
                key: 'trigger',
                header: 'Триггер',
                render: (row) => <span className={styles.clamp}>{dash(row.trigger)}</span>,
              },
              { key: 'grade', header: 'Грейд', render: (row) => dash(row.grade_code) },
              { key: 'norm', header: 'Нормо-срок', render: (row) => dash(row.norm_term) },
              {
                key: 'who',
                header: 'Кто реагирует',
                render: (row) => <span className={styles.clamp}>{dash(row.responders_text)}</span>,
              },
              {
                key: 'positions',
                header: 'Должности',
                render: (row) => <ResponderPositions row={row} />,
              },
              {
                key: 'action',
                header: 'Действие',
                render: (row) => <span className={styles.clamp}>{dash(row.action)}</span>,
              },
              {
                key: 'where',
                header: 'Куда фиксируется',
                render: (row) => dash(row.recorded_in),
              },
              {
                key: 'risks',
                header: 'Риски',
                render: (row) => <RiskLinks codes={row.risk_codes} />,
              },
              ...(canEdit
                ? [
                    {
                      key: 'edit',
                      header: '',
                      render: (row: RiskGradeRuleRow) => (
                        <span className={styles.rowActions}>
                          <Button variant="text" onClick={() => setEditing(row)}>
                            Связи
                          </Button>
                          <Button
                            variant="text"
                            aria-label={`Должности правила № ${row.rule_no}`}
                            onClick={() => setResponders(row)}
                          >
                            Должности
                          </Button>
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        ) : null}
      </section>
      {editing ? (
        <LinksModal
          title={`Правило № ${editing.rule_no}: связанные риски`}
          codes={editing.risk_codes}
          onSave={(codes) => putGradeRuleRisks(editing.rule_no, codes)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {responders ? (
        <PositionsModal
          title={`Правило № ${responders.rule_no}: кто реагирует`}
          initial={responders.responder_positions}
          multiple
          onSave={async (keys) => {
            await putRulePositions(responders.rule_no, keys)
            await queryClient.invalidateQueries({ queryKey: RMK.all })
            toast.show('Должности правила сохранены')
          }}
          onClose={() => setResponders(null)}
        />
      ) : null}
    </RegisterLayout>
  )
}

/** Должности «кто реагирует»: сопоставленные (авто / вручную) и несопоставленный текст. */
function ResponderPositions({ row }: { row: RiskGradeRuleRow }) {
  if (row.responder_positions.length === 0 && row.responders_unmatched.length === 0) return <>—</>
  return (
    <span className={styles.section}>
      {row.responder_positions.map((p) => (
        <span key={p.key} className={styles.cardHead}>
          <PositionLine position={p} />
          <Chip tone={p.origin === 'manual' ? 'input' : 'fixed'}>
            {p.origin === 'manual' ? 'Вручную' : 'Авто'}
          </Chip>
        </span>
      ))}
      {row.responders_unmatched.length > 0 ? (
        <span className={styles.error}>Не сопоставлено: {row.responders_unmatched.join('; ')}</span>
      ) : null}
    </span>
  )
}
