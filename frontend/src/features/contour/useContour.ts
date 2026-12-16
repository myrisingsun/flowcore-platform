import { useParams } from 'react-router-dom'
import { CALC_ENABLED, isContourCode, RISK_ENABLED, type ContourCode } from '../../api/contour'
import type { Role } from '../../api/auth'
import { useMe } from '../auth/useAuth'
import { useServiceNames } from '../settings/useServiceNames'

export interface ContourInfo {
  code: ContourCode
  name: string
  /** Короткое название — на переключателе */
  shortName: string
  /** Название организации контура; `null` — не задано */
  orgName: string | null
  /** Роль пользователя в текущем контуре; права считаются только по ней. */
  role: Role | undefined
  /** В контуре загружена методика расчёта: доступны расчёт, драйверы и документы. */
  calcEnabled: boolean
  /** В контуре есть модуль рисков (ADR-09): загрузка матрицы и раздел «Риски». */
  riskEnabled: boolean
  /** Адрес раздела в текущем контуре: path('/requests') → '/developer/requests'. */
  path: (to: string) => string
}

/** Код контура из URL (`/:contour/...`); вне маршрута контура — «Застройщик». */
function useContourCode(): ContourCode {
  const { contour } = useParams()
  return isContourCode(contour) ? contour : 'developer'
}

/** Адрес раздела в текущем контуре: path('/requests') → '/developer/requests'. */
export function useContourPath(): (to: string) => string {
  const code = useContourCode()
  return (to) => `/${code}${to}`
}

/** Текущий контур и роль пользователя в нём. */
export function useContour(): ContourInfo {
  const code = useContourCode()
  const path = useContourPath()
  const { data: user } = useMe()
  const names = useServiceNames()
  const label = names.contourLabel(code)
  return {
    code,
    name: label.name,
    shortName: label.short,
    orgName: names.orgName(code),
    role: user?.contours.find((item) => item.code === code)?.role,
    calcEnabled: CALC_ENABLED[code],
    riskEnabled: RISK_ENABLED[code],
    path,
  }
}
