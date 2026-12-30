import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { fillRolesFromMatrix, PMK, type RolesFill } from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Modal } from '../../components'
import { plural } from '../home/format'
import styles from './Processes.module.css'

/** Процессов в списке до «Показать все». */
const SHOWN = 10

const rolesText = (n: number) => `${n} ${plural(n, ['роль', 'роли', 'ролей'])}`
const processesText = (n: number) => `${n} ${plural(n, ['процессе', 'процессах', 'процессах'])}`

/** Роли по процессам, в порядке ответа. */
function byProcess(items: RolesFill['items']) {
  const groups = new Map<string, { name: string; positions: { key: string; label: string }[] }>()
  for (const item of items) {
    const group = groups.get(item.process_number) ?? { name: item.process_name, positions: [] }
    group.positions.push({ key: item.position_key, label: item.label })
    groups.set(item.process_number, group)
  }
  return [...groups]
}

function FillList({ items }: { items: RolesFill['items'] }) {
  const [all, setAll] = useState(false)
  const groups = byProcess(items)
  return (
    <>
      <ul className={styles.fillList} aria-label="Добавляемые роли">
        {(all ? groups : groups.slice(0, SHOWN)).map(([number, { name, positions }]) => (
          <li key={number} className={styles.fillItem}>
            {number} {name}
            <ul className={styles.fillPositions}>
              {positions.map((p) => (
                <li key={p.key}>{p.label}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {groups.length > SHOWN ? (
        <div>
          <Button variant="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Свернуть список' : `Показать все процессы: ${groups.length}`}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** Что из матрицы не попадёт в роли — обычными словами; нулевые счётчики не показываются. */
function Skipped({ fill }: { fill: RolesFill }) {
  const lines = [
    [fill.rows_unlinked, 'Строки матрицы, у которых нет должности в справочнике'],
    [fill.positions_missing, 'Должности матрицы, которых нет в текущей оргструктуре'],
    [fill.processes_missing, 'Номера процессов из матрицы, которых нет в карте'],
    [fill.type_links, 'Записи матрицы о типах процессов — у типа ролей нет'],
  ] as const
  const shown = lines.filter(([n]) => n > 0)
  if (shown.length === 0) return null
  return (
    <div className={styles.muted}>
      <p>Не войдут в заполнение:</p>
      <ul className={styles.fillPositions} aria-label="Не войдут в заполнение">
        {shown.map(([n, text]) => (
          <li key={text}>
            {text}: {n}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * «Заполнить из функциональной матрицы» (спринт 57, ADR-46): разовое действие над всей картой с
 * предпросмотром. Добавляется только «участвует» и только должностям без роли в процессе; сервер
 * при применении считает набор заново, поэтому итог — из его ответа.
 */
export function FillRolesDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const preview = useQuery({
    queryKey: PMK.rolesFill,
    queryFn: () => fillRolesFromMatrix(true),
    gcTime: 0,
    staleTime: Infinity,
  })
  const fill = useMutation({
    mutationFn: () => fillRolesFromMatrix(false),
    // итог — сразу, карта и карточки перечитываются в фоне
    onSuccess: () => {
      void invalidateProcessData(queryClient)
    },
  })
  const data = preview.data
  const done = fill.data
  // «Добавить роли» после записи исчезает
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (done) closeButton.current?.focus()
  }, [done])
  // запись не прервать: до ответа окно не закрывается (Esc, фон, «Отмена»)
  const close = () => {
    if (!fill.isPending) onClose()
  }
  return (
    <Modal
      open
      wide
      title="Заполнить роли из функциональной матрицы"
      onClose={close}
      actions={
        <>
          <Button ref={closeButton} variant="text" disabled={fill.isPending} onClick={close}>
            {done ? 'Закрыть' : 'Отмена'}
          </Button>
          {done ? null : (
            <Button
              disabled={!data || data.roles === 0 || fill.isPending}
              onClick={() => fill.mutate()}
            >
              {fill.isPending ? 'Добавляем…' : 'Добавить роли'}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.fillStack}>
        {done ? (
          <p role="status">
            {done.roles > 0
              ? `Добавлено: ${rolesText(done.roles)} «Участвует» в ${processesText(done.processes)}.`
              : 'Ничего не добавлено: пока окно было открыто, эти роли уже появились.'}
          </p>
        ) : preview.error ? (
          <p role="alert" className={styles.error}>
            {errorText(preview.error)}
          </p>
        ) : !data ? (
          <p className={styles.muted}>Считаем, что добавится…</p>
        ) : (
          <>
            {data.roles > 0 ? (
              <>
                <p>
                  Добавится {rolesText(data.roles)} «Участвует» в {processesText(data.processes)}.
                  Введённые роли не изменятся: должность, у которой уже есть роль в процессе,
                  пропускается.
                </p>
                <p className={styles.muted}>
                  Одна строка матрицы может относиться к нескольким должностям — роль получит
                  каждая. Лишнее уберите в карточке процесса, на вкладке «Этапы и роли».
                </p>
              </>
            ) : (
              <p role="status">
                Добавлять нечего: у всех участников из матрицы, которых можно сопоставить с
                оргструктурой и картой, уже есть роли — или матрица не загружена.
              </p>
            )}
            <Skipped fill={data} />
            {data.roles > 0 ? <FillList items={data.items} /> : null}
          </>
        )}
        {fill.error ? (
          <p role="alert" className={styles.error}>
            {errorText(fill.error)}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
