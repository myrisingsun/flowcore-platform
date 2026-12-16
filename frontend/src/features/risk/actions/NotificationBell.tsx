import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  RAK,
  readAllNotifications,
  readNotification,
  type RiskNotification,
} from '../../../api/riskActions'
import { Button } from '../../../components'
import { cx } from '../../../components/cx'
import { useContourPath } from '../../contour/useContour'
import { dateTimeRu } from '../matrix/model'
import { ErrorLine } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import styles from './Actions.module.css'
import { useCanEdit } from '../../useCanEdit'

/** Ссылка из уведомления: мероприятие или риск по коду в payload. */
function PayloadLink({
  payload,
  onNavigate,
}: {
  payload: RiskNotification['payload']
  onNavigate?: () => void
}) {
  const path = useContourPath()
  const action = typeof payload.action_code === 'string' ? payload.action_code : ''
  const risk = typeof payload.risk_code === 'string' ? payload.risk_code : ''
  if (!action && !risk) return null
  const to = action ? `/risk-actions/${action}` : `/risks/${risk}`
  return (
    <Link to={path(to)} onClick={onNavigate}>
      {`Открыть ${action || risk}`}
    </Link>
  )
}

export function FeedPanel({
  items,
  unread,
  error,
  onNavigate,
}: {
  items: RiskNotification[]
  unread: number
  error: unknown
  onNavigate?: () => void
}) {
  // Отметка «прочитано» общая на контур (read_at одно на уведомление) — только администратор
  // и пользователь; гость ленту рисков только читает (ADR-22).
  const canEdit = useCanEdit()
  const path = useContourPath()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: RAK.notifications })
  const readOne = useMutation({ mutationFn: readNotification, onSuccess: refresh })
  const readAll = useMutation({ mutationFn: readAllNotifications, onSuccess: refresh })
  return (
    <>
      <div className={styles.feedHead}>
        <span className="label">{unread > 0 ? `Непрочитанных: ${unread}` : 'Всё прочитано'}</span>
        {canEdit ? (
          <Button
            variant="text"
            disabled={unread === 0 || readAll.isPending}
            onClick={() => readAll.mutate()}
          >
            Прочитать все
          </Button>
        ) : null}
      </div>
      <ErrorLine error={error ?? readOne.error ?? readAll.error} />
      {items.length === 0 ? (
        <p className={matrixStyles.meta}>Уведомлений нет</p>
      ) : (
        <ul className={styles.feedList}>
          {items.map((item) => (
            <li key={item.id} className={cx(styles.feedItem, !item.read && styles.unread)}>
              <span className={styles.feedTitle}>{item.title}</span>
              <span className={styles.feedBody}>{item.body}</span>
              <span className={matrixStyles.toolbar}>
                <span className={matrixStyles.meta}>{dateTimeRu(item.created_at)}</span>
                <PayloadLink payload={item.payload} onNavigate={onNavigate} />
                {item.read || !canEdit ? null : (
                  <Button
                    variant="text"
                    aria-label={`Отметить прочитанным: ${item.title}`}
                    disabled={readOne.isPending}
                    onClick={() => readOne.mutate(item.id)}
                  >
                    Прочитано
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {onNavigate ? (
        <Link to={path('/risk-notifications')} onClick={onNavigate}>
          Все уведомления и настройки
        </Link>
      ) : null}
    </>
  )
}
