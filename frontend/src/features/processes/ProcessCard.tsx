import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  fetchProcess,
  fetchProcessHistory,
  fetchProcessPositions,
  PK,
  type Process,
  type ProcessEdit,
  type ProcessPosition,
  type ProcessRole,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Modal, Tabs } from '../../components'
import { cx } from '../../components/cx'
import { useContour, useContourPath } from '../contour/useContour'
import { ItBlock } from '../it/ItBlock'
import { fmtAssessedAt } from '../maturity/levels'
import { MaturityBlock } from '../maturity/MaturityBlock'
import { ProcessRisksBlock } from '../risk/linking/ProcessRiskPanel'
import { useCanWrite } from '../requests/useCanWrite'
import { useCanEdit } from '../useCanEdit'
import { DeleteProcessDialog } from './DeleteProcessDialog'
import { Marked } from './Marked'
import {
  CLARIFY_FIELD_LABELS,
  durationEditText,
  durationText,
  levelOf,
  PROCESS_FIELD_LABELS as L,
  triggerText,
} from './model'
import { ProcessConditions } from './ProcessConditions'
import { ProcessFlows } from './ProcessFlows'
import { ConfirmDiscard, ProcessForm } from './ProcessForm'
import { ProcessDiagram } from './diagram/ProcessDiagram'
import { ProcessLinks } from './ProcessLinks'
import { ProcessPoints } from './ProcessPoints'
import { ProcessRoleValue } from './ProcessRoleValue'
import { ProcessRolesView } from './ProcessRoles'
import { ProcessStagesView } from './ProcessStages'
import { rolesEditText } from './roles'
import styles from './Processes.module.css'

type MainField = keyof Process | 'duration'
/** Поля с пометкой «уточнить», которых нет в просмотре «Основного» (только в форме правки). */
const HIDDEN_IN_VIEW = ['it_level']
/** «Общие сведения» (спринт 51): сетка по 3 в строке, свободные тексты — на всю ширину. */
const GENERAL: MainField[] = [
  'kind',
  'business_unit',
  'responsible_unit',
  'direction',
  'duration',
  'trigger',
  'note',
]
const WIDE: MainField[] = ['trigger', 'note']

const ROLES: ProcessRole[] = ['owner', 'manager', 'methodologist']

type Tab =
  'main' | 'stages' | 'flows' | 'maturity' | 'it' | 'docs' | 'diagram' | 'risks' | 'history'

/** Тексты подтверждения отказа от черновика (по умолчанию — закрытие окна). */
type DiscardTexts = { title: string; label: string }

const positionLink = (key: string) => `/structure?position=${encodeURIComponent(key)}`

