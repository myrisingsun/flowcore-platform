import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { LoginPage } from './features/auth/LoginPage'
import { ProtectedRoute } from './features/auth/ProtectedRoute'
import {
  CalcOnly,
  ContourHome,
  ContourRoute,
  RootRedirect,
  ServiceAdminOnly,
} from './features/contour/ContourRoute'
import { AuditPage } from './features/audit/AuditPage'
import { DriversPage } from './features/drivers/DriversPage'
import { ImportsPage } from './features/imports/ImportsPage'
import { StructurePage } from './features/structure/StructurePage'
import { RequestFormPage } from './features/requests/RequestFormPage'
import { RequestsPage } from './features/requests/RequestsPage'
import { ComparePage } from './features/requests/ComparePage'
import { ResultPage } from './features/requests/ResultPage'
import { OrgchartPage } from './features/orgchart/OrgchartPage'
import { LegalPositionsPage } from './features/legal/LegalPositionsPage'
import { JobsPage } from './features/jobs/JobsPage'
import { ProcessesPage } from './features/processes/ProcessesPage'
import { ProcessOwnersPage } from './features/process-owners/ProcessOwnersPage'
import { ProcessDictionariesPage } from './features/process-dictionaries/ProcessDictionariesPage'
import { ProcessModelPage } from './features/process-model/ProcessModelPage'
import { MaturityPage } from './features/maturity/MaturityPage'
import { ItSystemsPage } from './features/it/ItSystemsPage'
import { ItMaturityPage } from './features/it/ItMaturityPage'
import { MethodologyPage } from './features/risk/methodology/MethodologyPage'
import { RegisterPage } from './features/risk/matrix/RegisterPage'
import { RiskCardPage } from './features/risk/matrix/RiskCardPage'
import { CommitteePage } from './features/risk/matrix/CommitteePage'
import { MeetingPage } from './features/risk/matrix/MeetingPage'
import { ChecklistPage, GradeRulesPage } from './features/risk/matrix/RegistersPage'
import { FlagsPage, QuestionsPage } from './features/risk/matrix/QualityPages'
import { ExportPage } from './features/risk/export/ExportPage'
import { LinkingPage } from './features/risk/linking/LinkingPage'
import { ReferencesPage } from './features/risk/linking/ReferencesPage'
import { ProcessRisksPage } from './features/risk/linking/ProcessRisksPage'
import { SlicesPage } from './features/risk/linking/SlicesPage'
import { AnalyticsPage } from './features/risk/analytics/AnalyticsPage'
import { ActionsRegisterPage } from './features/risk/actions/ActionsRegisterPage'
import { ActionCardPage } from './features/risk/actions/ActionCardPage'
import { UnassignedPage } from './features/risk/actions/UnassignedPage'
import { MyTasksPage } from './features/risk/actions/MyTasksPage'
import { NotificationsPage } from './features/risk/actions/NotificationsPage'
import { SettingsPage } from './features/settings/SettingsPage'
import { UsersPage } from './features/users/UsersPage'

/** Главная контура (дашборд) — отдельный чанк. */
const HomePage = lazy(() => import('./features/home/HomePage'))
/** «Начало работы» — отдельный чанк: тексты страницы. */
const GuidePage = lazy(() => import('./features/guide/GuidePage'))

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        {/* Старые адреса без контура (/requests) обрабатывает ContourRoute: ':contour' = 'requests'. */}
        <Route index element={<RootRedirect />} />
        <Route path=":contour" element={<ContourRoute />}>
          <Route
            index
            element={
              <Suspense fallback={null}>
                <HomePage />
              </Suspense>
            }
          />
          <Route
            path="guide"
            element={
              <Suspense fallback={null}>
                <GuidePage />
              </Suspense>
            }
          />
          <Route path="requests" element={<RequestsPage />} />
          <Route
            path="requests/new"
            element={
              <CalcOnly title="Новый запрос">
                <RequestFormPage />
              </CalcOnly>
            }
          />
          <Route path="requests/:id/edit" element={<RequestFormPage />} />
          <Route path="requests/:id/result" element={<ResultPage />} />
          <Route path="versions/:versionId" element={<ResultPage />} />
          <Route
            path="compare"
            element={
              <CalcOnly title="Сравнение">
                <ComparePage />
              </CalcOnly>
            }
          />
          <Route path="structure" element={<StructurePage />} />
          <Route path="orgchart" element={<OrgchartPage />} />
          <Route path="legal" element={<LegalPositionsPage />} />
          <Route
            path="drivers"
            element={
              <CalcOnly title="Драйверы">
                <DriversPage />
              </CalcOnly>
            }
          />
          <Route path="imports" element={<ImportsPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="branding" element={<Navigate to=".." relative="path" replace />} />
          <Route
            path="settings"
            element={
              <ServiceAdminOnly>
                <SettingsPage />
              </ServiceAdminOnly>
            }
          />
          <Route
            path="users"
            element={
              <ServiceAdminOnly>
                <UsersPage />
              </ServiceAdminOnly>
            }
          />
          <Route path="processes" element={<ProcessesPage />} />
          <Route path="process-owners" element={<ProcessOwnersPage />} />
          <Route path="process-model" element={<ProcessModelPage section="model" />} />
          <Route path="raci" element={<ProcessModelPage section="raci" />} />
          <Route path="process-dictionaries" element={<ProcessDictionariesPage />} />
          <Route path="maturity" element={<MaturityPage />} />
          <Route path="it-systems" element={<ItSystemsPage />} />
          <Route path="it-maturity" element={<ItMaturityPage />} />
          <Route path="methodology" element={<MethodologyPage />} />
          <Route path="risks" element={<RegisterPage />} />
          <Route path="risks/:code" element={<RiskCardPage />} />
          <Route path="committee" element={<CommitteePage />} />
          <Route path="committee/:meetingId" element={<MeetingPage />} />
          <Route path="checklist" element={<ChecklistPage />} />
          <Route path="grade-rules" element={<GradeRulesPage />} />
          <Route path="flags" element={<FlagsPage />} />
          <Route path="questions" element={<QuestionsPage />} />
          <Route path="risk-exports" element={<ExportPage />} />
          <Route path="linking" element={<LinkingPage />} />
          <Route path="risk-references" element={<ReferencesPage />} />
          <Route path="risk-processes" element={<ProcessRisksPage />} />
          <Route path="risk-slices" element={<SlicesPage />} />
          <Route path="risk-analytics" element={<AnalyticsPage />} />
          <Route path="risk-actions" element={<ActionsRegisterPage />} />
          <Route path="risk-actions/:code" element={<ActionCardPage />} />
          <Route path="risk-unassigned" element={<UnassignedPage />} />
          <Route path="my-tasks" element={<MyTasksPage />} />
          <Route path="risk-notifications" element={<NotificationsPage />} />
          <Route path="*" element={<ContourHome />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
