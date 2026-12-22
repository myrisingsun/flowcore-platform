import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorText, patchPosition, QK, type Position } from '../../api/reference'
import { useToast } from '../../components'
import styles from './Structure.module.css'

/**
 * «Участвует в расчёте» (`is_active`): загрузка оргструктуры создаёт должности выключенными.
 * Сохраняется сразу и отдельно от формы: включить должность можно, даже если её норматив не задан.
 */
export function ParticipationSwitch({
  position,
  canEdit,
}: {
  position: Position
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const save = useMutation({
    mutationFn: (is_active: boolean) => patchPosition(position.key, { is_active }),
    onSuccess: async (_data, is_active) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.position(position.key) }),
        queryClient.invalidateQueries({ queryKey: QK.tree }),
        queryClient.invalidateQueries({ queryKey: QK.drivers }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show(is_active ? 'Должность участвует в расчёте' : 'Должность исключена из расчёта')
    },
  })
  return (
    <div>
      <label className={styles.participation}>
        <input
          type="checkbox"
          checked={save.isPending ? save.variables : position.is_active}
          disabled={!canEdit}
          aria-describedby="participation-hint"
          onChange={(event) => {
            if (!save.isPending) save.mutate(event.target.checked)
          }}
        />
        Участвует в расчёте
      </label>
      <p id="participation-hint" className={styles.meta}>
        Действует для новых расчётов, выполненные не меняются.
      </p>
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
    </div>
  )
}
