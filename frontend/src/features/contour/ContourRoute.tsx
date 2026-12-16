import type { ReactNode } from 'react'
import { Navigate, useLocation, useParams } from 'react-router-dom'
import { getContour, isContourCode, MC_CALC_STUB, setContour } from '../../api/contour'
import { Button, Card } from '../../components'
import { AppLayout } from '../../layout/AppLayout'
import { PlaceholderPage } from '../../pages/PlaceholderPage'
import { useLogout, useMe } from '../auth/useAuth'
import { useIsServiceAdmin } from '../useCanEdit'
import { useContour } from './useContour'

/**
 * Маршрут `/:contour/*`. Контур из URL проверяется по ролям пользователя (GET /auth/me):
 * старый адрес без контура (`/requests`) дополняется контуром по умолчанию, недоступный
 * контур заменяется на первый доступный.
 */
export function ContourRoute() {
  const { contour } = useParams()
  const { pathname, search } = useLocation()
  const { data: user } = useMe()
  if (!user) return null

  const available = user.contours.map((item) => item.code)
  if (available.length === 0) return <NoContour />
  if (!isContourCode(contour) || !available.includes(contour)) {
    const rest = isContourCode(contour) ? pathname.slice(contour.length + 1) : pathname
    return <Navigate to={`/${available[0]}${rest}${search}`} replace />
  }

  // Записываем до рендера разделов: их ключи кэша и заголовок X-Contour берут контур отсюда.
  setContour(contour)
  return <AppLayout />
}

/**
 * Корень «/» — главная контура: последнего выбранного в этой вкладке (контур из адреса,
 * без хранения), иначе первого доступного пользователю.
 */
export function RootRedirect() {
  const { data: user } = useMe()
  if (!user) return null
  const available = user.contours.map((item) => item.code)
  if (available.length === 0) return <NoContour />
  const last = getContour()
  const target = last && available.includes(last) ? last : available[0]
  return <Navigate to={`/${target}`} replace />
}

/** Неизвестный раздел внутри контура — главная контура. */
export function ContourHome() {
  const { path } = useContour()
  return <Navigate to={path('')} replace />
}

/** Раздел администратора сервиса («Пользователи», ADR-22): остальным — главная контура. */
export function ServiceAdminOnly({ children }: { children: ReactNode }) {
  const isServiceAdmin = useIsServiceAdmin()
  const { path } = useContour()
  if (isServiceAdmin) return children
  return <Navigate to={path('')} replace />
}

/** Раздел расчёта: в контуре без методики (УК) — заглушка вместо экрана. */
export function CalcOnly({ title, children }: { title: string; children: ReactNode }) {
  const { calcEnabled, name } = useContour()
  if (calcEnabled) return children
  return (
    <PlaceholderPage
      eyebrow={name}
      title={title}
      description={MC_CALC_STUB}
      sprint="Расчёт численности УК появится в спринте 14."
    />
  )
}

function NoContour() {
  const logout = useLogout()
  return (
    <Card>
      <p role="alert">Нет доступа ни к одному контуру. Обратитесь к администратору сервиса.</p>
      <Button variant="text" onClick={() => logout.mutate()}>
        Выйти
      </Button>
    </Card>
  )
}
