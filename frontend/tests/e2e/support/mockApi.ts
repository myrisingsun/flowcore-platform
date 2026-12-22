import type { Page, Route } from '@playwright/test'
import type { Job, UserNotification } from '../../../src/api/jobs'
import type { LegalPosition, LegalPositionDetail, LegalUnlinked } from '../../../src/api/legal'
import { developerSummary, mcAdminSummary } from '../../fixtures/home'
import { IT_METHODOLOGY, itHistoryFixture, itTopOverview, systemsFixture } from '../../fixtures/it'
import { historyFixture, LEVELS, topOverview } from '../../fixtures/maturity'
import { orgchartFixture, subordinationFixture } from '../../fixtures/orgchart'
import {
  ENTITY_1,
  jdTemplateFixture,
  jdVersionsFixture,
  legalPositionsFixture,
  linkReportFixture,
} from '../../fixtures/legal'
import {
  artifact,
  mcProcessTreeFixture,
  PEOPLE,
  positionsTreeFixture,
  processEditsFixture,
  processFlowsFixture,
  processLinksFixture,
  processOutputsFixture,
  processTreeFixture,
  withDetails,
} from '../../fixtures/processes'
import type { ProcessNode } from '../../../src/api/processes'
import { modelWrites, type ModelStore } from './processModelMock'
import { riskImportFixture } from '../../fixtures/risk'
import {
  actionCardFixture,
  actionListFixture,
  feedFixture,
  myTasksFixture,
  settingsFixture,
  unassignedFixture,
} from '../../fixtures/riskActions'
import {
  compareFixture,
  dashboardFixture,
  entityProfileFixture,
  heatmapFixture,
  pivotFixture,
  sliceItem,
  sliceListFixture,
  SNAPSHOTS,
} from '../../fixtures/riskAnalytics'
import {
  linkingReportFixture,
  MC_TREE,
  PROCESS_PROFILES,
  slicesFixture,
  vndFixture,
  assignmentFixture,
} from '../../fixtures/riskLinking'
import {
  CATEGORIES,
  checklistItemFixture,
  hintsFixture,
  journalFixture,
  LEGAL_ENTITIES,
  meetingDetailFixture,
  meetingFixture,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from '../../fixtures/riskMatrix'
import {
  briefFixture as methodologyBrief,
  dictionaryFixture,
  versionFixture,
} from '../../fixtures/riskMethodology'
import { TREE } from '../../fixtures/riskExport'
import { conditionsFixture, processConditionsRow, scenariosFixture } from '../../fixtures/scenario'
import {
  AUDIT,
  DRIVERS,
  positionDetail,
  requestCompareFixture,
  SETTINGS,
} from '../../fixtures/reference'

/**
 * Общий мок-роутер API для адаптивных e2e: отвечает обезличенными фикстурами на чтение
 * всех разделов (Застройщик и УК), модуль рисков — общими фикстурами (ADR-09, ADR-39).
 * Неизвестные адреса — 404 и запоминаются в `missed` (для отладки моков).
 */

export const ADMIN_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  login: 'hr',
  full_name: 'Тестовый специалист',
  role: 'admin',
  // администратор сервиса (ADR-22): все контуры с ролью admin
  is_admin: true,
  service_name: 'Расчёт численности',
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'admin' },
  ],
}

const YEAR = new Date().getFullYear()

const requestItem = (n: number) => ({
  id: n,
  number: `ЧС-2026-${String(n).padStart(3, '0')}`,
  request_date: '2026-09-01',
  object_name: `ЖК Тестовый ${n} — очередь строительства с длинным названием`,
  initiator: 'HR',
  versions_count: 2,
  latest_version_id: n * 10,
  version_no: 2,
  fact_total: 368,
  units_s0: 368,
  units_s1: 378,
  delta_units: 10,
  fte_s0: 367.5,
  fte_s1: 377.83,
  delta_fte: 10.33,
})

const REQUEST = {
  id: 7,
  number: 'ЧС-2026-007',
  request_date: '2026-09-01',
  initiator: 'HR',
  basis: 'Решение',
  object_name: 'ЖК Тестовый',
  object_type: 'Очередь',
  params: { P01: 3, P03: 42000, P04: 38000, P05: 4000, F1: 1, F2: 0 },
  milestones: {},
  special_conditions: '',
  copied_from_id: null,
  warnings: [],
}

const TOTALS = {
  fact: 368,
  units_s0: 368,
  units_s1: 378,
  delta_units: 10,
  fte_s0: 367.5,
  fte_s1: 377.83,
  delta_fte: 10.33,
}

const VERSION = {
  id: 70,
  request_id: 7,
  version_no: 1,
  calculated_at: '2026-09-25T10:00:00Z',
  calculated_by: 'admin',
  totals: TOTALS,
  by_business_unit: [
    { business_unit: 'Строительство и технический надзор', ...TOTALS },
    { business_unit: 'Клиентский сервис', ...TOTALS },
  ],
}

const resultRow = (key: string, name: string, bu: string, delta: number, status = 'fixed') => ({
  position_key: key,
  business_unit: bu,
  subdivision: 'Отдел технического надзора',
  department: null,
  block: null,
  position: name,
  fact: 4,
  norm_applied: 1.5,
  norm_status: status,
  driver_code: 'D07',
  driver_s0: 10,
  driver_s1: 12,
  fte_s0: 4,
  fte_s1: 4 + delta,
  units_s0: 4,
  units_s1: 4 + delta,
  delta_units: delta,
  delta_fte: delta,
})

