import { CONTOUR_LABELS, type ContourCode } from '../../api/contour'
import { useMe } from '../auth/useAuth'

/** Запасное название сервиса, пока `/auth/me` не загружен. */
export const DEFAULT_SERVICE_NAME = 'Расчёт численности'

export interface ServiceNames {
  serviceName: string
  contourLabel: (code: ContourCode) => { name: string; short: string }
  /** Название организации контура; `null` — не задано */
  orgName: (code: ContourCode) => string | null
}

/** Названия сервиса, контуров и организаций из настроек (`/auth/me`); запасные — `CONTOUR_LABELS`. */
export function useServiceNames(): ServiceNames {
  const { data: user } = useMe()
  const find = (code: ContourCode) => user?.contours.find((item) => item.code === code)
  return {
    serviceName: user?.service_name || DEFAULT_SERVICE_NAME,
    contourLabel: (code) => {
      const item = find(code)
      return {
        name: item?.name ?? CONTOUR_LABELS[code].name,
        short: item?.short_name ?? CONTOUR_LABELS[code].short,
      }
    },
    orgName: (code) => find(code)?.org_name || null,
  }
}
