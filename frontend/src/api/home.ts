import { apiFetch } from './client'
import { scoped } from './contour'

import type { components } from './schema'

type S = components['schemas']

export type HomeSummary = S['HomeSummaryOut']
export type HomeRequests = S['HomeRequestsOut']
export type HomeRequestItem = S['HomeRequestItem']
export type HomeStructure = S['HomeStructureOut']
export type HomeProcesses = S['HomeProcessesOut']
export type HomeItSystems = S['HomeItSystemsOut']
export type HomeAudit = S['HomeAuditOut']
export type HomeRisks = S['HomeRisksOut']
export type HomeRiskRegister = S['HomeRiskRegisterOut']
export type HomeHeatCell = S['HomeHeatCell']
export type HomeExecution = S['HomeExecutionOut']
export type HomeMyTasks = S['HomeMyTasksOut']
export type HomeNotifications = S['HomeNotificationsOut']
export type HomeCommittee = S['HomeCommitteeOut']
export type HomeMeeting = S['HomeMeeting']
export type HomeLinking = S['HomeLinkingOut']
export type Readiness = S['ReadinessOut']
export type ReadinessStep = S['ReadinessStepOut']

/** Ключ кэша главной: первый элемент — контур (сводки контуров не смешиваются). */
export const HK = {
  get summary() {
    return scoped('home', 'summary')
  },
  get readiness() {
    return scoped('home', 'readiness')
  },
}

/** Сводка главной контура (GET /home/summary): блоки с available/error, без ФИО. */
export const fetchHomeSummary = () => apiFetch<HomeSummary>('/home/summary')

/** Состояние заполнения контура (GET /home/readiness): шаги по порядку, счётчики и даты. */
export const fetchReadiness = () => apiFetch<Readiness>('/home/readiness')