const RESULTS = [
  resultRow('gip', 'Главный инженер проекта', 'Проектировщики', 2),
  resultRow('pto', 'Инженер производственно-технического отдела', 'Управление', 0, 'from_fact'),
  resultRow('cs', 'Менеджер по продажам', 'Клиентский сервис', 7),
]

type Handler = (url: URL, contour: string) => unknown

/** Чтение: точный путь → тело ответа. */
/** Контрольные точки (спринт 38): решение у 2.2 и подпроцесса 2.2.1, веха у 2.1.1. */
const CONTROL_POINTS = [
  { id: 1, name: 'Синт-Решение о запуске', kind: 'decision', description: null, sort: 1, uses: 2 },
  { id: 2, name: 'Синт-Веха участка', kind: 'milestone', description: null, sort: 2, uses: 1 },
]
const pointLink = (id: number, number: string, point: number) => ({
  id,
  process_number: number,
  control_point_id: point,
  responsible_key: null,
  responsible: null,
  responsible_text: null,
  note: null,
  sort: 0,
  process_missing: false,
})
const PROCESS_POINTS = [pointLink(1, '2.1.1', 2), pointLink(2, '2.2', 1), pointLink(3, '2.2.1', 1)]

/** Как после демо-набора: у Застройщика не заданы G02 и G03, в УК — только обязательное и риски. */
function readinessFixture(contour: string) {
  const step = (id: string, required: boolean, count: number, missing: string[] = []) => ({
    id,
    required,
    done: count > 0 && missing.length === 0,
    count,
    updated_at: count > 0 ? '2026-12-20T09:00:00Z' : null,
    missing,
  })
  const steps =
    contour === 'mc'
      ? [
          step('org', true, 40),
          step('processes', true, 16),
          step('it_systems', false, 0),
          step('legal', false, 0),
          step('risks', false, 51),
        ]
      : [
          step('org', true, 150),
          step('processes', true, 47),
          step('fm', false, 43),
          step('it_systems', false, 12),
          step('legal', false, 30),
          step('risks', false, 20),
          step('settings', true, 7, ['G02', 'G03']),
          step('request', true, 3),
        ]
  return { contour, steps }
}

/** Шаблоны загрузок, которых нет в других обработчиках мока: путь → имя файла. */
const TEMPLATE_FILES: Record<string, string> = {
  '/imports/org/template.xlsx': 'Оргструктура.xlsx',
  '/imports/fm/template.xlsx': 'Шаблон_Функциональная_матрица.xlsx',
  '/imports/it-systems/template': 'Шаблон_ИТ-системы.xlsx',
  '/risk/imports/template.xlsx': 'Шаблон_Матрица_рисков.xlsx',
  '/requests/template.docx': 'Шаблон_Запрос.docx',
}

