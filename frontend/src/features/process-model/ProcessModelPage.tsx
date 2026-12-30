import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  downloadRaci,
  fetchProcessModel,
  fetchProcessStructure,
  PMK,
  type Flow,
} from '../../api/processModel'
import { tablePreferencesQuery } from '../../api/uiPreferences'
import {
  fetchProcessOwners,
  fetchProcessTree,
  PK,
  type Process,
  type ProcessNode,
} from '../../api/processes'
import { ApiError } from '../../api/client'
import { errorText } from '../../api/reference'
import {
  Button,
  Card,
  ControlPanel,
  focusPanelToggle,
  Tabs,
  usePanelState,
  useTableColumns,
  useToast,
} from '../../components'
import { cx } from '../../components/cx'
import { useModalLayer } from '../../components/ModalLayer'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useServiceNames } from '../settings/useServiceNames'
import { resolveLogoSrc } from '../branding/useBranding'
import { useContour } from '../contour/useContour'
import { PanZoom, type PanZoomHandle } from '../orgchart/PanZoom'
import type { PaperFormat } from '../orgchart/pdf/pages'
import { screenTheme } from '../orgchart/theme'
import type { FlowDirection } from '../processes/FlowForm'
import { LinkForm } from '../processes/LinkForm'
import { displayCode, flatten, levelOf } from '../processes/model'
import { OutputForm } from '../processes/OutputForm'
import { ProcessCard } from '../processes/ProcessCard'
import { CreateProcessModal } from '../processes/ProcessForm'
import { useCanEdit } from '../useCanEdit'
import page from '../processes/Processes.module.css'
import { positionProcessGroups, type OwnerProcesses } from '../structure/positionProcesses'
import { usePositionCards } from '../structure/usePositionCards'
import {
  highlightChipText,
  highlightText,
  scenarioText,
  type HighlightInfo,
  type ScenarioInfo,
} from './captions'
import { countOf, modelChecks, withoutExecutor } from './checks'
import { ChecksPanel } from './ChecksPanel'
import {
  conditionGroups,
  conditionLookup,
  conditionsText,
  scenarioSelection,
  selectionIds,
  selectionOf,
  selectionText,
  sortedConditions,
} from './conditions'
import { ConditionsDialog } from './ConditionsDialog'
import { ControlPointsDialog } from './ControlPointsDialog'
import {
  buildModelGraph,
  nodeOf,
  outputItems,
  pointItems,
  unusedCount,
  type ModelGraph,
  type ModelNode,
} from './graph'
import {
  effectiveOwnerScope,
  highlightOf,
  highlightOptions,
  matches,
  ownerOptionOf,
  ownerProcesses,
  ownerScopeNumbers,
  unlinkedHighlight,
  unusedNumbers,
  type Highlight,
  type OwnerOption,
  type OwnerRef,
  type OwnerScope,
} from './highlight'
import { buildModelLayout, type IoSection } from './layout'
import {
  LINKED_OWNER,
  ModelControls,
  type HighlightMode,
  type ModelChip,
  type ModelControlsProps,
} from './ModelControls'
import { ModelLegend } from './ModelLegend'
import {
  EdgePanel,
  NodePanel,
  OwnerPanel,
  PointsPanel,
  type EdgeFlow,
  type NodeScenario,
  type PanelEntry,
} from './ModelPanel'
import { ModelContent } from './ModelSvg'
import { ParticipantsDialog } from './ParticipantsDialog'
import { PdfDialog } from './PdfDialog'
import { ViewPdfDialog } from './ViewPdfDialog'
import type { ModelPdfParts } from './pdf/exportModelPdf'
import { sectionsReason } from './pdf/pages'
import { overviewSheet } from './pdf/sheet'
import { GatePanel } from './GatePanel'
import { gateDocuments, gateState } from './gates'
import { gateNote, positionNote, processNote, raciNote } from './gridNotes'
import { pointProcessNumbers, pointsById } from './points'
import styles from './ProcessModel.module.css'
import {
  atStage,
  hiddenText,
  NO_COLUMNS,
  NO_PARTICIPANT_ROLES,
  raciMatrix,
  resolveParticipants,
  ROWS_MODES,
  searchMatrix,
  stageTitle,
  WITHOUT_STAGE,
  type StageChoice,
} from './raci'
import type { RaciFile } from './RaciControls'
import { RaciView } from './RaciView'
import { hideInactive, levelScenario, scenarioActivity } from './scenario'
import { ScenarioPanel } from './ScenarioPanel'
import { buildStageGrid, type StageGridModel } from './gridLayout'
import { StageGrid, StagesEmpty } from './StageGrid'
import { PositionPanel } from './PositionPanel'
import { spansOf, stageLookup } from './stages'
import {
  buildStructure,
  positionByKey,
  positionGates,
  positionsOf,
  seniorRole,
  STRUCTURE_LEVELS,
  type StructureLevel,
} from './structure'
import { buildStructureGrid, NO_EXECUTOR_KEY } from './structureGrid'
import { StructureEmpty } from './StructureLabel'
import type { TraceOptions } from './trace'
import { UnlinkedList } from './UnlinkedList'
import {
  ownerKeysOf,
  readModelUrl,
  writeModelUrl,
  type ModelSection,
  type ModelUrlState,
} from './urlState'
import {
  SAVED_FIELDS,
  savedGridView,
  VIEW_FIELDS,
  VIEW_FIELDS_ID,
  VIEW_TOGGLES,
  type GridCut,
  type ViewFieldKey,
} from './viewFields'

const norm = (text: string | null) => (text ?? '').toLowerCase().replace(/ё/g, 'е')

/**
 * Выбор в списках «Подсветка»: «Направление», подразделение или владелец, записанный текстом
 * (`value` — ключ сравнения, пусто — значение ещё не выбрано). Свободные тексты: только в
 * состоянии страницы. Владелец-должность — в адресе (`owner`), контрольная точка — тоже (`cp`,
 * только id); у `point` здесь — только выбор вида подсветки до выбора точки. `unused` —
 * неиспользуемые выходы (спринт 43): без значения, в адрес не пишется.
 */
interface Pick {
  kind: 'direction' | 'unit' | 'owner' | 'point' | 'unused'
  value: string
}

/** Владелец, по которому подсвечена схема. */
interface OwnerView {
  /** название должности или текст поля «Владелец» */
  label: string
  /** должность (иначе записан текстом) */
  position: boolean
  /** процессы в двух блоках; null — карточка должности загружается или не загрузилась */
  groups: OwnerProcesses | null
  error: unknown
  /** подсветка, пока нет `groups`: по полю «Владелец» перечня */
  fallback: OwnerRef | null
}

const NO_KEYS: string[] = []

const PDF_ERROR = 'Не удалось сформировать PDF. Попробуйте ещё раз.'

// считается только открытый вид: данные закрытого — пустые
const NO_GRAPH: ModelGraph = { nodes: [], edges: [], unlinked: [], tones: [] }
const NO_GRID: StageGridModel = { columns: [], rows: [], unstaged: [] }
const NO_TOGGLED: ReadonlyMap<string, boolean> = new Map()

/** Вкладки «Процессной модели» (спринт 58, ADR-47); матрица RACI — свой раздел (ADR-49). */
const VIEWS = [
  { id: 'graph', label: 'Граф связей' },
  { id: 'stages', label: 'Этапы и гейты' },
]

const isEdgeFlow = (flow: Flow): flow is EdgeFlow =>
  flow.source_number !== null && flow.target_number !== null

/**
 * Владелец для подсветки и панели. Строка списка владельцев: должность — процессы из карточек
 * должности по всем её ключам (со слитыми и ключами из адреса; с ролями функциональной
 * матрицы), текст — по перечню. Должность из адреса, которой нет в полях «Владелец» (`linked`:
 * ссылка «Показать на модели» окна должности — роли менеджера, методолога или по функциональной
 * матрице), проверяется теми же карточками: ключи, которых нет в оргструктуре (404), — в
 * `missing` (убираются из адреса); при другой ошибке владелец остаётся, ошибка — в панели.
 */
function useOwner(
  tree: readonly ProcessNode[],
  options: readonly OwnerOption[],
  /** ключи должности из адреса */
  urlKeys: readonly string[],
  /** владелец, записанный текстом (выбор в списке) */
  text: string | null,
  /** перечень загружен: по неполному списку владельцев должность из адреса не проверяется */
  ready: boolean,
): {
  owner: OwnerView | null
  listed: OwnerOption | undefined
  linked: boolean
  missing: string[]
} {
  const listed = useMemo(() => {
    if (urlKeys.length > 0)
      return options.find(
        (o) => o.owner.kind === 'position' && urlKeys.some((key) => o.keys.includes(key)),
      )
    return text ? ownerOptionOf(options, { kind: 'text', text }) : undefined
  }, [options, urlKeys, text])
  const linked = ready && urlKeys.length > 0 && !listed
  const keys = useMemo(
    () =>
      listed?.owner.kind === 'position'
        ? [...new Set([...listed.keys, ...urlKeys])]
        : linked
          ? urlKeys
          : NO_KEYS,
    [listed, linked, urlKeys],
  )
  const cards = usePositionCards(keys)
  const missing = linked ? cards.missing : NO_KEYS
  const owner = useMemo<OwnerView | null>(() => {
    if (listed?.owner.kind === 'text')
      return {
        label: listed.label,
        position: false,
        groups: ownerProcesses(tree, listed.owner),
        error: null,
        fallback: null,
      }
    const groups = cards.processes ? positionProcessGroups(cards.processes) : null
    if (listed)
      return {
        label: listed.label,
        position: true,
        groups,
        error: cards.error,
        fallback: listed.owner,
      }
    if (!linked) return null
    if (groups)
      return { label: cards.positions[0].name, position: true, groups, error: null, fallback: null }
    // карточка не загрузилась, но должность не «не найдена»: подпись — название из ключа
    if (!cards.loading && cards.error && missing.length === 0)
      return {
        label: urlKeys[0].split('|').pop()?.trim() ?? '',
        position: true,
        groups: null,
        error: cards.error,
        fallback: null,
      }
    return null
  }, [tree, listed, linked, urlKeys, cards, missing])
  return { owner, listed, linked: linked && owner !== null, missing }
}

/** Элемент целиком внутри видимой области холста. */
function inside(el: Element, bounds: Element): boolean {
  const box = el.getBoundingClientRect()
  const area = bounds.getBoundingClientRect()
  return (
    box.left >= area.left &&
    box.right <= area.right &&
    box.top >= area.top &&
    box.bottom <= area.bottom
  )
}

/**
 * Узел, область нажатия стрелки на схеме или строка списка «Не связаны» (значение атрибута — номер
 * процесса или id стрелки).
 */
const findIn = <E extends HTMLElement | SVGElement = SVGElement>(
  root: Element | null,
  attr: string,
  value: string,
): E | null =>
  [...(root?.querySelectorAll<E>(`[${attr}]`) ?? [])].find(
    (el) => el.getAttribute(attr) === value,
  ) ?? null

/**
 * Разделы «Процессная модель» и «Матрица RACI» (спринт 63, ADR-49) — одна страница. Переход между
 * ними её пересоздаёт (`key`). Прежняя ссылка `/process-model?view=raci…` открывает матрицу до
 * запросов страницы и заменяет запись истории.
 */
export function ProcessModelPage({ section }: { section: ModelSection }) {
  const [params] = useSearchParams()
  const { path } = useContour()
  if (section === 'model' && params.get('view') === 'raci') {
    const search = writeModelUrl(params, readModelUrl(params, 'raci'), 'raci').toString()
    return <Navigate to={{ pathname: path('/raci'), search }} replace />
  }
  return <ModelPage key={section} section={section} />
}

/**
 * Раздел «Процессная модель» (спринт 36, ADR-26; анализ — спринт 37, ADR-27; схема по связям —
 * спринт 42, ADR-31): схема связанных процессов любого уровня со стрелками по связям, список «Не
 * связаны», ввод предшественников и последователей на схеме, подсветка, трассировка и боковая
 * панель узла, стрелки и владельца. В адресе — номера процессов и ключ должности владельца
 * (`urlState`); «Направление», подразделение, владелец текстом, названия связей и строка поиска
 * списка — только в состоянии страницы.
 */