function PositionGroup({ title, items }: { title: string; items: ProcessPosition[] }) {
  const path = useContourPath()
  return (
    <div className={styles.field}>
      <dt className="label">{title}</dt>
      <dd>
        {items.length === 0 ? (
          <span className={styles.muted}>Нет</span>
        ) : (
          <ul className={styles.posList} aria-label={title}>
            {items.map((p) => (
              <li key={p.key}>
                <Link className={styles.posLink} to={path(positionLink(p.key))}>
                  {p.name}
                </Link>
                <span className={styles.muted}>
                  {' · '}
                  {[p.department, p.block].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  )
}

/** Должности, у которых процесс в роли владельца или участника (по функциональной матрице). */
function ProcessPositions({ number }: { number: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: PK.positions(number),
    queryFn: () => fetchProcessPositions(number),
  })
  if (isLoading) return <p className={styles.muted}>Загрузка должностей…</p>
  if (error || !data) return <p className={styles.error}>{errorText(error)}</p>
  if (data.length === 0) return <p className={styles.muted}>В функциональной матрице не указано</p>
  return (
    <dl className={styles.posGrid}>
      <PositionGroup title="Владельцы" items={data.filter((p) => p.role === 'owner')} />
      <PositionGroup title="Участники" items={data.filter((p) => p.role === 'participant')} />
    </dl>
  )
}

/**
 * «Основное» (спринт 51): «Общие сведения», «Роли» с подблоком «По функциональной матрице»
 * (должности ФМ — владельцы и участники) и служебная строка с номером. Индекс по карте — в
 * шапке окна, «Уровень обеспечения ИТ» из файла не выводится (оценка ИТ — вкладка «ИТ»).
 */
function MainTab({ process }: { process: Process }) {
  // подпись «выбрано через» (ФИО) есть только в ответе карточки, не в дереве — не кэшируем
  const detail = useQuery({
    queryKey: PK.detail(process.number),
    queryFn: () => fetchProcess(process.number),
    gcTime: 0,
  })
  const roles = detail.data ?? process
  return (
    <>
      <section className={styles.mainBlock} aria-label="Общие сведения">
        <h4 className={styles.panelSubtitle}>Общие сведения</h4>
        <dl className={styles.mainGrid}>
          {GENERAL.map((key) => (
            <div key={key} className={cx(styles.field, WIDE.includes(key) && styles.fieldWide)}>
              <dt className="label">{L[key]}</dt>
              <dd>
                {key === 'duration' ? (
                  <Marked text={durationText(process)} />
                ) : key === 'trigger' ? (
                  // запускающий вход — «Получение «…» от …», текст — уточнением (спринт 35)
                  <Marked text={triggerText(process)} />
                ) : (
                  <Marked text={process[key] as string | null} />
                )}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <section className={styles.mainBlock} aria-label="Роли">
        <h4 className={styles.panelSubtitle}>Роли</h4>
        <dl className={styles.mainGrid}>
          {ROLES.map((role) => (
            <div key={role} className={styles.field}>
              <dt className="label">{L[role]}</dt>
              <dd>
                <ProcessRoleValue process={roles} role={role} />
              </dd>
            </div>
          ))}
        </dl>
        <section className={styles.mainSub} aria-label="По функциональной матрице">
          <div className={styles.mainSubHead}>
            <h5 className={styles.mainSubTitle}>По функциональной матрице</h5>
            <p className={styles.muted}>
              Должности, у которых процесс записан в функциональной матрице
            </p>
          </div>
          <ProcessPositions number={process.number} />
        </section>
      </section>
      <p className={styles.serviceNote}>Номер процесса {process.number}</p>
    </>
  )
}

/** Значение версии: срок — «5 дн.», роли — подписями с новой строки, остальное — как есть. */
const editValue = (e: ProcessEdit, value: string | null) =>
  (e.field === 'duration'
    ? durationEditText(value)
    : e.field === 'roles' && value
      ? `\n${rolesEditText(value)}`
      : value) || '—'

/** История ручных правок (ADR-14, ADR-23): поле, версия, было → стало, автор, дата. */
function EditHistory({ number }: { number: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: PK.history(number),
    queryFn: () => fetchProcessHistory(number),
  })
  if (isLoading) return <p className={styles.muted}>Загрузка истории…</p>
  if (error || !data) return <p className={styles.error}>{errorText(error)}</p>
  if (data.length === 0)
    return <p className={styles.muted}>Правок не было: значения — из загруженного файла</p>
  return (
    <ol className={styles.editList} aria-label="История правок">
      {data.map((e: ProcessEdit) => (
        <li key={`${e.field}-${e.version}`} className={styles.editItem}>
          <div className={styles.editHead}>
            <span className={styles.editField}>
              {L[e.field] ?? e.field} · версия {e.version}
            </span>
            <span className={styles.muted}>
              {[e.author, fmtAssessedAt(e.created_at)].filter(Boolean).join(' · ')}
            </span>
          </div>
          <p className={styles.editValues}>
            <span className={styles.muted}>было: </span>
            {editValue(e, e.old_value)}
            <br />
            <span className={styles.muted}>стало: </span>
            {editValue(e, e.new_value)}
          </p>
          {e.via_person ? (
            <p className={styles.roleNote}>выбрано через сотрудника {e.via_person}</p>
          ) : null}
        </li>
      ))}
    </ol>
  )
}

/**
 * Карточка процесса — модальное окно (на телефоне — во весь экран): вкладки «Основное», «Этапы и
 * роли» (этапы проекта, ADR-45; роли «исполняет», «участвует», «информируется», ADR-46), «Входы и выходы» (выходы и связи, ADR-25, ADR-33; контрольные точки, ADR-28; условия применимости,
 * ADR-29), «Зрелость», «ИТ», «Документы», «Риски» (модуль рисков), «История правок».
 * Шапка — «индекс по карте + название» (спринт 51).
 *
 * Режим правки (ADR-40): просмотр — только чтение для всех ролей; «Редактировать» (admin и
 * пользователь) открывает правку всех вкладок. Основные поля, роли (ADR-14, ADR-15) и этапы — одна
 * форма на «Основном» и «Этапах и ролях», смонтирована весь режим (черновик не теряется при переходе по вкладкам и
 * перечитывании процесса), сохраняется кнопкой «Сохранить» подвала; действия во вкладках
 * сохраняются сразу. «Отмена» возвращает основные поля к сохранённым, «Готово» — в просмотр
 * (с черновиком — подтверждение). «Добавить подпроцесс» и удаление ветки (ADR-23) — в просмотре.
 */
export function ProcessCard({
  process,
  initialTab = 'main',
  onClose,
  onOpen,
  onAddChild,
}: {
  process: Process
  /**
   * вкладка при открытии (спринт 43: строка «Неиспользуемые выходы» «Проверки модели» открывает
   * «Входы и выходы», «Процесс без этапа» — «Этапы и роли»); у типа этих вкладок нет — «Основное»
   */
  initialTab?: 'main' | 'stages' | 'flows'
  onClose: () => void
  /** открыть карточку другого процесса (другая сторона связи) */
  onOpen: (number: string) => void
  /** «Добавить подпроцесс»: окно нового процесса с этим родителем */
  onAddChild: (parent: Process) => void
}) {
  const canEdit = useCanEdit()
  const canWrite = useCanWrite()
  const { riskEnabled } = useContour()
  const formId = useId()
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  /**
   * Основные поля в правке: исходные значения формы — снимок процесса при входе в правку
   * (после «Сохранить» — ответ сервера). Перечитывание процесса после действий во вкладках
   * черновик не сбрасывает; `formKey` пересоздаёт форму («Отмена», сохранение).
   */
  const [base, setBase] = useState<Process>(process)
  const [formKey, setFormKey] = useState(0)
  const [tab, setTab] = useState<Tab>(initialTab)
  const [dirty, setDirty] = useState(false)
  /** запрос сохранения основных полей в пути: кнопки подвала заблокированы */
  const [saving, setSaving] = useState(false)
  /**
   * Подтверждение отказа от черновика основных полей: закрыть окно, выйти из правки («Готово»),
   * открыть другой процесс или перейти по ссылке вкладки; `leave` — действие после отказа.
   */
  const [confirming, setConfirming] = useState<
    ({ leave: () => void } & Partial<DiscardTexts>) | null
  >(null)
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState(false)
  const editing = mode === 'edit' && canEdit
  const resetForm = (next: Process) => {
    setBase(next)
    setFormKey((k) => k + 1)
  }
  const startEdit = () => {
    resetForm(process)
    setMode('edit')
  }
  const finishEdit = () => setMode('view')
  /**
   * Смена режима убирает кнопку подвала, на которой был фокус: правка — фокус на «Готово»
   * (есть на любой вкладке, форма основных полей может быть скрыта), просмотр — на «Редактировать».
   */
  const doneRef = useRef<HTMLButtonElement>(null)
  const editRef = useRef<HTMLButtonElement>(null)
  const shownMode = useRef(mode)
  useEffect(() => {
    if (shownMode.current === mode) return
    shownMode.current = mode
    ;(mode === 'edit' ? doneRef : editRef).current?.focus()
  }, [mode])
  /** уход с черновиком — только после подтверждения; без черновика — сразу */
  const guard = (leave: () => void, texts?: DiscardTexts) =>
    editing && dirty ? setConfirming({ leave, ...texts }) : leave()
  // Esc, клик по фону, «Закрыть»: несохранённая правка не теряется молча
  const requestClose = () => guard(onClose)
  const requestDone = () =>
    guard(finishEdit, { title: 'Выйти из правки без сохранения?', label: 'Выйти без сохранения' })
  // процесс на другой стороне связи: карточка сменится (key — номер), черновик пропадёт
  const openOther = (number: string) => guard(() => onOpen(number))
  // ссылки внутри вкладок (риски процесса и др.) уводят со страницы — тот же вопрос
  const guardLinks = (event: MouseEvent<HTMLDivElement>) => {
    const link = (event.target as Element).closest('a[href]')
    // новая вкладка (target, Ctrl/⌘/Shift) черновик не трогает
    const newTab = link?.getAttribute('target') === '_blank' || event.metaKey || event.ctrlKey
    if (!link || !editing || !dirty || newTab || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    const href = link.getAttribute('href') as string
    setConfirming({ leave: () => navigate(href) })
  }
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'main', label: 'Основное' },
    // у типа (полосы карты) этапов и связей не бывает: тип не может быть концом связи
    ...(levelOf(process) > 0
      ? [
          { id: 'stages' as const, label: 'Этапы и роли' },
          { id: 'flows' as const, label: 'Входы и выходы' },
        ]
      : []),
    { id: 'maturity', label: 'Зрелость' },
    { id: 'it', label: 'ИТ' },
    { id: 'docs', label: 'Документы' },
    { id: 'diagram', label: 'Схема' },
    ...(riskEnabled ? [{ id: 'risks' as const, label: 'Риски' }] : []),
    { id: 'history', label: 'История правок' },
  ]
  // пометки — только по полям, видимым в режиме: строки «Уровня ИТ (из файла)» в просмотре нет
  const clarified = process.clarify_fields.filter((f) => editing || !HIDDEN_IN_VIEW.includes(f))
  const current = tabs.some((t) => t.id === tab) ? tab : 'main'
  const actions = editing ? (
    <>
      <Button variant="text" disabled={!dirty || saving} onClick={() => resetForm(process)}>
        Отмена
      </Button>
      {/* сохранение показывает форму: «Основное» или «Этапы и роли» (ошибки — под полями) */}
      <Button
        form={formId}
        type="submit"
        disabled={!dirty || saving}
        onClick={() => {
          if (current !== 'stages') setTab('main')
        }}
      >
        {saving ? 'Сохраняется…' : 'Сохранить'}
      </Button>
      <Button ref={doneRef} variant="secondary" disabled={saving} onClick={requestDone}>
        Готово
      </Button>
    </>
  ) : (
    <>
      {canEdit ? (
        <>
          <Button variant="text" onClick={() => setDeleting(true)}>
            Удалить
          </Button>
          <Button variant="secondary" onClick={() => onAddChild(process)}>
            Добавить подпроцесс
          </Button>
          <Button ref={editRef} variant="secondary" onClick={startEdit}>
            Редактировать
          </Button>
        </>
      ) : null}
      <Button variant="text" onClick={requestClose} aria-label="Закрыть карточку процесса">
        Закрыть
      </Button>
    </>
  )

  return (
    <>
      <Modal
        open
        title={process.name}
        titlePrefix={process.map_code ?? undefined}
        onClose={requestClose}
        actions={actions}
        wide="xl"
      >
        {process.needs_clarification ? (
          <div className={styles.cardMeta}>
            <span className={styles.clarify}>Требует уточнения</span>
          </div>
        ) : null}
        {clarified.length > 0 ? (
          <p className={styles.muted}>
            Пометки «уточнить»: {clarified.map((f) => CLARIFY_FIELD_LABELS[f] ?? f).join(', ')}
          </p>
        ) : null}
        <div className={styles.cardTabs}>
          <Tabs
            label="Разделы карточки процесса"
            items={tabs}
            value={current}
            onChange={(id) => setTab(id as Tab)}
          />
        </div>
        <div
          role="tabpanel"
          aria-label={tabs.find((t) => t.id === current)?.label}
          className={styles.tabPanel}
          onClickCapture={guardLinks}
        >
          {current === 'main' && !editing ? <MainTab process={process} /> : null}
          {current === 'stages' && !editing ? (
            <>
              <ProcessStagesView process={process} />
              <ProcessRolesView process={process} />
            </>
          ) : null}
          {/* правка полей и этапов: форма живёт весь режим, на других вкладках — скрыта */}
          {editing ? (
            <div hidden={current !== 'main' && current !== 'stages'}>
              <ProcessForm
                key={formKey}
                mode="edit"
                process={base}
                formId={formId}
                section={current === 'stages' ? 'stages' : 'main'}
                onSection={setTab}
                hideActions
                onDone={resetForm}
                onCancel={() => resetForm(process)}
                onDirty={setDirty}
                onPending={setSaving}
              />
            </div>
          ) : null}
          {current === 'flows' ? (
            <>
              <ProcessFlows process={process} onOpen={openOther} editable={editing} />
              {/* контрольные точки (спринт 38, ADR-28): у типов вкладки «Входы и выходы» нет */}
              <ProcessPoints process={process} editable={editing} />
              {/* условия применимости (спринт 39, ADR-29) */}
              <ProcessConditions process={process} editable={editing} />
            </>
          ) : null}
          {current === 'maturity' ? (
            <MaturityBlock process={process} editable={editing && canWrite} />
          ) : null}
          {current === 'it' ? <ItBlock process={process} editable={editing && canWrite} /> : null}
          {current === 'docs' ? <ProcessLinks number={process.number} editable={editing} /> : null}
          {current === 'diagram' ? (
            <ProcessDiagram number={process.number} editable={editing} />
          ) : null}
          {current === 'risks' ? <ProcessRisksBlock number={process.number} /> : null}
          {current === 'history' ? <EditHistory number={process.number} /> : null}
        </div>
      </Modal>
      <ConfirmDiscard
        open={confirming !== null}
        onStay={() => setConfirming(null)}
        onDiscard={() => {
          setConfirming(null)
          confirming?.leave()
        }}
        title={confirming?.title}
        discardLabel={confirming?.label}
      />
      {deleting ? (
        <DeleteProcessDialog
          process={process}
          onClose={() => setDeleting(false)}
          onDeleted={onClose}
        />
      ) : null}
    </>
  )
}