const GET: Record<string, Handler | object> = {
  // логотип контура (спринт 31) — стандартный
  '/branding': { mode: 'default', version: 0 },
  // названия и изображения страницы входа (спринт 47): значения по умолчанию, слоты пусты
  '/public/settings': {
    service_name: 'Расчёт численности',
    tagline: 'HR-функция · внутренний инструмент',
    images: { login_logo: 0, login_photo_1: 0, login_photo_2: 0, login_photo_3: 0 },
  },
  '/home/summary': (_u: URL, contour: string) =>
    contour === 'mc' ? mcAdminSummary() : developerSummary(),
  // состояние заполнения (спринт 54): как после демо-набора
  '/home/readiness': (_u: URL, contour: string) => readinessFixture(contour),
  '/requests': () => ({ items: [1, 2, 3, 7].map(requestItem), total: 4 }),
  '/requests/stats': {
    year: YEAR,
    requests_in_year: 12,
    total_delta_units: 134,
    total_delta_fte: 130.5,
    positions_undefined_norm: 3,
  },
  '/requests/7': REQUEST,
  '/requests/7/versions': [VERSION],
  '/versions/70': VERSION,
  '/versions/70/results': RESULTS,
  '/versions/70/documents/catalog': [],
  // владельцы процессов (спринт 48): синтетика; у «Синт-Иванов» 25 процессов с длинными названиями
  '/processes/owners': (_u: URL, contour: string) => ownersFixture(contour),
  '/processes/tree': (_u: URL, contour: string) =>
    contour === 'mc' ? withDetails(mcProcessTreeFixture()) : developerProcessTree(),
  // связи процессов (спринт 35), контрольные точки (спринт 38), условия и сценарии (спринт 39):
  // синтетика по номерам контура Застройщика; 2.2.1 действует при «внешнем» генподряде
  '/process-model': (_u: URL, contour: string) => ({
    flows: contour === 'mc' ? [] : processFlowsFixture(),
    outputs: contour === 'mc' ? [] : processOutputsFixture(),
    control_points: contour === 'mc' ? [] : CONTROL_POINTS,
    process_points: contour === 'mc' ? [] : PROCESS_POINTS,
    conditions: contour === 'mc' ? [] : conditionsFixture(),
    process_conditions: contour === 'mc' ? [] : [processConditionsRow('2.2.1', [12])],
    scenarios: contour === 'mc' ? [] : scenariosFixture(),
  }),
  '/structure/tree': (_u: URL, contour: string) => (contour === 'mc' ? MC_TREE : TREE),
  // ФИО и контакты — только по переключателям (with_names, with_contacts), синтетические
  '/orgchart': (u: URL) =>
    orgchartFixture({
      names: u.searchParams.get('with_names') === 'true',
      contacts: u.searchParams.get('with_contacts') === 'true',
    }),
  '/imports/org': [],
  '/imports/processes': [],
  '/maturity/levels': LEVELS,
  '/maturity/processes': () => topOverview(),
  '/maturity/it/levels': IT_METHODOLOGY,
  '/maturity/it': () => itTopOverview(),
  '/it-systems': () => systemsFixture(),
  '/params/schema': {
    object_params: [
      { code: 'P01', name: 'Количество объектов', unit: 'шт', group: 'А. Масштаб объекта' },
      { code: 'P03', name: 'Продаваемая площадь, всего', unit: 'м²', group: 'А. Масштаб объекта' },
      { code: 'P10', name: 'Класс объекта', unit: 'класс', group: 'А. Масштаб объекта' },
      { code: 'P11', name: 'Дата начала реализации', unit: 'дата', group: 'Б. Сроки реализации' },
    ],
    phases: [
      { code: 'F1', name: 'Проектирование (вкл. ИРД)' },
      { code: 'F2', name: 'СМР' },
    ],
    validation: [],
    enums: { P10: ['премиум', 'бизнес', 'комфорт'] },
  },
  '/drivers': DRIVERS,
  '/settings': SETTINGS,
  '/audit': AUDIT,
  '/compare': () => requestCompareFixture(),
  // модуль рисков
  '/risk/imports': [],
  '/risk/dictionaries/sources': SOURCES,
  '/risk/dictionaries/categories': CATEGORIES,
  '/risk/dictionaries/origins': ORIGINS,
  '/risk/dictionaries/risk_statuses': STATUSES,
  '/risk/dictionaries/action_types': () => dictionaryFixture(),
  '/risk/dictionaries/checklist_areas': () => dictionaryFixture(),
  '/risk/dictionaries/checklist_categories': () => dictionaryFixture(),
  '/risk/legal-entities': LEGAL_ENTITIES,
  '/risk/assessment-hints': () => hintsFixture(),
  '/risk/risks': () => riskListFixture(12),
  '/risk/risks/R-01': () => riskCardFixture(),
  '/risk/risks/R-01/journal': () => journalFixture(),
  '/risk/committee/records': () => [recordFixture()],
  '/risk/committee/meetings': () => [meetingFixture()],
  '/risk/committee/meetings/1': () => meetingDetailFixture(),
  '/risk/checklist': () => [checklistItemFixture()],
  '/risk/grade-rules': [],
  '/risk/flags': [],
  '/risk/questions': [],
  '/risk/snapshots': SNAPSHOTS,
  // форма RiskSnapshotOut (как отдаёт API)
  '/risk/snapshots/1': {
    id: 1,
    snapshot_date: '2026-09-03',
    kind: 'committee',
    version_id: 1,
    version_number: '1.0',
    created_at: '2026-10-01T09:00:00Z',
    created_by: 'admin',
    meeting_id: 1,
    risks: 0,
    zones: { green: 0, yellow: 0, orange: 0, red: 0, none: 0 },
    items: [],
  },
  '/risk/slices/subdivisions': () => slicesFixture(),
  '/risk/methodology/versions': () => [methodologyBrief()],
  '/risk/methodology/versions/1': () => versionFixture(),
  '/risk/linking/report': () => linkingReportFixture(),
  '/risk/linking/aliases': [],
  '/risk/positions': [],
  '/risk/processes': PROCESS_PROFILES,
  '/risk/slices': () => slicesFixture(),
  '/risk/vnd': () => [vndFixture()],
  '/risk/assignments': () => [assignmentFixture()],
  '/risk/objects': [],
  '/risk/analytics/heatmap': () => heatmapFixture(),
  '/risk/analytics/pivot': () => pivotFixture(),
  '/risk/analytics/risks': () => sliceListFixture([1, 2, 3].map((n) => sliceItem(n))),
  '/risk/analytics/dashboard': () => dashboardFixture(),
  '/risk/analytics/snapshots/compare': () => compareFixture(1, 2),
  '/risk/analytics/legal-entities/1': () => entityProfileFixture(),
  '/risk/actions': () => actionListFixture(),
  '/risk/actions/unassigned': () => unassignedFixture(),
  '/risk/actions/M-0001': () => actionCardFixture(),
  '/risk/actions/M-0001/journal': [],
  '/risk/my-tasks': () => myTasksFixture(),
  '/risk/notifications': () => feedFixture(),
  '/risk/notifications/settings': () => settingsFixture(),
}

/** Процессы должности с ролями (спринт 27): номера из перечня Застройщика. */
const POSITION_PROCESSES = [
  {
    number: '2.2.1',
    name: 'Технический надзор',
    map_code: 'Д.9*',
    role: 'process_owner',
    roles: ['process_owner', 'owner'],
  },
  {
    number: '2.1',
    name: 'Девелопмент',
    map_code: 'Д.2–Д.6',
    role: 'participant',
    roles: ['participant'],
  },
]