function ModelPage({ section }: { section: ModelSection }) {
  const [params, setParams] = useSearchParams()
  const url = useMemo(() => readModelUrl(params, section), [params, section])
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState<Process | null>(null)
  const [pick, setPick] = useState<Pick | null>(null)
  const [scope, setScope] = useState<OwnerScope>('result')
  const [edgeId, setEdgeId] = useState<string | null>(null)
  /** владелец, панель которого закрыта (подсветка остаётся) */
  const [closedOwner, setClosedOwner] = useState<string | null>(null)
  /**
   * панель, открытая действием пользователя (`node:N`, `edge:id`, `owner`, `points`), и чем она
   * открыта
   */
  const [entry, setEntry] = useState<{ panel: string; how: PanelEntry } | null>(null)
  /**
   * раздел панели узла, на который перешли по «ещё N»; относится к этому узлу, сбрасывается выбором
   * другого узла и закрытием панели
   */
  const [focusSection, setFocusSection] = useState<{ number: string; section: IoSection } | null>(
    null,
  )
  /** панель «Контрольные точки» открыта (узел и стрелка закрывают её собой, как панель владельца) */
  const [pointsOpen, setPointsOpen] = useState(false)
  // переход со страницы «Справочники процессов» (`state.open`): окно открывается один раз
  const location = useLocation()
  const navigate = useNavigate()
  const openFromState = (location.state as { open?: string } | null)?.open
  const [dictionary, setDictionary] = useState(openFromState === 'points')
  /** панель «Сценарий» открыта (спринт 39); окно «Условия» открыто */
  const [scenarioOpen, setScenarioOpen] = useState(false)
  const [conditionsOpen, setConditionsOpen] = useState(openFromState === 'conditions')
  useEffect(() => {
    // состояние перехода снимается, чтобы окно не открывалось повторно при обновлении страницы
    if (openFromState === 'points' || openFromState === 'conditions')
      navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, state: null },
      )
  }, [openFromState, navigate, location.pathname, location.search])
  /**
   * «Сценарий», «Контрольные точки» или «Проверка модели» открыты поверх панели узла или стрелки:
   * выбор и трассировка остаются. Выбор узла или стрелки поднимает его панель, закрытие — открывает
   */
  const [toolOnTop, setToolOnTop] = useState(false)
  /** панель «Проверка модели» открыта (спринт 40); взаимоисключающая с панелями точек и сценария */
  const [checksOpen, setChecksOpen] = useState(false)
  /** открыта ссылкой «Проверка модели · N», а не из «Ещё»: туда вернётся фокус */
  const [checksByLink, setChecksByLink] = useState(false)
  const canEdit = useCanEdit()
  /** окно «Выгрузить PDF» (спринт 40): формат и состав — последний выбор на странице */
  const [pdfOpen, setPdfOpen] = useState(false)
  const [paper, setPaper] = useState<PaperFormat>('a3')
  const [pdfParts, setPdfParts] = useState<ModelPdfParts>({ sections: true, appendices: true })
  /** файл готовится, готов; ещё не просили или ошибка (о ней — уведомление) — null */
  const [pdfFile, setPdfFile] = useState<'busy' | 'ready' | null>(null)
  /** форма связи на схеме (спринт 42; спринт 43 — набор связи, `LinkForm`): процесс и направление */
  const [flowForm, setFlowForm] = useState<{ number: string; direction: FlowDirection } | null>(
    null,
  )
  /** «Передать…» выхода в панели узла (спринт 43): процесс и id выхода */
  const [transfer, setTransfer] = useState<{ number: string; outputId: number } | null>(null)
  /**
   * вкладка открываемой карточки: строка «Неиспользуемые выходы» «Проверки модели» — «Входы и
   * выходы» (спринт 43); другие способы открыть карточку — «Основное»
   */
  const [cardTab, setCardTab] = useState<'main' | 'stages' | 'flows'>('main')
  /** процесс, к которому схема сдвигается, когда он появится на ней (после сохранения связи) */
  const [revealing, setRevealing] = useState<{ number: string } | null>(null)
  const revealed = useRef<{ number: string } | null>(null)
  const canvas = useRef<PanZoomHandle>(null)
  const stage = useRef<HTMLDivElement>(null)
  /** режим «Во весь экран» (спринт 44): только состояние страницы, не адрес и не учётная запись */
  const [full, setFull] = useState(false)
  const restoreFocus = useRef(false)
  /** «Скрыть панель» (ADR-50): положение общее со страницей и всем сервисом */
  const { hidden: panelHidden, setHidden: setPanelHidden } = usePanelState()
  const head = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  /** карточка «Этапов и гейтов», с которой открыта панель процесса */
  const opener = useRef<HTMLElement | null>(null)
  const contour = useContour()
  const queryClient = useQueryClient()
  const { serviceName } = useServiceNames()
  const toast = useToast()

  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  // тот же ключ, что у вкладки «Входы и выходы» карточки: правка связи перечитывает и схему
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const data = useMemo(() => tree.data ?? [], [tree.data])
  const flows = useMemo(() => model.data?.flows ?? [], [model.data])
  // выходы процессов (спринт 43, ADR-33) — набор связи в форме «+ Предшественник / + Последователь»
  const outputs = useMemo(() => model.data?.outputs ?? [], [model.data])
  // контрольные точки (спринт 38, ADR-28): справочник и привязки — в том же ответе
  const points = useMemo(() => model.data?.control_points ?? [], [model.data])
  const links = useMemo(() => model.data?.process_points ?? [], [model.data])
  const lookup = useMemo(
    () => ({ points: pointsById(points), links: new Map(links.map((l) => [l.id, l])) }),
    [points, links],
  )
  const view = useTableColumns(VIEW_FIELDS_ID, SAVED_FIELDS)
  const prefs = useQuery(tablePreferencesQuery)
  // коды разреза сетки (спринт 60) к рисунку графа не относятся: их смена раскладку не пересчитывает
  const viewCodes = view.visible.map((f) => f.key).join()
  const fields = useMemo(() => {
    const on = new Set(viewCodes.split(','))
    return new Set(VIEW_FIELDS.map((f) => f.key).filter((key) => on.has(key)))
  }, [viewCodes])
  const graph = useMemo(
    () => buildModelGraph(data, flows, { points: { dictionary: points, links }, outputs }),
    [data, flows, points, links, outputs],
  )
  /**
   * выходы по процессам (спринт 43): панель процесса из списка «Не связаны», маркер «⚠ N» строк
   * списка и подсветка «Неиспользуемые выходы»
   */
  const processOutputs = useMemo(() => outputItems(outputs, flows), [outputs, flows])
  const unusedByNumber = useMemo(
    () => new Map([...processOutputs].map(([number, items]) => [number, unusedCount(items)])),
    [processOutputs],
  )
  const unused = useMemo(() => unusedNumbers(processOutputs), [processOutputs])
  // последний неиспользуемый выход передан или удалён — подсветка «Неиспользуемые выходы»
  // снимается сама: пустой набор приглушил бы всю схему, а группы «Проверки модели» с кнопкой
  // «Снять подсветку» уже нет
  if (pick?.kind === 'unused' && model.data !== undefined && unused.size === 0) setPick(null)
  const processes = useMemo(() => flatten(data), [data])
  const flowsById = useMemo(() => new Map(flows.map((f) => [f.id, f])), [flows])

  // ---------- сценарий (спринт 39, ADR-29): выбор из адреса, активность, «Скрыть неактивные» ----------
  const conditions = useMemo(() => sortedConditions(model.data?.conditions ?? []), [model.data])
  const conditionsById = useMemo(() => conditionLookup(conditions), [conditions])
  const scenarios = useMemo(
    () => [...(model.data?.scenarios ?? [])].sort((a, b) => a.sort - b.sort || a.id - b.id),
    [model.data],
  )
  const processConditions = useMemo(() => model.data?.process_conditions ?? [], [model.data])
  const ownConditions = useMemo(() => {
    const own = new Map<string, number[]>()
    for (const row of processConditions)
      if (!row.process_missing)
        own.set(row.process_number, [...(own.get(row.process_number) ?? []), ...row.value_ids])
    return own
  }, [processConditions])
  const applied = url.sc !== null ? (scenarios.find((s) => s.id === url.sc) ?? null) : null
  const selection = useMemo(
    () =>
      applied ? scenarioSelection(applied, conditionsById) : selectionOf(url.cond, conditionsById),
    [applied, url.cond, conditionsById],
  )
  const activity = useMemo(
    () =>
      scenarioActivity({ processes, flows, processConditions, lookup: conditionsById }, selection),
    [processes, flows, processConditions, conditionsById, selection],
  )
  // выбор последнего применённого сценария: сценарий удалён (у себя или другим пользователем) —
  // его выбор остаётся своим (`cond`), даже если обновление списка опередит переход адреса
  const lastApplied = useRef<{ id: number; cond: number[] } | null>(null)
  useEffect(() => {
    if (applied)
      lastApplied.current = { id: applied.id, cond: selectionIds(selection, conditionsById) }
  }, [applied, selection, conditionsById])
  const inStages = url.view === 'stages'
  /** «Матрица RACI» (спринт 61): неприменимых процессов в ней нет всегда, флажок к ней не относится */
  const inRaci = section === 'raci'
  const inGraph = !inStages && !inRaci
  const hiding = url.hide && selection.size > 0
  // «Скрыть неактивные» — граф без неактивных узлов и связей; активные узлы остаются, даже если все
  // их связи неактивны (ADR-29); иначе — тот же граф
  const shown = useMemo(
    () => (hiding ? hideInactive(graph, activity) : graph),
    [hiding, graph, activity],
  )
  const levelSc = useMemo(
    () => (selection.size > 0 ? levelScenario(shown, activity) : null),
    [selection, shown, activity],
  )
  const layout = useMemo(
    () => buildModelLayout(inGraph ? shown : NO_GRAPH, { fields }),
    [inGraph, shown, fields],
  )
  const layoutRef = useRef(layout)
  useEffect(() => {
    layoutRef.current = layout
  })

  const index = useMemo(() => new Map(processes.map((p) => [p.number, p])), [processes])
  const card = url.process ? (index.get(url.process) ?? null) : null
  const options = useMemo(() => highlightOptions(data), [data])

  // ---------- вид «Этапы и гейты» (спринт 58, ADR-47) ----------
  const phone = usePhoneLayout()
  // разрез и уровень (спринт 60, ADR-48): адрес главнее настройки учётной записи
  const saved = useMemo(() => savedGridView(new Set(viewCodes.split(','))), [viewCodes])
  /**
   * последние разрез, уровень, должность и гейт из адреса: где их нет (граф, другой
   * разрез), они ждут возврата; другой выбор — процесс, гейт или должность — их снимает
   */
  const [kept, setKept] = useState<{
    cut?: GridCut
    level?: StructureLevel
    pos?: string
    gate?: number
  }>({})
  const hasPositions = inRaci || url.cut === 'structure'
  const keep = {
    cut: url.cut ?? kept.cut,
    level: url.level ?? kept.level,
    pos: hasPositions || url.sel !== null || url.gate !== undefined ? url.pos : kept.pos,
    gate: inStages || url.sel !== null || url.pos !== undefined ? url.gate : kept.gate,
  }
  if (
    keep.cut !== kept.cut ||
    keep.level !== kept.level ||
    keep.pos !== kept.pos ||
    keep.gate !== kept.gate
  )
    setKept(keep)
  const cut = url.cut ?? kept.cut ?? saved.cut
  const level = url.level ?? kept.level ?? saved.level
  const byStructure = inStages && cut === 'structure'
  /** узлы, раскрытые и свёрнутые нажатием: только состояние страницы (их id — тексты должностей) */
  const [toggled, setToggled] = useState(NO_TOGGLED)
  /** показаны строки без ролей */
  const [emptyRows, setEmptyRows] = useState(false)
  /** показаны столбцы матрицы без ролей */
  const [emptyColumns, setEmptyColumns] = useState(false)
  const [raciFile, setRaciFile] = useState<RaciFile>(null)
  /** окно «Участники» матрицы */
  const [choosing, setChoosing] = useState(false)
  const structure = useQuery({
    queryKey: PMK.structure,
    queryFn: fetchProcessStructure,
    enabled: byStructure || inRaci,
  })
  const processRoles = useMemo(() => model.data?.process_roles ?? [], [model.data])
  const nodes = useMemo(
    () => (structure.data ? buildStructure(structure.data, processes, processRoles) : []),
    [structure.data, processes, processRoles],
  )
  // порядок строк — оргструктура: его отдаёт раздел «Владельцы процессов»
  const owners = useQuery({
    queryKey: PK.owners,
    queryFn: fetchProcessOwners,
    enabled: inStages && !byStructure,
  })
  const stagesById = useMemo(() => stageLookup(model.data?.stages ?? []), [model.data])
  const gridInput = useMemo(
    () => ({
      processes: hiding
        ? processes.filter((p) => !activity.inactiveProcesses.has(p.number))
        : processes,
      stages: model.data?.stages ?? [],
      gates: model.data?.gates ?? [],
      processStages: model.data?.process_stages ?? [],
      conditions: ownConditions,
      lookup: conditionsById,
    }),
    [processes, hiding, activity, model.data, ownConditions, conditionsById],
  )
  const structureGrid = useMemo(
    () =>
      byStructure
        ? buildStructureGrid({
            ...gridInput,
            nodes,
            processRoles,
            level,
            toggled,
            empty: emptyRows,
            inactive: activity.inactiveProcesses,
            concealed: hiding
              ? processes.filter((p) => activity.inactiveProcesses.has(p.number))
              : [],
          })
        : null,
    [
      byStructure,
      gridInput,
      nodes,
      processRoles,
      level,
      toggled,
      emptyRows,
      activity,
      hiding,
      processes,
    ],
  )
  /** участники матрицы: неизвестных узлов в расчёте нет ещё до того, как они уйдут из адреса */
  const participants = useMemo(
    () =>
      structure.data
        ? resolveParticipants(url.who ?? [], nodes)
        : { known: url.who ?? [], unknown: 0 },
    [structure.data, url.who, nodes],
  )
  const who = participants.known
  const allRows = who.length > 0 && url.all === true
  const rowsMode = url.rows ?? 'processes'
  // этап из адреса — только из справочника контура
  const stageChoice: StageChoice =
    url.stage === 'none' || (url.stage !== undefined && stagesById.has(url.stage))
      ? url.stage
      : null
  /** артефакты гейтов при выбранном сценарии: одни и те же — на гейте, карточке, в окне, панелях и матрице */
  const gateStates = useMemo(
    () =>
      new Map(
        (model.data?.gates ?? []).map((gate) => [
          gate.id,
          gateState(gate, {
            selection,
            lookup: conditionsById,
            index,
            inactive: activity.inactiveProcesses,
          }),
        ]),
      ),
    [model.data, selection, conditionsById, index, activity],
  )
  const matrix = useMemo(
    () =>
      inRaci && structure.data && model.data
        ? raciMatrix({
            nodes,
            processes,
            stages: model.data.stages,
            processStages: model.data.process_stages,
            level,
            inactive: activity.inactiveProcesses,
            showEmpty: emptyColumns,
            participants: who,
            allRows,
            rowsMode,
            stage: stageChoice,
            gates: model.data.gates,
            gateStates,
          })
        : null,
    [
      inRaci,
      structure.data,
      model.data,
      nodes,
      processes,
      level,
      activity,
      emptyColumns,
      who,
      allRows,
      rowsMode,
      stageChoice,
      gateStates,
    ],
  )
  /** процессы без исполнителя */
  const orphans = useMemo(
    () => new Set(withoutExecutor(processes, processRoles).map((p) => p.number)),
    [processes, processRoles],
  )
  const ownerGrid = useMemo(
    () =>
      inStages && !byStructure
        ? buildStageGrid({ ...gridInput, owners: owners.data?.rows ?? [] })
        : NO_GRID,
    [inStages, byStructure, gridInput, owners.data],
  )
  const grid: StageGridModel = structureGrid ?? ownerGrid
  /** в сетке нет процессов: строка «Без исполнителя» только со скрытыми — не в счёт */
  const bareGrid =
    grid.unstaged.length === 0 &&
    grid.rows.every((r) => r.key === NO_EXECUTOR_KEY && r.items.length === 0)

  /** Адрес: `process` — новой записью истории (работают «назад» и «вперёд»), остальное — заменой. */
  // Адрес обновляется с задержкой: второе изменение подряд («×», затем «Сбросить всё») строится по
  // первому, а не по прежнему адресу — иначе снятая настройка вернулась бы
  const latest = useRef(params)
  useEffect(() => {
    latest.current = params
  }, [params])
  const update = useCallback(
    (patch: Partial<ModelUrlState>, replace = true) => {
      const prev = latest.current
      latest.current = writeModelUrl(prev, { ...readModelUrl(prev, section), ...patch }, section)
      setParams(latest.current, { replace })
    },
    [setParams, section],
  )
  /**
   * Вид схемы закрепляется, как после сдвига мышью: выбор, подсветка и переключатели меняют
   * размер холста (панель справа) и схемы — без закрепления холст вернулся бы к исходному виду.
   */
  const hold = () => canvas.current?.hold()

  // ---------- выбор и подсветка ----------
  /** процессы списка «Не связаны» — по всем связям контура, без учёта сценария */
  const unlinked = useMemo(() => new Set(graph.unlinked.map((p) => p.number)), [graph])
  /** перечень и модель загружены: до ответа модели связей нет, и все процессы — «Не связаны» */
  const ready = tree.data !== undefined && !model.isLoading
  // `sel` из адреса — узел схемы или процесс списка «Не связаны»; до загрузки модели — не выбран
  const selNumber =
    ready &&
    url.sel !== null &&
    index.has(url.sel) &&
    (nodeOf(graph, url.sel) || unlinked.has(url.sel))
      ? url.sel
      : null
  // узел и стрелка — на показанной схеме: скрытый неактивный узел остаётся в адресе
  const selNode = selNumber ? (shown.nodes.find((n) => n.number === selNumber) ?? null) : null
  /** выбран процесс списка «Не связаны»: его панель — без входов, выходов и трассировки */
  const selUnlinked =
    selNumber &&
    !selNode &&
    unlinked.has(selNumber) &&
    // в сетке его карточка скрыта «Скрыть неактивные»; в графе он остаётся в списке
    !(inStages && hiding && activity.inactiveProcesses.has(selNumber))
      ? (index.get(selNumber) ?? null)
      : null
  /** контрольные точки по процессам — у панели и строк списка «Не связаны» */
  const processPoints = useMemo(() => pointItems(points, links), [points, links])
  const unlinkedNode = useMemo<ModelNode | null>(() => {
    if (!selUnlinked) return null
    const own = processOutputs.get(selUnlinked.number) ?? []
    return {
      number: selUnlinked.number,
      process: selUnlinked,
      tone: 'core',
      parent: null,
      inputs: [],
      outgoing: [],
      outputs: own,
      unusedOutputs: unusedCount(own),
      points: processPoints.get(selUnlinked.number) ?? [],
    }
  }, [selUnlinked, processPoints, processOutputs])
  /** узел боковой панели: выбранный узел схемы или процесс из списка «Не связаны» */
  const panelNode = selNode ?? unlinkedNode
  // «Назад» из графа в сетку: стрелки там нет — и её панели тоже
  const edge = edgeId && inGraph ? (shown.edges.find((e) => e.id === edgeId) ?? null) : null
  const tracing = url.trace !== null && selNode !== null

  const textOwner = pick?.kind === 'owner' && pick.value ? pick.value : null
  const { owner, listed, linked, missing } = useOwner(
    data,
    options.owners,
    url.owner,
    textOwner,
    ready,
  )
  // у должности нет процессов «Отвечает за результат» — подсвечиваются все её процессы
  const ownerScope = owner?.groups ? effectiveOwnerScope(owner.groups, scope) : scope
  // точка подсветки из адреса — пока справочник не загружен, известна только по id
  const cpPoint = url.cp !== null ? (lookup.points.get(url.cp) ?? null) : null
  const mode: HighlightMode = tracing
    ? 'trace'
    : url.owner.length > 0
      ? 'owner'
      : url.cp !== null
        ? 'point'
        : (pick?.kind ?? 'none')
  const value =
    mode === 'owner'
      ? listed
        ? String(options.owners.indexOf(listed))
        : linked
          ? LINKED_OWNER
          : ''
      : mode === 'point'
        ? url.cp !== null
          ? String(url.cp)
          : ''
        : mode === 'trace' || !pick
          ? ''
          : pick.value

  // ---------- фокус в «Этапах и гейтах» (спринт 59, ADR-47) ----------
  const urlGate = (model.data?.gates ?? []).find((g) => g.id === url.gate)
  /** этап, который завершает выбранный гейт */
  const gateStage = (urlGate && stagesById.get(urlGate.stage_id)) ?? null
  const selGate = gateStage && urlGate ? urlGate : null
  /** должность, выбранная в разрезе по структуре или в матрице */
  const selPosition = useMemo(
    () => (hasPositions && url.pos !== undefined ? positionByKey(nodes, url.pos) : null),
    [hasPositions, nodes, url.pos],
  )
  const intervals = useMemo(
    () =>
      new Map(
        (model.data?.process_stages ?? [])
          .filter((p) => !p.process_missing)
          .map((p) => [p.process_number, p.intervals]),
      ),
    [model.data],
  )
  /** процесс, выбранный в сетке; скрытый «Скрыть неактивные» остаётся только в адресе */
  const gridSelected = selNode || selUnlinked ? selNumber : null
  /** выбранный процесс с соседями по связям или источники обязательных артефактов гейта */
  const focused = useMemo(() => {
    if (!inStages) return null
    if (gridSelected)
      return new Set([
        gridSelected,
        ...shown.edges.flatMap((e) =>
          e.source === gridSelected ? [e.target] : e.target === gridSelected ? [e.source] : [],
        ),
      ])
    if (selGate) return gateStates.get(selGate.id)?.sources ?? null
    return selPosition ? new Set(selPosition.roles.keys()) : null
  }, [inStages, gridSelected, shown, selGate, gateStates, selPosition])

  const highlight = useMemo<Highlight | null>(() => {
    if (url.trace && selNumber && tracing)
      return { kind: 'trace', start: selNumber, direction: url.trace, depth: url.depth }
    if (owner) {
      if (owner.groups)
        return { kind: 'processes', numbers: ownerScopeNumbers(owner.groups, ownerScope) }
      // пока карточка должности загружается — по полю «Владелец» перечня
      return owner.fallback ? { kind: 'owner', owner: owner.fallback } : null
    }
    if (url.cp !== null)
      return { kind: 'point', id: url.cp, numbers: pointProcessNumbers(links, url.cp) }
    if (pick?.kind === 'unused') return { kind: 'unused', numbers: unused }
    if (pick && (pick.kind === 'direction' || pick.kind === 'unit') && pick.value)
      return { kind: pick.kind, value: pick.value }
    return null
  }, [tracing, url.trace, selNumber, url.depth, owner, ownerScope, url.cp, links, pick, unused])
  const active = useMemo(() => highlightOf(shown, highlight), [shown, highlight])
  // строки списка «Не связаны» — по владельцу и точке (узлы схемы — по своему процессу)
  const unlinkedLit = useMemo(
    () => unlinkedHighlight(graph.unlinked, highlight),
    [graph.unlinked, highlight],
  )
  /** подсветка в «Этапах и гейтах»: трассировка идёт по связям и здесь не действует */
  const gridLit = useMemo(
    () =>
      highlight && highlight.kind !== 'trace'
        ? new Set(processes.filter((p) => matches(p, highlight)).map((p) => p.number))
        : null,
    [processes, highlight],
  )
  /** Подсветка словами — метка строки состояния и колонтитул PDF. */
  const highlightInfo = (): HighlightInfo | null => {
    if (!highlight) return null
    if (highlight.kind === 'trace' && !inGraph) return null
    if (highlight.kind === 'trace' && selNode && url.trace)
      return {
        kind: 'trace',
        code: displayCode(selNode.process),
        direction: url.trace,
        depth: url.depth,
      }
    if (owner) return { kind: 'owner', label: owner.label, scope: ownerScope }
    if (highlight.kind === 'point') return cpPoint ? { kind: 'point', label: cpPoint.name } : null
    if (highlight.kind === 'unused') return { kind: 'unused' }
    if (highlight.kind !== 'direction' && highlight.kind !== 'unit') return null
    const list = highlight.kind === 'direction' ? options.directions : options.units
    return {
      kind: highlight.kind,
      label: list.find((o) => o.value === highlight.value)?.label ?? highlight.value,
    }
  }

  // ---------- адрес: недопустимые значения убираются, когда данные загружены ----------
  // `focus` прежних версий (уровень декомпозиции) убирается сразу: схема одна (ADR-31)
  const dropFocus = params.has('focus')
  const dropProcess =
    tree.data !== undefined && !tree.isFetching && url.process !== null && !index.has(url.process)
  const dropSel = ready && url.sel !== null && selNumber === null
  // трассировка — только от узла схемы
  const dropTrace =
    ready && url.trace !== null && selNumber !== null && nodeOf(graph, selNumber) === null
  // владелец из адреса — только существующая должность: ключи с ответом 404 убираются
  const dropKeys = missing.join('\n')
  // точка из адреса — только из справочника контура
  const dropCp = model.data !== undefined && url.cp !== null && cpPoint === null
  // сценарий из адреса — только из списка контура; свой выбор — только значения справочника,
  // по одному на условие (первое)
  const dropSc = model.data !== undefined && url.sc !== null && applied === null
  const dropStage = model.data !== undefined && url.stage !== undefined && url.stage !== stageChoice
  const dropGate = model.data !== undefined && url.gate !== undefined && selGate === null
  // должность из адреса — только из последней оргструктуры контура
  const dropPos =
    structure.data !== undefined && ready && url.pos !== undefined && selPosition === null
  // разрез взят из настройки — он же в адресе: ссылка откроет коллеге тот же вид
  // (настройки ещё не пришли — ждём: разрез по умолчанию не должен их опередить)
  const putCut = inStages && url.cut === undefined && !prefs.isPending
  // уровень матрицы — тоже в адресе
  const putLevel = inRaci && url.level === undefined && !prefs.isPending
  const condIds = selectionIds(selectionOf(url.cond, conditionsById), conditionsById).join(',')
  const fixCond = model.data !== undefined && condIds !== url.cond.join(',')
  useEffect(() => {
    const drop = [
      dropFocus,
      dropProcess,
      dropSel,
      dropTrace,
      dropKeys,
      dropCp,
      dropSc,
      fixCond,
      dropGate,
      dropStage,
      dropPos,
      putCut,
      putLevel,
    ]
    if (!drop.some(Boolean)) return
    const gone = dropKeys.split('\n')
    update({
      ...(dropProcess ? { process: null } : {}),
      ...(dropSel || dropTrace ? { trace: null } : {}),
      ...(dropSel ? { sel: null } : {}),
      ...(dropKeys ? { owner: url.owner.filter((key) => !gone.includes(key)) } : {}),
      ...(dropCp ? { cp: null } : {}),
      ...(dropGate ? { gate: undefined } : {}),
      ...(dropStage ? { stage: undefined } : {}),
      ...(dropPos ? { pos: undefined } : {}),
      ...(putCut ? { cut, level } : {}),
      ...(putLevel ? { level } : {}),
      ...(dropSc
        ? {
            sc: null,
            cond: lastApplied.current?.id === url.sc ? lastApplied.current.cond : [],
          }
        : {}),
      ...(fixCond ? { cond: condIds ? condIds.split(',').map(Number) : [] } : {}),
    })
  }, [
    dropFocus,
    dropProcess,
    dropSel,
    dropTrace,
    dropKeys,
    dropCp,
    dropGate,
    dropStage,
    dropPos,
    putCut,
    putLevel,
    cut,
    level,
    dropSc,
    fixCond,
    condIds,
    url.sc,
    url.owner,
    update,
  ])

  // участники из адреса — только узлы последней оргструктуры, в основном виде и без повторов
  const urlWho = (url.who ?? []).join('\n')
  const lost = participants.unknown
  const told = useRef('')
  useEffect(() => {
    // об одном и том же адресе — один раз: он обновляется с задержкой
    if (who.join('\n') === urlWho) {
      told.current = ''
      return
    }
    if (told.current === urlWho) return
    told.current = urlWho
    update({ who })
    if (lost > 0) toast.show(`Не найдено участников: ${lost}`)
  }, [who, urlWho, lost, update, toast])

  /** Фокус — в боковой панели: её замена другой панелью переносит фокус на новый заголовок. */
  const inPanel = () =>
    stage.current?.querySelector('[role="complementary"]')?.contains(document.activeElement) ??
    false
  /** Панель скрыта: вместо её кнопок фокус получает «Показать панель». */
  const focusShowPanel = () => focusPanelToggle(full ? layerRef.current : document)
  /** Кнопка панели на панели инструментов; во весь экран панели нет — фокус на «Выйти». */
  const focusToolbar = (selector: string) => {
    if (panelHidden) return focusShowPanel()
    const target =
      toolbar.current?.querySelector<HTMLElement>(selector) ??
      layerRef.current?.querySelector<HTMLElement>('[data-full-exit]')
    target?.focus()
  }
  /** Панель «Контрольные точки», «Проверка модели», «Сценарий» или владельца — одна из них. */
  const openPanel = (name: 'points' | 'checks' | 'scenario' | 'owner') => {
    hold()
    // раздел «ещё N» уже показан: вернувшаяся панель узла фокус на него не переносит
    setFocusSection(null)
    setToolOnTop(name !== 'owner')
    setEntry({ panel: name, how: 'keyboard' })
    setPointsOpen(name === 'points')
    setChecksOpen(name === 'checks')
    setScenarioOpen(name === 'scenario')
  }
  const entryOf = (keyboard: boolean): PanelEntry => (keyboard ? 'keyboard' : 'pointer')
  const selectNode = (number: string, keyboard = inPanel(), extra: Partial<ModelUrlState> = {}) => {
    hold()
    setEdgeId(null)
    // панель этого узла уже открыта: с клавиатуры — перейти в неё
    if (keyboard && panelNode?.number === number && !edge && !toolOnTop)
      stage.current?.querySelector<HTMLElement>('[role="complementary"] h3')?.focus()
    setEntry({ panel: `node:${number}`, how: entryOf(keyboard) })
    setFocusSection(null)
    setToolOnTop(false)
    // с карточкой (`process`) — новой записью истории, как `openCard`
    update({ sel: number, gate: undefined, ...extra }, extra.process === undefined)
  }
  /** Панель выбранного закрыта собой «Сценарием», точками или проверкой: нажатие её поднимает. */
  const covered = toolOnTop && ((!inRaci && pointsOpen) || checksOpen || scenarioOpen)
  /** Гейт сетки: паспорт и процессы-источники; повторное нажатие снимает выбор. */
  const selectGate = (id: number, keyboard: boolean) => {
    if (selGate?.id === id && !covered) return clearSelection()
    hold()
    setEdgeId(null)
    setEntry({ panel: `gate:${id}`, how: entryOf(keyboard) })
    setFocusSection(null)
    setToolOnTop(false)
    update({ gate: id, sel: null, trace: null })
  }
  /** Должность дерева: паспорт и её процессы; повторное нажатие снимает выбор. */
  const selectPosition = (key: string, keyboard: boolean, element: HTMLElement) => {
    opener.current = element
    if (selPosition?.key === key && !covered) return clearSelection()
    hold()
    setEdgeId(null)
    setEntry({ panel: `position:${key}`, how: entryOf(keyboard) })
    setFocusSection(null)
    setToolOnTop(false)
    update({ pos: key, sel: null, trace: null, gate: undefined })
  }
  const bareNote = who.length > 0 ? NO_PARTICIPANT_ROLES : NO_COLUMNS
  /** строки по этапам, а этапов в справочнике нет */
  const noStages = rowsMode !== 'processes' && model.data !== undefined && stagesById.size === 0
  /** в сценарии действует хотя бы один процесс — на любом этапе */
  const someActive = processes.some(
    (p) => p.number.includes('.') && !activity.inactiveProcesses.has(p.number),
  )
  /** в матрице есть хотя бы одна строка */
  const hasRows =
    matrix !== null && !noStages && (matrix.rows.length > 0 || matrix.groups.length > 0)
  /** выбран этап, а применимых процессов на нём нет: гейт этапа при этом может быть показан */
  const stageNote =
    matrix && stageChoice !== null && matrix.rows.length === 0 && matrix.hiddenRows === 0
      ? stageChoice === 'none'
        ? 'Процессов без этапа нет'
        : 'На этом этапе нет процессов'
      : null
  /** пояснение над таблицей — то же, что в файле Excel */
  const tableNote = stageNote ?? (matrix?.columns.length === 0 ? bareNote : null)
  /** Уровень — один на сетку и матрицу; раскрытое вручную сбрасывается. */
  const saveLevel = (next: StructureLevel) => {
    setToggled(NO_TOGGLED)
    view.setVisible('direction', next === 'direction')
    view.setVisible('position', next === 'position')
  }
  /** Разрез и уровень: в адрес и в учётную запись — кодами. */
  const setGridView = (nextCut: GridCut, nextLevel: StructureLevel) => {
    view.setVisible('structure', nextCut === 'structure')
    saveLevel(nextLevel)
    update({ cut: nextCut, level: nextLevel })
  }
  const selectEdge = (id: string, keyboard: boolean) => {
    hold()
    setEntry({ panel: `edge:${id}`, how: entryOf(keyboard) })
    setEdgeId(id)
    setToolOnTop(false)
  }
  const clearSelection = () => {
    hold()
    setEdgeId(null)
    setFocusSection(null)
    if (url.sel || url.gate !== undefined || url.pos !== undefined)
      update({ sel: null, trace: null, gate: undefined, pos: undefined })
  }
  const levelTab = () =>
    panelHidden
      ? { focus: focusShowPanel }
      : toolbar.current?.querySelector<HTMLElement>(
          '[aria-label="Раскрыть до"] [aria-selected="true"]',
        )
  /**
   * Закрытие панели возвращает фокус на узел, строку списка или стрелку, с которых она открыта;
   * список «Не связаны» свёрнут — на его заголовок.
   */
  const closeNode = (number: string) => {
    // у повторов процесса карточек несколько — та, с которой панель открыта
    ;(
      (opener.current?.isConnected &&
      [opener.current.dataset.process, opener.current.dataset.source].includes(number)
        ? opener.current
        : null) ??
      findIn(stage.current, 'data-process', number) ??
      // в матрице процесса нет, но есть документ, который он готовит
      findIn<HTMLElement>(stage.current, 'data-source', number) ??
      findIn<HTMLElement>(stage.current, 'data-unlinked', number) ??
      (unlinked.has(number)
        ? stage.current?.querySelector<HTMLElement>('[data-unlinked-toggle]')
        : null) ??
      // полоса «Без этапа» свёрнута
      stage.current?.querySelector<HTMLElement>('[data-unstaged-toggle]') ??
      // в матрице процесса нет: не действует в сценарии или не найден поиском
      (inRaci ? levelTab() : null)
    )?.focus()
    clearSelection()
  }
  const closeGate = (id: number) => {
    // в матрице гейта может не быть: скрыт участниками или выбран другой этап
    ;(
      findIn<HTMLElement>(stage.current, 'data-gate', String(id)) ?? (inRaci ? levelTab() : null)
    )?.focus()
    clearSelection()
  }
  const closePosition = (key: string) => {
    // нажатая строка (на телефоне должность стоит в нескольких этапах); узел, в который она
    // свёрнута; строки нет — «Раскрыть до»
    ;(
      (opener.current?.isConnected && opener.current.dataset.position === key
        ? opener.current
        : null) ??
      findIn<HTMLElement>(stage.current, 'data-position', key) ??
      stage.current?.querySelector<HTMLElement>('[data-holds]') ??
      levelTab()
    )?.focus()
    clearSelection()
  }
  /** «Снять выбор» сетки — как «×» и Esc панели: фокус — на карточку или гейт */
  const closeSelection = () => {
    if (panelNode) closeNode(panelNode.number)
    else if (selGate) closeGate(selGate.id)
    else if (selPosition) closePosition(selPosition.key!)
  }
  /** Карточка сетки, строка, буква или документ матрицы; повторное нажатие снимает выбор */
  const pressProcess = (number: string, keyboard: boolean, element: HTMLElement) => {
    // источник документа — группа процессов: паспорта у неё нет, открывается карточка
    if (inRaci && !number.includes('.')) return openCard(number)
    opener.current = element
    if (gridSelected === number && !covered) clearSelection()
    else selectNode(number, keyboard)
  }
  /** «К паспорту»: панель под сеткой — прокрутить к ней, фокус — на заголовок */
  const goToPanel = () => {
    flushSync(() => setToolOnTop(false))
    const el = stage.current?.querySelector('[role="complementary"]')
    el?.scrollIntoView?.({ block: 'start' })
    el?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true })
  }
  const closeEdge = (id: string) => {
    findIn(stage.current, 'data-edge-hit', id)?.focus()
    hold()
    setEdgeId(null)
  }
  const openCard = (number: string | null, tab: 'main' | 'stages' = 'main') => {
    setCardTab(tab)
    update({ process: number }, false)
  }
  const exportRaci = async () => {
    setRaciFile('busy')
    try {
      await downloadRaci({
        level,
        scenarioId: applied?.id ?? null,
        valueIds: selectionIds(selection, conditionsById),
        showEmpty: emptyColumns,
        who,
        allRows,
        rows: rowsMode,
        stage: stageChoice,
      })
      setRaciFile('ready')
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null
      // удалённое уходит из списка и адреса раньше, чем кнопка снова доступна: повтор — без него
      if (status === 404) await queryClient.invalidateQueries({ queryKey: PMK.model })
      setRaciFile(null)
      const fresh = queryClient.getQueryData<Awaited<ReturnType<typeof fetchProcessModel>>>(
        PMK.model,
      )
      const stageGone =
        typeof stageChoice === 'number' && !fresh?.stages.some((s) => s.id === stageChoice)
      toast.show(
        status === 404 && stageGone
          ? 'Этап удалён. Проверьте выбор и повторите выгрузку'
          : status === 404
            ? applied
              ? 'Сценарий удалён. Его условия остались выбранными — проверьте их и повторите выгрузку'
              : 'Одно из условий удалено. Проверьте выбор и повторите выгрузку'
            : status === 0
              ? errorText(e)
              : 'Не удалось сформировать файл. Попробуйте ещё раз.',
      )
    }
  }
  /** «Скрыть неактивные» снимается, чтобы показать неактивный процесс, — с сообщением. */
  const revealInactive = () => {
    toast.show('Процесс неактивен в выбранном сценарии — «Скрыть неактивные» выключено')
    return { hide: false }
  }
  /**
   * Процесс из списка панели или «Проверки модели»: его узел или строка списка «Не связаны». Узел
   * скрыт «Скрыть неактивные» — флажок снимается, узел выбирается (одинаково для всех панелей).
   * `extra` — изменения адреса вместе с выбором (карточка процесса).
   */
  const showProcess = (
    number: string,
    extra: Partial<ModelUrlState> = {},
    keyboard = inPanel(),
  ) => {
    if (nodeOf(shown, number)) return selectNode(number, keyboard, extra)
    // не на показанной схеме, но узел всей схемы — скрыт как неактивный; в сетке скрыт и процесс без
    // связей, в графе он остаётся в списке «Не связаны»
    if (
      hiding &&
      activity.inactiveProcesses.has(number) &&
      (nodeOf(graph, number) || (inStages && unlinked.has(number)))
    )
      return selectNode(number, keyboard, { ...revealInactive(), ...extra })
    if (unlinked.has(number)) selectNode(number, keyboard, extra)
  }
  /** Строка «Проверки модели»; `tab` — открыть и карточку процесса на этой вкладке (спринт 43). */
  const showCheck = (number: string, tab?: 'main' | 'stages' | 'flows') => {
    if (!tab) return showProcess(number)
    // тип процессов (владельца нет в оргструктуре) узла не имеет — открывается только карточка
    if (levelOf(index.get(number)!) === 0) return openCard(number)
    setCardTab(tab)
    showProcess(number, { process: number })
  }
  /**
   * Подсветка «Неиспользуемые выходы» (спринт 43): из «Проверки модели»; маркером «⚠ N» узла — и
   * выбор узла. Подсветка одна: трассировка, владелец и точка снимаются.
   */
  const highlightUnused = (number: string | null) => {
    hold()
    setClosedOwner(null)
    setPick({ kind: 'unused', value: '' })
    const patch: Partial<ModelUrlState> = { trace: null, owner: [], cp: null }
    if (number) selectNode(number, false, patch)
    else update(patch)
  }
  const unusedLit = highlight?.kind === 'unused'
  /** Связь сохранена в форме на схеме: процесс выбран и показан, когда появится на схеме. */
  const flowSaved = (number: string) => {
    hold()
    setEdgeId(null)
    update({ sel: number })
    setRevealing({ number })
  }

  const setMode = (next: HighlightMode) => {
    if (next === 'trace') return
    hold()
    setClosedOwner(null)
    setPick(next === 'none' ? null : { kind: next, value: '' })
    update({ trace: null, owner: [], cp: null })
  }
  const setValue = (next: string) => {
    // должность из ссылки — уже текущее значение
    if (next === LINKED_OWNER) return
    hold()
    if (mode === 'owner') {
      // «Не выбрано» — пустая строка: Number('') — это 0, а не «нет строки»
      const chosen = next === '' ? null : (options.owners[Number(next)]?.owner ?? null)
      setClosedOwner(null)
      setPick({ kind: 'owner', value: chosen?.kind === 'text' ? chosen.text : '' })
      update({ trace: null, owner: ownerKeysOf(chosen), cp: null })
    } else if (mode === 'point') {
      highlightPoint(next === '' ? null : Number(next))
    } else if (mode === 'direction' || mode === 'unit') {
      setPick({ kind: mode, value: next })
      update({ trace: null, cp: null })
    }
  }
  /** Подсветка по контрольной точке (список «Контрольная точка», панель точек); null — снять. */
  const highlightPoint = (id: number | null) => {
    hold()
    setPick(id === null ? null : { kind: 'point', value: '' })
    update({ trace: null, owner: [], cp: id })
  }
  // «×» и «Сбросить всё» исчезают вместе с меткой: фокус переходит на кнопку её настройки
  const reset = () => {
    hold()
    focusToolbar('[data-highlight-toggle]')
    setClosedOwner(null)
    setPick(null)
    update({ trace: null, owner: [], cp: null })
  }
  /**
   * «Сбросить всё»: подсветка и сценарий — одним обновлением адреса; выбор, поиск и вид остаются. В
   * «Этапах и гейтах» снимается и выбор: процесс или гейт приглушает остальную сетку.
   */
  const resetAll = () => {
    // и то, что ждёт возврата в свой вид: гейт сетки, должность
    setKept(({ cut, level }) => ({ cut, level }))
    if (inRaci) {
      // подсветки и «Скрыть неактивные» в матрице нет
      focusToolbar('[data-scenario-panel]')
      return update({
        sc: null,
        cond: [],
        sel: null,
        trace: null,
        pos: undefined,
        who: undefined,
        all: undefined,
        stage: undefined,
        gate: undefined,
      })
    }
    hold()
    focusToolbar('[data-highlight-toggle]')
    setClosedOwner(null)
    setPick(null)
    update({
      trace: null,
      depth: 'all',
      owner: [],
      cp: null,
      sc: null,
      cond: [],
      hide: false,
      ...(inStages ? { sel: null, gate: undefined, pos: undefined } : {}),
    })
  }
  const setTrace = (next: TraceOptions | null) => {
    hold()
    if (!next) return update({ trace: null })
    // подсветка одна: трассировка заменяет выбор в списках
    setPick(null)
    update({ trace: next.direction, depth: next.depth, owner: [], cp: null })
  }
  // ---------- сценарий ----------
  /** Сохранённый сценарий: в адрес — его id, свой выбор убирается. */
  const applyScenario = (id: number) => {
    hold()
    update({ sc: id, cond: [] })
  }
  /** Значение условия (null — «Любое»): выбор становится своим (`cond`). */
  const chooseValue = (conditionId: number, valueId: number | null) => {
    hold()
    const next = new Map(selection)
    if (valueId === null) next.delete(conditionId)
    else next.set(conditionId, valueId)
    update({ sc: null, cond: selectionIds(next, conditionsById) })
  }
  const detachScenario = () => update({ sc: null, cond: selectionIds(selection, conditionsById) })
  const setHide = (on: boolean) => {
    hold()
    update({ hide: on })
  }
  const resetScenario = () => {
    hold()
    update({ sc: null, cond: [], hide: false })
  }
  /** Сценарий словами — колонтитул PDF. */
  const scenarioInfo: ScenarioInfo | null = applied
    ? { kind: 'saved', name: applied.name, hidden: hiding }
    : selection.size > 0
      ? {
          kind: 'own',
          pairs: selectionText(selection, conditionsById) ?? '',
          hidden: hiding,
        }
      : null
  /** Метки строки состояния: по одной на включённую настройку, «×» снимает только её. */
  // владелец — и без подсветки (карточка должности не загрузилась): он в адресе, панель открыта
  const highlighted: HighlightInfo | null =
    owner && !tracing ? { kind: 'owner', label: owner.label, scope: ownerScope } : highlightInfo()
  /** Что включено — по метке на каждое; вместе с поиском — число в строке скрытой панели (ADR-50). */
  const on = {
    highlight: highlighted !== null,
    participants: who.length > 0,
    stage: stageChoice !== null,
    scenario: selection.size > 0 || applied !== null,
    hide: hiding,
  }
  const activeFilters = Object.values(on).filter(Boolean).length + Number(query.trim() !== '')
  const chips: ModelChip[] = [
    ...(highlighted
      ? [
          {
            id: 'highlight',
            text: highlightChipText(highlighted),
            onRemove: reset,
            onOpen:
              highlighted.kind === 'owner'
                ? () => {
                    // снимает выбор и открывает панель владельца с фокусом на заголовке
                    clearSelection()
                    openPanel('owner')
                    setClosedOwner(null)
                  }
                : undefined,
          },
        ]
      : []),
    ...(on.participants
      ? [
          {
            id: 'participants',
            text: `Участники: ${who.length}`,
            onRemove: () => {
              focusToolbar('[data-participants]')
              update({ who: undefined, all: undefined })
            },
          },
        ]
      : []),
    ...(stageChoice !== null
      ? [
          {
            id: 'stage',
            text:
              stageChoice === 'none'
                ? WITHOUT_STAGE
                : stageTitle(stagesById.get(stageChoice) ?? null),
            onRemove: () => {
              focusToolbar('[data-stage-select]')
              update({ stage: undefined })
            },
          },
        ]
      : []),
    ...(on.scenario
      ? [
          {
            id: 'scenario',
            text: applied
              ? `Сценарий: ${applied.name}`
              : `Сценарий: свой выбор, условий: ${selection.size}`,
            onRemove: () => {
              focusToolbar('[data-scenario-panel]')
              hold()
              update({ sc: null, cond: [] })
            },
          },
        ]
      : []),
    // без выбранных условий ничего не скрыто — метки нет
    ...(on.hide
      ? [
          {
            id: 'hide',
            text: 'Неактивные скрыты',
            onRemove: () => {
              focusToolbar('[data-scenario-panel]')
              setHide(false)
            },
          },
        ]
      : []),
  ]
  const nodeScenario: NodeScenario | null =
    panelNode && conditions.length > 0
      ? {
          groups: conditionGroups(ownConditions.get(panelNode.number) ?? [], conditionsById),
          selected: selection.size > 0,
          inactive: activity.inactiveProcesses.has(panelNode.number),
          failing: (activity.failing.get(panelNode.number) ?? []).map(
            (id) => conditionsById.conditions.get(id)?.name ?? '',
          ),
          subprocesses: levelSc?.subprocesses.get(panelNode.number) ?? null,
        }
      : null

  const setField = (key: ViewFieldKey, on: boolean) => {
    hold()
    view.setVisible(key, on)
  }
  const showAll = () => {
    hold()
    for (const field of VIEW_TOGGLES) view.setVisible(field.key, true)
  }

  // ---------- проверка модели (спринт 40, ADR-30): по данным контура, без сценария и подсветки ----------
  // считается сразу: число замечаний — в ссылке панели настроек
  const checks = useMemo(
    () =>
      ready && model.data
        ? modelChecks({
            tree: data,
            flows,
            outputs,
            points,
            links,
            stages: model.data.stages,
            gates: model.data.gates,
            processStages: model.data.process_stages,
            processRoles: model.data.process_roles,
            ownersMissing: model.data.owners_missing,
          })
        : null,
    [ready, data, flows, outputs, points, links, model.data],
  )

  const legendScenario = { conditions: conditions.length > 0, selected: selection.size > 0 }
  const exportPdf = async (format: PaperFormat, parts: ModelPdfParts) => {
    setPdfOpen(false)
    setPaper(format)
    setPdfParts(parts)
    setPdfFile('busy')
    try {
      // PDF-генератор — отдельный чанк: не попадает в основной бандл
      const { exportModelPdf } = await import('./pdf/exportModelPdf')
      const logoSrc = await resolveLogoSrc(queryClient, contour.code)
      await exportModelPdf({
        graph: shown,
        layout,
        active,
        highlight: highlightInfo(),
        scenario: levelSc,
        scenarioInfo,
        legendScenario,
        contour: contour.name,
        paper: format,
        logoSrc,
        creator: serviceName,
        parts,
        // приложения — вся модель и сценарий, как на экране
        appendix: {
          processes: index,
          flows,
          outputs,
          points,
          links,
          conditions: conditionsById,
          activity: selection.size > 0 ? activity : null,
          hide: hiding,
        },
      })
      setPdfFile('ready')
    } catch {
      setPdfFile(null)
      toast.show(PDF_ERROR)
    }
  }
  /** Вид строк матрицы — в шапке PDF теми же словами, что в Excel. */
  const rowsText = (): string => {
    if (rowsMode === 'processes') return ''
    const mode = ROWS_MODES.find((m) => m.id === rowsMode)!.label.toLowerCase()
    const own = typeof stageChoice === 'number' ? stagesById.get(stageChoice) : undefined
    const one = own ? `${own.number} · ${own.name}` : stageChoice === 'none' ? 'без этапа' : null
    return ` · Строки: ${mode}${one === null ? '' : ` · Этап: ${one}`}`
  }
  /** PDF сетки или матрицы (спринт 62): весь вид — из расчётов, поиск и выбор на файл не влияют. */
  const exportView = async (format: PaperFormat) => {
    setPdfOpen(false)
    setPaper(format)
    setPdfFile('busy')
    try {
      const { exportGridPdf, exportRaciPdf } = await import('./pdf/exportViewPdf')
      const levelText = STRUCTURE_LEVELS.find((l) => l.id === level)!.label
      const highlightNote = highlightText(highlightInfo())
      const scenarioNote = scenarioText(scenarioInfo) ?? 'Сценарий не выбран'
      const base = {
        contour: contour.name,
        organization: contour.orgName,
        paper: format,
        logoSrc: await resolveLogoSrc(queryClient, contour.code),
        creator: serviceName,
      }
      if (inRaci)
        await exportRaciPdf({
          ...base,
          matrix: matrix!,
          notes: [
            `Столбцы: ${levelText}${rowsText()}${who.length === 0 ? '' : ` · Участники: ${who.length} · ${allRows ? 'все процессы' : hiddenText(matrix!, rowsMode)}`}${emptyColumns ? ' · с пустыми столбцами' : matrix!.emptyColumns > 0 ? ` · Скрыто пустых столбцов: ${matrix!.emptyColumns}` : ''}`,
            [...activity.inactiveProcesses].some((number) => number.includes('.'))
              ? `${scenarioNote} · недействующие процессы не показаны`
              : scenarioNote,
            ...(tableNote ? [tableNote] : []),
          ],
        })
      else
        await exportGridPdf({
          ...base,
          model: grid,
          structure: byStructure,
          // по структуре линии есть только у выбранного процесса, а выбор на файл не влияет
          edges: byStructure ? [] : shown.edges,
          flows,
          lookup: conditionsById,
          gates: gateStates,
          inactive: activity.inactiveProcesses,
          look: {
            inactive: activity.inactiveProcesses,
            inactiveEdges: levelSc?.inactiveEdges ?? null,
            lit: gridLit,
            litEdges: gridLit ? (active?.edges ?? null) : null,
          },
          notes: [
            byStructure
              ? `Строки: по структуре, раскрыто до: ${levelText}${toggled.size > 0 ? ' · часть строк раскрыта или свёрнута вручную' : ''}${emptyRows ? ' · со строками без ролей' : ''}`
              : 'Строки: по владельцам',
            scenarioNote,
            ...(highlightNote ? [highlightNote] : []),
          ],
        })
      setPdfFile('ready')
    } catch {
      setPdfFile(null)
      toast.show(PDF_ERROR)
    }
  }

  // поиск по номеру, коду карты и названию: совпавший процесс подсвечивает свой узел; совпавшие
  // процессы списка «Не связаны» — только числом в строке состояния
  const { matched, matchedUnlinked } = useMemo(() => {
    const q = norm(query.trim())
    if (!q) return { matched: null, matchedUnlinked: 0 }
    const out = new Set<string>()
    let inList = 0
    for (const p of processes) {
      if (![p.number, p.map_code, p.name].some((field) => norm(field).includes(q))) continue
      const node = nodeOf(shown, p.number)
      if (node) out.add(node)
      else if (unlinked.has(p.number)) inList += 1
    }
    return { matched: out, matchedUnlinked: inList }
  }, [processes, query, shown, unlinked])
  const first = matched ? layout.nodes.find((n) => matched.has(n.number)) : undefined
  const firstX = first ? first.x + first.w / 2 : null
  const firstY = first ? first.y + first.h / 2 : null
  useEffect(() => {
    if (firstX !== null && firstY !== null) canvas.current?.panTo(firstX, firstY)
  }, [firstX, firstY, inStages])

  // узел получил фокус с клавиатуры за краем холста — показать его (нажатие мышью схему не
  // двигает: иначе узел ушёл бы из-под курсора до отпускания кнопки)
  const reveal = (event: FocusEvent<HTMLDivElement>) => {
    const el = event.target.closest('[data-process]')
    const node = el && layout.nodes.find((n) => n.number === el.getAttribute('data-process'))
    if (!el || !node || !el.matches(':focus-visible')) return
    if (!inside(el, event.currentTarget))
      canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
  }
  // выбранный узел (нажатие, Enter, строка панели, ссылка) не целиком на холсте — показать его
  // по тому же правилу. Проверка — после открытия панели (холст стал уже) и через два кадра:
  // к этому времени холст применил исходный вид. Остальное вид не двигает.
  useEffect(() => {
    if (!ready || selNumber === null) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const el = findIn(stage.current, 'data-process', selNumber)
        const node = layoutRef.current.nodes.find((n) => n.number === selNumber)
        if (!el?.ownerSVGElement || !node || inside(el, el.ownerSVGElement)) return
        canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [ready, selNumber, inStages])
  // процесс со связью, сохранённой на схеме, — в центр холста, когда он стал узлом (раскладка
  // могла переставить узлы)
  useEffect(() => {
    if (!revealing || revealed.current === revealing) return
    // запрос отработан, даже если процесс так и не стал узлом: более поздняя раскладка (другой
    // сценарий, «Скрыть неактивные») схему уже не сдвигает
    revealed.current = revealing
    const node = layout.nodes.find((n) => n.number === revealing.number)
    if (!node) return
    canvas.current?.panTo(node.x + node.w / 2, node.y + node.h / 2)
  }, [revealing, layout])
  /** Нажатие на пустое место холста снимает выбор (после перетаскивания нажатия нет). */
  const clickCanvas = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element
    if (target.closest('[data-process], [data-edge-hit], [data-floating]')) return
    if (edge || selNumber) clearSelection()
  }

  const loading =
    tree.isLoading ||
    model.isLoading ||
    (inRaci && structure.isLoading) ||
    (inStages && (byStructure ? structure.isLoading : owners.isLoading))
  // без оргструктуры разрез не построить; по владельцам — построить, порядок — перечня
  const error =
    tree.error ??
    model.error ??
    ((byStructure || inRaci) && !structure.data ? structure.error : null)
  const found = matched ? layout.nodes.filter((n) => matched.has(n.number)).length : 0
  const ownerId =
    url.owner.length > 0
      ? `position:${url.owner.join('\n')}`
      : textOwner
        ? `text:${textOwner}`
        : null
  const ownerClosed = owner !== null && closedOwner === ownerId
  /** список «Не связаны»: когда перечень загружен и такие процессы есть */
  const list = !loading && graph.unlinked.length > 0
  const entryFor = (id: string) => (entry?.panel === id ? entry.how : undefined)
  /** выход окна «Передать…»: удалён другим пользователем — окна нет */
  const transferOutput = transfer
    ? (outputs.find((o) => o.id === transfer.outputId && o.process_number === transfer.number) ??
      null)
    : null

  /** строка пояснения сетки: словами то, что показывают яркие карточки и линии */
  const gridNote = (): string | null => {
    /** процесс стоит на выбранном этапе матрицы */
    const onStage = (number: string) =>
      stageChoice === null ||
      atStage(
        spansOf(intervals.get(number) ?? [], stagesById),
        stageChoice === 'none' ? null : stagesById.get(stageChoice)!,
      )
    if (selGate)
      return `${gateNote(selGate.code, gateStates.get(selGate.id)!)}${
        inRaci && !matrix?.groups.some((g) => g.gate?.gate.id === selGate.id)
          ? '. В матрице он сейчас скрыт'
          : ''
      }`
    if (selPosition)
      return positionNote(
        [...selPosition.roles]
          // группы уровня 1 — не строки матрицы: числа — как в итоге столбца
          .filter(
            ([number]) =>
              !activity.inactiveProcesses.has(number) &&
              !(inRaci && !number.includes('.')) &&
              onStage(number),
          )
          .flatMap(([, roles]) => seniorRole(roles) ?? []),
        positionGates(selPosition, model.data?.gates ?? [], gateStates).map((g) => g.gate.code),
      )
    if (!panelNode) return null
    /** скрыт как процесс без участия: группа процессов — не строка и без участников */
    const withoutRole =
      who.length > 0 &&
      panelNode.number.includes('.') &&
      !activity.inactiveProcesses.has(panelNode.number) &&
      !matrix?.rows.some((r) => r.process.number === panelNode.number)
    if (inRaci)
      return raciNote(
        displayCode(panelNode.process),
        nodes
          .flatMap(positionsOf)
          .flatMap((p) => seniorRole(p.roles.get(panelNode.number) ?? []) ?? []),
        !activity.inactiveProcesses.has(panelNode.number),
        !panelNode.number.includes('.') || activity.inactiveProcesses.has(panelNode.number)
          ? null
          : !onStage(panelNode.number)
            ? 'stage'
            : withoutRole
              ? 'participants'
              : null,
      )
    const placed = new Set(grid.rows.flatMap((r) => r.items.map((c) => c.process.number)))
    const executor = byStructure ? !orphans.has(panelNode.number) : null
    return processNote(panelNode, index, phone ? null : placed, executor)
  }
  const sectionTitle = inRaci ? 'Матрица RACI' : 'Процессная модель'
  const selectionPanel = edge ? (
    <EdgePanel
      key={edge.id}
      edge={edge}
      flows={flows
        .filter((f): f is EdgeFlow => edge.flowIds.includes(f.id) && isEdgeFlow(f))
        .sort((a, b) => a.sort - b.sort || a.id - b.id)}
      index={index}
      conditionsOf={(flow) => conditionsText(flow.condition_value_ids ?? [], conditionsById)}
      inactive={selection.size > 0 ? activity.inactiveFlows : undefined}
      entry={entryFor(`edge:${edge.id}`)}
      onSelect={showProcess}
      onClose={() => closeEdge(edge.id)}
    />
  ) : panelNode ? (
    // key: панель другого узла — новая: выбор направления и глубины трассировки на неё не
    // переносится, фокус и прокрутка при открытии срабатывают заново
    <NodePanel
      key={panelNode.number}
      node={panelNode}
      linked={selNode !== null && inGraph}
      index={index}
      points={lookup}
      scenario={nodeScenario}
      spans={
        stagesById.size > 0
          ? spansOf(
              (model.data?.process_stages ?? []).find(
                (p) => p.process_number === panelNode.number && !p.process_missing,
              )?.intervals ?? [],
              stagesById,
            )
          : null
      }
      trace={selNode && url.trace ? { direction: url.trace, depth: url.depth } : null}
      entry={entryFor(`node:${panelNode.number}`)}
      focusSection={focusSection}
      onOpenCard={() => openCard(panelNode.number)}
      onEditStages={canEdit ? () => openCard(panelNode.number, 'stages') : undefined}
      onAddFlow={
        canEdit ? (direction) => setFlowForm({ number: panelNode.number, direction }) : undefined
      }
      onTransfer={
        canEdit ? (outputId) => setTransfer({ number: panelNode.number, outputId }) : undefined
      }
      onTrace={setTrace}
      flowNote={(id) => {
        const flow = flowsById.get(id)
        return {
          condition: flow ? conditionsText(flow.condition_value_ids ?? [], conditionsById) : null,
          inactive: activity.inactiveFlows.has(id),
        }
      }}
      documents={gateDocuments(panelNode.number, model.data?.gates ?? [], gateStates)}
      onClose={() => closeNode(panelNode.number)}
    />
  ) : gateStage && selGate ? (
    <GatePanel
      key={selGate.id}
      gate={selGate}
      stage={gateStage}
      state={gateStates.get(selGate.id)!}
      entry={entryFor(`gate:${selGate.id}`)}
      onSource={showProcess}
      onClose={() => closeGate(selGate.id)}
    />
  ) : selPosition ? (
    <PositionPanel
      key={selPosition.key}
      position={selPosition}
      index={index}
      intervals={intervals}
      stages={stagesById}
      gates={model.data?.gates ?? []}
      states={gateStates}
      inactive={activity.inactiveProcesses}
      matrixNote={contour.calcEnabled}
      entry={entryFor(`position:${selPosition.key}`)}
      onSelect={showProcess}
      onGate={inRaci ? undefined : (id) => selectGate(id, true)}
      onClose={() => closePosition(selPosition.key!)}
    />
  ) : null
  // точки — о графе и сетке: в матрице их панели нет
  const toolPanel =
    pointsOpen && !inRaci ? (
      <PointsPanel
        points={points}
        links={links}
        index={index}
        active={url.cp}
        entry={entryFor('points')}
        onHighlight={highlightPoint}
        onSelect={showProcess}
        onDictionary={() => setDictionary(true)}
        onClose={() => {
          hold()
          setEntry(null)
          flushSync(() => setPointsOpen(false))
          focusToolbar('[data-more-toggle]')
        }}
      />
    ) : checksOpen && checks ? (
      <ChecksPanel
        checks={checks}
        caption={sectionTitle}
        entry={entryFor('checks')}
        unusedLit={unusedLit}
        // подсветки в матрице нет
        onUnused={
          inRaci
            ? undefined
            : (on) => {
                if (on) return highlightUnused(null)
                hold()
                setPick(null)
              }
        }
        onSelect={showCheck}
        onClose={() => {
          hold()
          setEntry(null)
          flushSync(() => setChecksOpen(false))
          // замечаний не осталось — ссылки нет, фокус на «Ещё»
          const link = checksByLink && toolbar.current?.querySelector('[data-checks-link]')
          focusToolbar(link ? '[data-checks-link]' : '[data-more-toggle]')
        }}
      />
    ) : scenarioOpen ? (
      <ScenarioPanel
        conditions={conditions}
        scenarios={scenarios}
        lookup={conditionsById}
        selection={selection}
        applied={applied?.id ?? null}
        hide={inRaci ? null : url.hide}
        canEdit={canEdit}
        caption={sectionTitle}
        entry={entryFor('scenario')}
        onApply={applyScenario}
        onChoose={chooseValue}
        onHide={setHide}
        onDetach={detachScenario}
        onReset={resetScenario}
        onDictionary={() => setConditionsOpen(true)}
        onClose={() => {
          hold()
          setEntry(null)
          flushSync(() => setScenarioOpen(false))
          focusToolbar('[data-scenario-panel]')
        }}
      />
    ) : null
  const ownerPanel =
    owner && !ownerClosed ? (
      <OwnerPanel
        label={owner.label}
        position={owner.position}
        groups={owner.groups}
        error={owner.error}
        scope={ownerScope}
        entry={entryFor('owner')}
        onScope={(next) => {
          hold()
          setScope(next)
        }}
        onSelect={showProcess}
        onClose={() => {
          hold()
          setEntry(null)
          // панель возвращает метка «Владелец» — фокус переходит на неё
          flushSync(() => setClosedOwner(ownerId))
          focusToolbar('[data-owner-panel]')
        }}
      />
    ) : null
  const panel =
    (toolOnTop ? (toolPanel ?? selectionPanel) : (selectionPanel ?? toolPanel)) ?? ownerPanel

  /** «Скрыть панель» и «Показать панель» во весь экран: фокус — на кнопке, которая заняла её место */
  const toggleFullPanel = (hide: boolean) => {
    flushSync(() => setPanelHidden(hide))
    focusPanelToggle(layerRef.current)
  }

  function exitFull() {
    restoreFocus.current = true
    setFull(false)
  }

  // возврат фокуса на «Во весь экран» после выхода
  useEffect(() => {
    if (full || !restoreFocus.current) return
    restoreFocus.current = false
    head.current?.querySelector<HTMLElement>('[data-full-screen]')?.focus()
  }, [full])

  // Слой «Во весь экран» — модальный: фокус внутри, Tab по кругу, прокрутка фона заблокирована
  useModalLayer(layerRef, full)
  useEffect(() => {
    if (!full) return
    const bar = layerRef.current
    if (bar?.querySelector('[data-full-bar][hidden]')) return focusPanelToggle(bar)
    // «Вид» есть только у графа связей; в «Этапах и гейтах» первая кнопка панели — «Подсветка»
    const target =
      bar?.querySelector<HTMLElement>('[data-view-toggle]') ??
      bar?.querySelector<HTMLElement>('[data-highlight-toggle]') ??
      bar?.querySelector<HTMLElement>('[data-scenario-panel]')
    target?.focus()
  }, [full])

  // Esc: окно (и настройки — «Подсветка», «Вид») закрывается своим Esc; затем боковая панель (у неё
  // свой Esc); затем выход из режима. Слушатель — в фазе перехвата: окно ещё открыто.
  useEffect(() => {
    if (!full) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      // в заполненном поле поиска Esc сначала очищает его (`Input` с `onClear`)
      const field = event.target
      if (field instanceof HTMLInputElement && field.type === 'search' && field.value) return
      if (panel !== null) return
      exitFull()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  // найденное в сетке и списке «Без этапа» — процессы, а не карточки
  const gridMatched = useMemo(() => {
    const q = norm(query.trim())
    // этапов нет — нет и сетки: искать негде
    if (!q || grid.columns.length === 0) return null
    return new Set(
      [...grid.rows.flatMap((r) => r.items.map((c) => c.process)), ...grid.unstaged]
        .filter((p) => [p.number, p.map_code, p.name].some((field) => norm(field).includes(q)))
        .map((p) => p.number),
    )
  }, [grid, query])

  const raciMatched = useMemo(() => {
    const q = norm(query.trim())
    return q && matrix
      ? searchMatrix(matrix, (...texts) => texts.some((text) => norm(text).includes(q)))
      : null
  }, [matrix, query])
  const foundWords = () => {
    const { processes, documents, gates } = raciMatched!.found
    if (documents + gates === 0)
      return processes > 0 ? `Найдено процессов: ${processes}` : 'Ничего не найдено'
    const parts = [
      processes > 0 && `процессов ${processes}`,
      documents > 0 && `документов ${documents}`,
      gates > 0 && `гейтов ${gates}`,
    ]
    return `Найдено: ${parts.filter(Boolean).join(', ')}`
  }
  const foundRaci = raciMatched
    ? `${foundWords()} · ${phone ? '' : 'итоги, '}файлы Excel и PDF — по всем процессам${who.length > 0 && !allRows ? ' участников' : ''}: ${matrix!.rows.length}`
    : null

  const viewTabs = inRaci ? null : (
    <Tabs
      label="Вид процессной модели"
      items={VIEWS}
      value={url.view ?? 'graph'}
      onChange={(id) => {
        // стрелки в сетке нет: её панель закрывается, выбранный процесс остаётся
        setEdgeId(null)
        // новой записью истории: «Назад» возвращает прежний вид
        const next = id === 'stages' ? id : undefined
        if (next === url.view) return
        update(
          {
            view: next,
            ...keep,
            // настройка ещё не пришла: разрез и уровень допишет страница
            ...(prefs.isPending ? {} : { cut, level }),
          },
          false,
        )
      }}
    />
  )

  const controls: ModelControlsProps = {
    rootRef: toolbar,
    query,
    onQuery: setQuery,
    found: inRaci
      ? foundRaci
      : inStages
        ? gridMatched
          ? `${gridMatched.size > 0 ? `Найдено процессов: ${gridMatched.size}` : 'Ничего не найдено'} · файл PDF — по всем процессам`
          : null
        : matched
          ? found > 0
            ? `Найдено на схеме: ${found}`
            : matchedUnlinked > 0
              ? `Ничего не найдено на схеме · в списке «Не связаны»: ${matchedUnlinked}`
              : 'Ничего не найдено'
          : null,
    highlight: {
      options,
      // трассировка в «Этапах и гейтах» не действует: в графе она на месте
      mode: inStages && mode === 'trace' ? 'none' : mode,
      value,
      onMode: setMode,
      onValue: setValue,
      linked: linked && owner ? owner.label : null,
      points,
      links,
      traceNode: selNode ? `${displayCode(selNode.process)} — ${selNode.process.name}` : null,
      trace: selNode && url.trace ? { direction: url.trace, depth: url.depth } : null,
      onTrace: setTrace,
      stages: inStages,
    },
    fields,
    onField: setField,
    onAll: showAll,
    onScenarioPanel: () => openPanel('scenario'),
    onPointsPanel: () => openPanel('points'),
    onChecksPanel: (byLink) => {
      setChecksByLink(byLink)
      openPanel('checks')
    },
    problems: checks ? countOf(checks.warnings) : 0,
    chips,
    onResetAll: resetAll,
    grid:
      inStages && (model.data?.stages.length ?? 0) > 0
        ? {
            cut,
            onCut: (next) => setGridView(next, level),
            level,
            onLevel: (next) => setGridView('structure', next),
            hidden: structureGrid?.hidden ?? { block: 0, direction: 0, position: 0 },
            empty: phone ? null : emptyRows,
            onEmpty: setEmptyRows,
          }
        : null,
    raci: inRaci
      ? {
          level,
          onLevel: (next) => {
            saveLevel(next)
            update({ level: next })
          },
          hidden: matrix?.emptyColumns ?? 0,
          empty: phone ? null : emptyColumns,
          onEmpty: setEmptyColumns,
          participants: who.length,
          onParticipants: nodes.some((n) => !n.unmatched) ? () => setChoosing(true) : undefined,
          outside: matrix,
          all: allRows,
          onAllRows: (on) => update({ all: on || undefined }),
          rows: rowsMode,
          onRows: (next) => update({ rows: next === 'processes' ? undefined : next }),
          stages: [...stagesById.values()].sort((a, b) => a.number - b.number),
          stage: stageChoice,
          onStage: (next) => update({ stage: next ?? undefined }),
          onExport:
            hasRows && nodes.some((n) => !n.unmatched) ? () => void exportRaci() : undefined,
          file: raciFile,
        }
      : null,
  }
  /** в открытом виде есть что выгружать */
  const hasPdf = inGraph
    ? layout.nodes.length > 0
    : !loading &&
      (inRaci
        ? hasRows && nodes.some((n) => !n.unmatched)
        : grid.columns.length > 0 && !bareGrid && !(byStructure && !structure.data?.blocks.length))

  return (
    <>
      <div ref={head} className={styles.pageHead}>
        <div className={page.head}>
          <span className="label">Процессы</span>
          <h2 className={page.title}>{sectionTitle}</h2>
        </div>
        {full || inRaci ? null : <div className={styles.headTabs}>{viewTabs}</div>}
        {full ? null : (
          <div className={styles.pageActions}>
            <Button
              disabled={!hasPdf}
              // занята — не `disabled`: фокус остаётся на кнопке
              aria-disabled={pdfFile === 'busy' || undefined}
              onClick={pdfFile === 'busy' ? undefined : () => setPdfOpen(true)}
            >
              {pdfFile === 'busy' ? 'Формируем PDF…' : 'Выгрузить PDF'}
            </Button>
            <span className="visually-hidden" role="status">
              {pdfFile === 'busy'
                ? 'Формируем файл PDF'
                : pdfFile === 'ready'
                  ? 'Файл PDF готов'
                  : ''}
            </span>
            <Button data-full-screen="" variant="secondary" onClick={() => setFull(true)}>
              Во весь экран
            </Button>
          </div>
        )}
      </div>

      {full ? null : (
        <ControlPanel active={activeFilters}>
          <Card className={styles.toolbar}>
            <ModelControls {...controls} />
            {/* стрелок нет во всей схеме, а не скрыты «Скрыть неактивные» */}
            {inGraph && model.data && layout.nodes.length > 0 && graph.edges.length === 0 ? (
              <p className={styles.hint} role="note">
                Стрелок пока нет: связи есть только с внешней стороной, без второй стороны или с
                процессом, которого нет в перечне
              </p>
            ) : null}
          </Card>
        </ControlPanel>
      )}

      {error ? (
        <p className={page.error} role="alert">
          {errorText(error)}
        </p>
      ) : null}
      {inStages && !byStructure && owners.error && !owners.data ? (
        <p className={styles.hint} role="note">
          Порядок оргструктуры не загрузился: строки стоят по номерам процессов
        </p>
      ) : null}
      <div
        ref={layerRef}
        tabIndex={full ? -1 : undefined}
        className={cx(full && styles.full, !inGraph && styles.stageArea)}
        role={full ? 'group' : undefined}
        aria-label={full ? (inRaci ? 'Матрица во весь экран' : 'Схема во весь экран') : undefined}
      >
        {full ? (
          <>
            <Card
              className={cx(styles.toolbar, styles.fullBar)}
              data-full-bar=""
              hidden={panelHidden}
            >
              {phone ? null : viewTabs}
              <ModelControls {...controls} onExit={exitFull} onHide={() => toggleFullPanel(true)} />
            </Card>
            {panelHidden ? (
              <Card className={styles.fullStrip} data-panel-strip="">
                <Button
                  className={styles.barButton}
                  data-panel-toggle=""
                  variant="secondary"
                  onClick={() => toggleFullPanel(false)}
                >
                  Показать панель
                </Button>
                {activeFilters > 0 ? (
                  <span className={styles.status} role="status">
                    Включено фильтров: {activeFilters}
                  </span>
                ) : null}
                <Button
                  className={cx(styles.barButton, styles.exit)}
                  data-full-exit=""
                  variant="secondary"
                  onClick={exitFull}
                >
                  Выйти
                </Button>
              </Card>
            ) : null}
          </>
        ) : null}
        <div
          ref={stage}
          data-stage-grid={!inGraph && !phone ? '' : undefined}
          className={cx(
            styles.stage,
            list && !full && inGraph && styles.withList,
            panel !== null && styles.withPanel,
            full && styles.stageFull,
            !inGraph && styles.withStages,
          )}
        >
          {list && !full && inGraph ? (
            <UnlinkedList
              processes={graph.unlinked}
              tree={data}
              selected={selNumber}
              highlighted={unlinkedLit}
              points={fields.has('points') ? processPoints : null}
              unused={unusedByNumber}
              forceOpen={graph.nodes.length === 0}
              onSelect={(number, keyboard) => selectNode(number, keyboard)}
            />
          ) : null}
          {!inGraph &&
          (loading ||
            !model.data ||
            processes.length === 0 ||
            ((byStructure || inRaci) && !structure.data)) ? (
            <Card>
              {loading
                ? inRaci
                  ? 'Загрузка матрицы…'
                  : 'Загрузка этапов…'
                : error
                  ? 'Данные не загрузились. Обновите страницу.'
                  : 'Нет данных: загрузите карту бизнес-процессов в разделе «Загрузки».'}
            </Card>
          ) : inRaci && structure.data?.blocks.length === 0 ? (
            <StructureEmpty matrix />
          ) : inRaci && noStages ? (
            <StagesEmpty matrix />
          ) : inRaci && matrix && !hasRows ? (
            <Card>
              {matrix.hiddenRows + matrix.hiddenDocuments > 0
                ? `${stageNote ?? NO_PARTICIPANT_ROLES}. Чтобы увидеть ${matrix.hiddenRows > 0 ? 'процессы' : 'документы гейта'}, включите «Показывать все процессы».`
                : stageNote && someActive
                  ? stageNote
                  : activity.inactiveProcesses.size > 0
                    ? 'В выбранном сценарии нет действующих процессов'
                    : 'В перечне пока только группы процессов: строки появятся, когда добавят процессы внутри групп'}
            </Card>
          ) : inRaci && matrix ? (
            <RaciView
              // другие уровень, участники или строки: таблица с начала, выбранное — на виду
              key={[level, rowsMode, stageChoice, ...who].join('\n')}
              matrix={matrix}
              tableNote={tableNote}
              rowsMode={rowsMode}
              found={raciMatched}
              phone={phone}
              full={full}
              panel={panel !== null}
              selected={panelNode?.number ?? null}
              position={selPosition?.key ?? null}
              gate={selGate?.id ?? null}
              note={gridNote()}
              onSelect={pressProcess}
              onPosition={selectPosition}
              onGate={selectGate}
              onClear={closeSelection}
              onPanel={goToPanel}
            />
          ) : byStructure && grid.columns.length > 0 && structure.data?.blocks.length === 0 ? (
            <StructureEmpty />
          ) : inStages && hiding && grid.columns.length > 0 && bareGrid ? (
            <Card>В выбранном сценарии нет действующих процессов</Card>
          ) : inStages ? (
            <StageGrid
              model={grid}
              structure={
                byStructure
                  ? {
                      level,
                      position: selPosition?.key ?? null,
                      onPosition: selectPosition,
                      onToggle: (id, open) => setToggled((now) => new Map(now).set(id, open)),
                    }
                  : null
              }
              panel={panel !== null}
              phone={phone}
              full={full}
              lookup={conditionsById}
              edges={shown.edges}
              flows={flows}
              inactiveEdges={levelSc?.inactiveEdges ?? null}
              litEdges={highlight && highlight.kind !== 'trace' ? (active?.edges ?? null) : null}
              gates={gateStates}
              gate={selGate?.id ?? null}
              onGate={selectGate}
              onSource={(number) => showProcess(number, {}, true)}
              note={gridNote()}
              onClear={closeSelection}
              onPanel={goToPanel}
              focus={focused}
              matched={gridMatched}
              lit={gridLit}
              inactive={activity.inactiveProcesses}
              selected={gridSelected}
              onSelect={pressProcess}
            />
          ) : (
            <Card className={styles.canvas} onFocusCapture={reveal} onClick={clickCanvas}>
              {layout.nodes.length > 0 ? (
                <PanZoom
                  ref={canvas}
                  width={layout.width}
                  height={layout.height}
                  fitKey="model"
                  start={layout.start}
                  clearControls
                  label="Схема процессной модели"
                >
                  <ModelContent
                    layout={layout}
                    theme={screenTheme}
                    matched={matched}
                    active={active}
                    scenario={levelSc}
                    selectedNode={selNode?.number ?? null}
                    selectedEdge={edge?.id ?? null}
                    onSelect={(p, keyboard) => selectNode(p.number, keyboard)}
                    onSelectEdge={(e, keyboard) => selectEdge(e.id, keyboard)}
                    onUnused={(p) => highlightUnused(p.number)}
                    onMore={(number, section) => {
                      // `keyboard = true` и для мыши: фокус должен перейти внутрь панели — на раздел;
                      // `selectNode` сбрасывает раздел, поэтому он ставится после
                      selectNode(number, true)
                      // каждое нажатие — новый объект: фокус переносится и на тот же раздел
                      setFocusSection({ number, section })
                    }}
                  />
                </PanZoom>
              ) : (
                <div className={page.state}>
                  {loading
                    ? 'Загрузка схемы…'
                    : graph.nodes.length > 0
                      ? // все узлы скрыты «Скрыть неактивные»
                        'В выбранном сценарии нет активных связей'
                      : graph.unlinked.length === 0
                        ? 'Нет данных: загрузите карту бизнес-процессов в разделе «Загрузки».'
                        : 'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя'}
                </div>
              )}
            </Card>
          )}
          {panel}
        </div>
      </div>
      {layout.nodes.length > 0 && !full && inGraph ? (
        <Card className={styles.legendCard}>
          <ModelLegend
            graph={shown}
            layout={layout}
            scenario={{ conditions: conditions.length > 0, selected: selection.size > 0 }}
          />
        </Card>
      ) : null}

      {/* key: при переключении процесса вкладка, режим и форма не переносятся */}
      {card ? (
        <ProcessCard
          key={card.number}
          process={card}
          initialTab={cardTab}
          onClose={() => openCard(null)}
          onOpen={(number) => openCard(number)}
          onAddChild={setCreating}
        />
      ) : null}
      {flowForm && index.has(flowForm.number) ? (
        <LinkForm
          process={index.get(flowForm.number) as ProcessNode}
          direction={flowForm.direction}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onSaved={() => flowSaved(flowForm.number)}
          onClose={() => setFlowForm(null)}
        />
      ) : null}
      {transfer && transferOutput ? (
        <OutputForm
          process={{ number: transfer.number }}
          mode="transfer"
          output={transferOutput}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onClose={() => setTransfer(null)}
        />
      ) : null}
      {dictionary ? <ControlPointsDialog onClose={() => setDictionary(false)} /> : null}
      {conditionsOpen ? <ConditionsDialog onClose={() => setConditionsOpen(false)} /> : null}
      {choosing ? (
        <ParticipantsDialog
          nodes={nodes}
          value={who}
          onApply={(next) => {
            setChoosing(false)
            update({ who: next })
          }}
          onClose={() => setChoosing(false)}
        />
      ) : null}
      {pdfOpen && !inGraph ? (
        <ViewPdfDialog
          raci={inRaci}
          searching={(inRaci ? raciMatched : gridMatched) !== null}
          paper={paper}
          onExport={(format) => void exportView(format)}
          onClose={() => setPdfOpen(false)}
        />
      ) : null}
      {pdfOpen && inGraph ? (
        <PdfDialog
          view={fields.has('expanded') ? 'expanded' : 'compact'}
          paper={paper}
          parts={pdfParts}
          sectionsReasonOf={(format) => {
            const { sheet } = overviewSheet({
              graph: shown,
              layout,
              highlight: highlightInfo(),
              scenarioInfo,
              legendScenario,
              paper: format,
            })
            return sectionsReason(layout, sheet.area, sheet.scale)
          }}
          onExport={(format, parts) => void exportPdf(format, parts)}
          onClose={() => setPdfOpen(false)}
        />
      ) : null}
      {creating ? (
        <CreateProcessModal
          tree={data}
          parent={creating}
          onClose={() => setCreating(null)}
          onCreated={(number) => {
            setCreating(null)
            openCard(number)
          }}
        />
      ) : null}
    </>
  )
}