const POSITION_RISKS = [
  {
    risk_id: 1,
    code: 'R-01',
    name: 'Срыв сроков ввода объекта в эксплуатацию',
    zone: 'red',
    zone_name: 'Красная',
    score: 20,
    roles: ['owner', 'action'],
    actions_open: 2,
  },
]

/**
 * Юридические должности и очередь заданий (спринт 29) в памяти: штатное расписание —
 * фикстура и ещё две должности отдела проектирования (пакет из 3 ДИ); управленческие
 * должности — дерево выбора (positionsTreeFixture), «Без юридических» — те, с которыми не
 * связана ни одна активная юридическая. Задание идёт по шагам теста (`runJob`, `finishJob`).
 */
export interface LegalMock {
  /** Тела POST /jobs по порядку */
  jobPosts: unknown[]
  /** Первое активное задание — в работе, сформировано `done` ДИ */
  runJob: (done: number) => void
  /** Первое активное задание готово: файл результата и уведомление «ДИ сформированы: N» */
  finishJob: () => void
  /** Задания до открытия страницы (экраны «Задания» и колокольчика) */
  seedJobs: (jobs: Job[]) => void
}

const SYNT_POSITIONS: LegalPosition[] = [
  ...legalPositionsFixture(),
  ...['Синт-Инженер-сметчик', 'Синт-Техник'].map((name, i): LegalPosition => ({
    id: 5 + i,
    legal_entity: ENTITY_1,
    subdivision: 'Синт-отдел проектирования',
    name,
    rate: 1,
    source: 'file',
    is_active: true,
    management_key: null,
    management: null,
    has_functions: false,
    has_requirements: false,
  })),
]

const FORMAT_NAMES = { docx: 'DOCX', pdf: 'PDF' } as const

function legalState() {
  const tree = positionsTreeFixture()
  const managed = tree.departments.flatMap((d) =>
    d.blocks.flatMap((b) =>
      b.positions.map((p) => ({ key: p.key, name: p.name, department: d.name, block: b.name })),
    ),
  )
  let positions = SYNT_POSITIONS.map((p) => ({ ...p }))
  let jobs: Job[] = []
  const notifications: UserNotification[] = []
  const jobPosts: unknown[] = []
  let seq = 0

  const unlinked = (): LegalUnlinked[] =>
    managed
      .filter((m) => !positions.some((p) => p.is_active && p.management_key === m.key))
      .map((m) => ({ ...m, keys: [m.key] }))
  const detail = (p: LegalPosition): LegalPositionDetail => ({
    ...p,
    functions: null,
    requirements: null,
    suggested: { functions: '', requirements: '', processes: [] },
  })
  const link = (id: number, key: string | null) => {
    const found = managed.find((m) => m.key === key)
    positions = positions.map((p) =>
      p.id !== id
        ? p
        : {
            ...p,
            management_key: found ? found.key : null,
            management: found ? { ...found, keys: [found.key], in_orgchart: true } : null,
          },
    )
    return positions.find((p) => p.id === id)
  }
  const inScope = (scope: Record<string, unknown>) =>
    positions.filter(
      (p) =>
        p.is_active &&
        (scope.kind === 'all' ||
          (scope.kind === 'single' && p.id === scope.id) ||
          (scope.kind === 'legal_entity' && p.legal_entity === scope.legal_entity) ||
          (scope.kind === 'subdivision' &&
            p.legal_entity === scope.legal_entity &&
            p.subdivision === scope.subdivision)),
    )
  const label = (scope: Record<string, unknown>, first: LegalPosition) => {
    if (scope.kind === 'all') return 'Все юридические должности'
    if (scope.kind === 'legal_entity') return String(scope.legal_entity)
    if (scope.kind === 'subdivision')
      return `${String(scope.legal_entity)} · ${String(scope.subdivision) || 'Без подразделения'}`
    return [first.legal_entity, first.subdivision, first.name].filter(Boolean).join(' · ')
  }
  const active = () => jobs.filter((j) => j.status === 'queued' || j.status === 'running')
  const ranked = () => {
    let place = 0
    return jobs
      .slice()
      .reverse()
      .map((j) => (j.status === 'queued' ? { ...j, queue_position: (place += 1) } : j))
      .reverse()
  }
  const createJob = (body: { scope: Record<string, unknown>; format: 'docx' | 'pdf' }) => {
    const selected = inScope(body.scope)
    if (selected.length === 0) return null
    seq += 1
    const job: Job = {
      // не пересекается с id фикстур заданий (…-4000-8000-…)
      id: `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`,
      kind: 'jd',
      status: 'queued',
      total: selected.length,
      done: 0,
      queue_position: null,
      scope_label: label(body.scope, selected[0]),
      format: body.format,
      summary: {},
      error: null,
      result_name: null,
      created_at: '2026-11-02T09:00:00Z',
      started_at: null,
      finished_at: null,
      expires_at: null,
      created_by_login: 'hr',
    }
    jobs = [job, ...jobs]
    return ranked()[0]
  }
  const mock: LegalMock = {
    jobPosts,
    runJob: (done) => {
      const job = active().at(-1)
      if (job) Object.assign(job, { status: 'running', done, started_at: '2026-11-02T09:01:00Z' })
    },
    finishJob: () => {
      const job = active().at(-1)
      if (!job) return
      const ext = job.format
      Object.assign(job, {
        status: 'done',
        done: job.total,
        summary: { without_link: job.total },
        result_name: job.total === 1 ? `ДИ.${ext}` : 'ДИ_пакет_2026-11-02.zip',
        finished_at: '2026-11-02T09:05:00Z',
        expires_at: '2099-11-09T09:05:00Z', // далеко впереди: «Скачать» не пропадает с календарём
      })
      notifications.unshift({
        id: notifications.length + 1,
        kind: 'job_done',
        title: `ДИ сформированы: ${job.total}`,
        body: `${job.scope_label}, ${FORMAT_NAMES[job.format]}`,
        job_id: job.id,
        read: false,
        read_at: null,
        created_at: '2026-11-02T09:05:00Z',
        expires_at: '2099-11-09T09:05:00Z',
      })
    },
    seedJobs: (seeded) => {
      jobs = seeded.map((j) => ({ ...j }))
    },
  }

  /** Ответ на запрос юридических должностей и очереди; false — адрес не отсюда. */
  async function handle(route: Route, method: string, path: string, url: URL): Promise<boolean> {
    const request = route.request()
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body }).then(() => true)
    const fileBody = (name: string) =>
      route
        .fulfill({
          status: 200,
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          },
          body: Buffer.from('PK'),
        })
        .then(() => true)
    if (path === '/legal/positions' && method === 'GET') {
      // management_key (повторяется по числу ключей слитой должности) — связанные с ними
      const keys = url.searchParams.getAll('management_key')
      return json(
        keys.length > 0
          ? positions.filter((p) => keys.includes(p.management_key ?? ''))
          : positions,
      )
    }
    const position = /^\/legal\/positions\/(\d+)$/.exec(path)
    if (position) {
      const id = Number(position[1])
      const found =
        method === 'PATCH'
          ? link(id, (request.postDataJSON() as { management_key: string | null }).management_key)
          : positions.find((p) => p.id === id)
      return found ? json(detail(found)) : json({ detail: 'Юридическая должность не найдена' }, 404)
    }
    if (path === '/legal/unlinked' && method === 'GET') return json(unlinked())
    if (path === '/legal/imports/template.xlsx' && method === 'GET')
      return fileBody('Шаблон_связки_должностей.xlsx')
    if (path === '/legal/imports' && method === 'POST')
      return json({ report: linkReportFixture() }, 201)
    if (path === '/legal/jd-template' && method === 'GET') return json(jdTemplateFixture())
    if (path === '/legal/jd-template/versions' && method === 'GET') return json(jdVersionsFixture())
    if (path === '/jobs' && method === 'GET') {
      const flag = url.searchParams.get('active')
      const list = ranked().filter((j) =>
        flag === null
          ? true
          : (j.status === 'queued' || j.status === 'running') === (flag === 'true'),
      )
      return json(list)
    }
    if (path === '/jobs' && method === 'POST') {
      const body = request.postDataJSON() as Parameters<typeof createJob>[0]
      jobPosts.push(body)
      if (active().length >= 3) return json({ detail: 'Не больше 3 заданий в очереди' }, 409)
      const job = createJob(body)
      return job
        ? json(job, 201)
        : json({ detail: 'Нет юридических должностей для формирования' }, 422)
    }
    const jobAction = /^\/jobs\/([0-9a-f-]{36})\/(cancel|result)$/.exec(path)
    if (jobAction) {
      const job = jobs.find((j) => j.id === jobAction[1])
      if (!job) return json({ detail: 'Задание не найдено' }, 404)
      if (jobAction[2] === 'cancel' && method === 'POST') {
        if (job.status !== 'queued')
          return json({ detail: 'Отменить можно только задание в очереди' }, 409)
        Object.assign(job, { status: 'canceled', finished_at: '2026-11-02T09:02:00Z' })
        return json(ranked().find((j) => j.id === job.id))
      }
      if (jobAction[2] === 'result' && method === 'GET') {
        if (job.status !== 'done')
          return json({ detail: 'Задание не выполнено: результата нет' }, 409)
        return job.result_name
          ? fileBody(job.result_name)
          : json({ detail: 'Результат удалён' }, 410)
      }
    }
    if (path === '/notifications' && method === 'GET')
      return json({ unread: notifications.filter((n) => !n.read).length, items: notifications })
    if (path === '/notifications/read-all' && method === 'POST') {
      const unread = notifications.filter((n) => !n.read)
      unread.forEach((n) => Object.assign(n, { read: true, read_at: '2026-11-02T09:06:00Z' }))
      return json({ marked: unread.length })
    }
    const read = /^\/notifications\/(\d+)\/read$/.exec(path)
    if (read && method === 'POST') {
      const note = notifications.find((n) => n.id === Number(read[1]))
      if (!note) return json({ detail: 'Уведомление не найдено' }, 404)
      Object.assign(note, { read: true, read_at: '2026-11-02T09:06:00Z' })
      return json(note)
    }
    return false
  }
  return { mock, handle }
}

const flattenTree = (nodes: ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((n) => [n, ...flattenTree(n.children)])

/**
 * Перечень Застройщика с запускающим входом (спринт 35): у процесса-получателя связи с
 * `is_trigger` — `trigger_input`, как отдаёт сервер.
 */
function developerProcessTree(): ProcessNode[] {
  const tree = withDetails(processTreeFixture())
  const flat = flattenTree(tree)
  for (const f of processFlowsFixture()) {
    const target = f.is_trigger ? flat.find((p) => p.number === f.target_number) : undefined
    if (target)
      target.trigger_input = {
        flow_id: f.id,
        name: f.name,
        source_number: f.source_number,
        source_name: flat.find((p) => p.number === f.source_number)?.name ?? null,
        source_map_code: flat.find((p) => p.number === f.source_number)?.map_code ?? null,
        source_text: f.source_text,
      }
  }
  return tree
}

/** «Владельцы процессов»: сотрудник с 25 процессами, вакансия, группа «Не сопоставлены». */
function ownersFixture(contour: string) {
  if (contour === 'mc') return { import: null, rows: [], unmatched: [] }
  const many = Array.from({ length: 25 }, (_, i) => ({
    number: i === 0 ? '2.1' : `2.1.${i}`,
    name: `Синт-Очень длинное название процесса для проверки переноса строк в карточке номер ${i + 1}`,
  }))
  return {
    import: { id: 1, file_name: 'synt-org.xlsx', structure_date: null },
    rows: [
      {
        department: 'Синт-Департамент',
        block: 'Синт-Блок',
        position: 'Синт-Директор по строительству',
        owner_key: 'Синт-Департамент|Синт-Блок|Синт-Директор по строительству',
        keys: ['Синт-Департамент|Синт-Блок|Синт-Директор по строительству'],
        fio: 'Синт-Иванов И.И.',
        processes: many,
      },
      {
        department: 'Синт-Департамент',
        block: 'Синт-Блок',
        position: 'Синт-Руководитель проекта',
        owner_key: 'Синт-Департамент|Синт-Блок|Синт-Руководитель проекта',
        keys: ['Синт-Департамент|Синт-Блок|Синт-Руководитель проекта'],
        fio: null,
        processes: [{ number: '2.2.1', name: 'Технический надзор' }],
      },
    ],
    unmatched: [
      {
        owner: 'Синт-Внештатный эксперт',
        owner_key: null,
        processes: [{ number: '3', name: 'Синт-Обеспечение' }],
      },
    ],
  }
}

/** Синтетический BPMN с одной задачей «Синт-задача» (с диаграммой — чтобы отрисовался). */
export const SYNTH_BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" id="Defs" targetNamespace="http://example.invalid/bpmn">
  <bpmn:process id="P1" isExecutable="false">
    <bpmn:startEvent id="S1"/>
    <bpmn:task id="T1" name="Синт-задача"/>
    <bpmn:sequenceFlow id="F1" sourceRef="S1" targetRef="T1"/>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="D1">
    <bpmndi:BPMNPlane id="PL1" bpmnElement="P1">
      <bpmndi:BPMNShape id="S1_di" bpmnElement="S1"><dc:Bounds x="100" y="100" width="36" height="36"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="T1_di" bpmnElement="T1"><dc:Bounds x="200" y="78" width="100" height="80"/></bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="F1_di" bpmnElement="F1">
        <di:waypoint xmlns:di="http://www.omg.org/spec/DD/20100524/DI" x="136" y="118"/>
        <di:waypoint xmlns:di="http://www.omg.org/spec/DD/20100524/DI" x="200" y="118"/>
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`

/**
 * Синтетический BPMN со свёрнутым подпроцессом «Синт-подпроцесс»: у подпроцесса своя
 * диаграмма — bpmn-js показывает кнопку перехода внутрь и «хлебные крошки».
 */
export const SYNTH_BPMN_SUBPROCESS = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" id="Defs" targetNamespace="http://example.invalid/bpmn">
  <bpmn:process id="P1" name="Синт-процесс" isExecutable="false">
    <bpmn:startEvent id="S1"/>
    <bpmn:subProcess id="SP1" name="Синт-подпроцесс">
      <bpmn:task id="T2" name="Синт-шаг"/>
    </bpmn:subProcess>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="D1">
    <bpmndi:BPMNPlane id="PL1" bpmnElement="P1">
      <bpmndi:BPMNShape id="S1_di" bpmnElement="S1"><dc:Bounds x="100" y="100" width="36" height="36"/></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="SP1_di" bpmnElement="SP1" isExpanded="false"><dc:Bounds x="200" y="78" width="100" height="80"/></bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
  <bpmndi:BPMNDiagram id="D2">
    <bpmndi:BPMNPlane id="PL2" bpmnElement="SP1">
      <bpmndi:BPMNShape id="T2_di" bpmnElement="T2"><dc:Bounds x="100" y="100" width="100" height="80"/></bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>`

/** Схема процесса в памяти (спринт 53): вид, число загрузок через POST и текст BPMN. */
export interface DiagramStore {
  kind: 'bpmn' | 'pdf' | null
  uploads: string[]
  /** текст BPMN-файла; по умолчанию — SYNTH_BPMN */
  xml?: string
}

function diagramInfo(store: DiagramStore) {
  const bpmn = store.kind === 'bpmn'
  return {
    kind: store.kind,
    filename: bpmn ? 'Синт-схема.bpmn' : 'Синт-схема.pdf',
    size: bpmn ? SYNTH_BPMN.length : 1024,
    uploaded_at: '2026-12-15T10:00:00+03:00',
    uploaded_by: 'admin',
  }
}

/** Ответ мок-API на `/processes/{номер}/diagram[/file]`; false — адрес не схемы. */
export async function fulfillDiagram(
  route: Route,
  path: string,
  store: DiagramStore,
): Promise<boolean> {
  const match = /^\/processes\/[^/]+\/diagram(\/file)?$/.exec(path)
  if (!match) return false
  const method = route.request().method()
  if (match[1]) {
    if (!store.kind) {
      await route.fulfill({ status: 404, json: { detail: 'Схема не загружена' } })
    } else if (store.kind === 'bpmn') {
      await route.fulfill({
        status: 200,
        contentType: 'application/xml',
        body: store.xml ?? SYNTH_BPMN,
      })
    } else {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        body: Buffer.from('%PDF-1.4\n%%EOF\n'),
      })
    }
    return true
  }
  if (method === 'POST') {
    const text = route.request().postDataBuffer()?.toString('utf8') ?? ''
    const name = /filename="([^"]*)"/.exec(text)?.[1] ?? ''
    store.uploads.push(name)
    store.kind = name.endsWith('.pdf') ? 'pdf' : 'bpmn'
    await route.fulfill({ status: 200, json: diagramInfo(store) })
  } else if (method === 'DELETE') {
    store.kind = null
    await route.fulfill({ status: 204 })
  } else if (!store.kind) {
    await route.fulfill({ status: 404, json: { detail: 'Схема не загружена' } })
  } else {
    await route.fulfill({ status: 200, json: diagramInfo(store) })
  }
  return true
}

export interface MockedApi {
  missed: string[]
  /** Схема процесса (спринт 53): изначально не загружена */
  diagram: DiagramStore
  /** Настройки интерфейса пользователя в памяти (`table:<id>` → значение): переживают перезагрузку */
  prefs: Map<string, unknown>
  /** Тела PUT /me/ui-preferences/{key} по порядку */
  prefPuts: Array<{ key: string; body: unknown }>
  /** Юридические должности и очередь заданий (спринт 29) */
  legal: LegalMock
  /**
   * Процессная модель Застройщика в памяти (спринт 43): передачи и выходы; запросы на запись —
   * в `calls` («МЕТОД путь» и тело)
   */
  model: ModelStore & { calls: Array<{ call: string; body: unknown }> }
}

/** Подключает мок-роутер; `/auth/me` — администратор обоих контуров (вход выполнен). */
export async function mockApi(page: Page, { signedIn = true } = {}): Promise<MockedApi> {
  const legal = legalState()
  const state: MockedApi = {
    missed: [],
    diagram: { kind: null, uploads: [] },
    prefs: new Map(),
    prefPuts: [],
    legal: legal.mock,
    model: {
      flows: processFlowsFixture(),
      outputs: processOutputsFixture(),
      artifacts: processOutputsFixture().map((o) => artifact(o.artifact_id, o.name)),
      parties: [],
      calls: [],
    },
  }
  const writeModel = modelWrites(state.model)
  let authed = signedIn
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour'] ?? ''
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/login') {
      authed = true
      return route.fulfill({ status: 204 })
    }
    // изображения страницы входа пусты (спринт 47)
    if (path.startsWith('/public/images/')) return json({ detail: 'Не найдено' }, 404)
    if (path === '/auth/me') return authed ? json(ADMIN_USER) : json({ detail: 'Нужен вход' }, 401)
    // настройки столбцов таблиц (спринт 25): свои у пользователя, без контура
    if (path === '/me/ui-preferences' && method === 'GET')
      return json(
        [...state.prefs].map(([key, value]) => ({
          key,
          value,
          updated_at: '2026-10-20T10:00:00Z',
        })),
      )
    const pref = /^\/me\/ui-preferences\/(table:[a-z0-9._-]+)$/.exec(path)
    if (pref && method === 'PUT') {
      const body = request.postDataJSON() as unknown
      state.prefs.set(pref[1], body)
      state.prefPuts.push({ key: pref[1], body })
      return json({ key: pref[1], value: body, updated_at: '2026-10-20T10:00:00Z' })
    }
    if (pref && method === 'DELETE') {
      state.prefs.delete(pref[1])
      return route.fulfill({ status: 204 })
    }
    if (pref && method === 'GET') {
      const value = state.prefs.get(pref[1])
      return value
        ? json({ key: pref[1], value, updated_at: '2026-10-20T10:00:00Z' })
        : json({ detail: 'Не найдено' }, 404)
    }
    // юридические должности и очередь заданий (спринт 29): точные пути, без пересечений
    if (await legal.handle(route, method, path, url)) return
    // процессная модель Застройщика (спринт 43): чтение — из памяти, запись — как на сервере
    if (path === '/process-model' && method === 'GET') {
      const base = (GET[path] as (u: URL, c: string) => Record<string, unknown>)(url, contour)
      return json(
        contour === 'mc'
          ? base
          : {
              ...base,
              flows: state.model.flows,
              outputs: state.model.outputs,
              artifacts: state.model.artifacts,
              parties: state.model.parties,
            },
      )
    }
    if (path.startsWith('/process-model/') && method !== 'GET') {
      const body = request.postDataJSON() as unknown
      const reply = writeModel(method, path, body)
      if (reply) {
        state.model.calls.push({ call: `${method} ${path}`, body })
        return reply.status === 204
          ? route.fulfill({ status: 204 })
          : json(reply.body, reply.status)
      }
    }
    // шаблоны и примеры загрузок (спринт 54); примеров матрицы и запроса в УК нет
    const example = /^\/imports\/examples\/([a-z-]+)$/.exec(path)?.[1]
    const fileName = example ? `Пример_${example}.xlsx` : TEMPLATE_FILES[path]
    if (fileName && method === 'GET') {
      if (contour === 'mc' && (example === 'fm' || example === 'request'))
        return json({ detail: 'В этом контуре примера нет' }, 404)
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        },
        body: Buffer.from('PK'),
      })
    }
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    if (path === '/risk/imports/v3' && method === 'POST') return json(riskImportFixture(), 201)
    const position = /^\/positions\/([^/]+)$/.exec(path)
    // окно должности (спринт 27): процессы с ролями из карточки процесса и матрицы
    if (position && method === 'GET')
      return json({
        ...positionDetail(decodeURIComponent(position[1])),
        processes: POSITION_PROCESSES,
      })
    // риски должности (спринт 27, только УК): без ФИО
    if (/^\/risk\/positions\/.+\/risks$/.test(path) && method === 'GET') return json(POSITION_RISKS)
    if (/^\/processes\/[^/]+\/positions$/.test(path))
      return json([
        { key: 'inspector', name: 'Инспектор', department: 'ТН', block: null, role: 'owner' },
      ])
    // редактор карты (спринт 33): выгрузка в Excel, следующий номер, состав ветки перед удалением
    if (path === '/processes/export/xlsx' && method === 'GET')
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Карта_процессов-05122026.xlsx')}`,
        },
        body: Buffer.from('PK'),
      })
    if (path === '/processes/next-number' && method === 'GET') {
      const parent = url.searchParams.get('parent')
      // подсказка кода (спринт 34): процессу в типе — свободная буква, иначе — нет
      return json({
        parent_number: parent,
        number: parent ? `${parent}.9` : '4',
        map_code: parent && !parent.includes('.') ? 'Б' : null,
      })
    }
    const impact = /^\/processes\/([^/]+)\/impact$/.exec(path)
    if (impact && method === 'GET')
      return json({
        number: decodeURIComponent(impact[1]),
        processes: 2,
        subprocesses: 1,
        maturity_assessments: 1,
        it_assessments: 1,
        it_systems: 0,
        documents: 2,
        edits: 1,
        fm_rows: 3,
        risks: contour === 'mc' ? 1 : 0,
        flows: contour === 'mc' ? 0 : 6,
      })
    // карточка процесса (спринты 26–27): история правок, правка, поиск сотрудников (вымышленные ФИО)
    const edits = /^\/processes\/([^/]+)\/history$/.exec(path)
    if (edits) return json(processEditsFixture())
    const patched = /^\/processes\/([^/]+)$/.exec(path)
    // карточка процесса: GET /processes/{number} (roles_meta с «выбрано через»)
    if (patched && method === 'GET' && !['tree', 'owners'].includes(patched[1])) {
      const tree = contour === 'mc' ? mcProcessTreeFixture() : processTreeFixture()
      const found = flattenTree(tree).find((p) => p.number === decodeURIComponent(patched[1]))
      return found ? json(found) : json({ detail: 'Бизнес-процесс не найден' }, 404)
    }
    if (patched && method === 'PATCH') {
      const tree = contour === 'mc' ? mcProcessTreeFixture() : processTreeFixture()
      const found = flattenTree(tree).find((p) => p.number === decodeURIComponent(patched[1]))
      return found
        ? json({ ...found, ...(request.postDataJSON() as object) })
        : json({ detail: 'Бизнес-процесс не найден' }, 404)
    }
    // окно должности (спринт 30): подчинение без ФИО
    if (path === '/orgchart/subordination') return json(subordinationFixture())
    if (path === '/orgchart/people') return json(url.searchParams.get('q') ? PEOPLE : [])
    // выбор роли процесса и документы процесса (спринт 27)
    if (path === '/orgchart/positions-tree') return json(positionsTreeFixture())
    if (/^\/processes\/[^/]+\/links$/.test(path) && method === 'GET')
      return json(processLinksFixture())
    if (await fulfillDiagram(route, path, state.diagram)) return
    const history = /^\/processes\/([^/]+)\/(maturity|it)\/history$/.exec(path)
    if (history)
      return json(history[2] === 'it' ? itHistoryFixture(history[1]) : historyFixture(history[1]))
    if (method === 'GET' && path in GET) {
      const body = GET[path]
      return json(typeof body === 'function' ? body(url, contour) : body)
    }
    state.missed.push(`${method} ${path}`)
    return json({ detail: 'Не найдено' }, 404)
  })
  return state
}
