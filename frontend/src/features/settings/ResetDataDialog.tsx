import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { DK, resetData, type DataResetIn } from '../../api/serviceData'
import { Button, Input, Modal, useToast } from '../../components'
import { useContour } from '../contour/useContour'
import styles from './Settings.module.css'

const WORD = 'ОЧИСТИТЬ'

const TITLES: Record<DataResetIn['mode'], string> = {
  empty: 'Очистить данные?',
  demo: 'Очистить и заполнить примером?',
}
const CONFIRM: Record<DataResetIn['mode'], string> = {
  empty: 'Очистить',
  demo: 'Очистить и заполнить',
}
const DONE: Record<DataResetIn['mode'], string> = {
  empty: 'Данные очищены',
  demo: 'Данные очищены, загружен пример',
}

const errorText = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось очистить данные. Попробуйте ещё раз.'

/**
 * Подтверждение очистки: слово «ОЧИСТИТЬ» (сервер сверяет после обрезки пробелов — уходит
 * обрезанное). Пока идёт запрос, окно не закрывается. После успеха кэш (кроме `auth`) сбрасывается
 * и открывается главная. Введённое слово — только в состоянии компонента.
 */
export function ResetDataDialog({
  mode,
  onClose,
}: {
  mode: DataResetIn['mode']
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const { path } = useContour()
  const [word, setWord] = useState('')
  const confirm = word.trim()

  const reset = useMutation({
    mutationFn: resetData,
    onSuccess: () => {
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'auth' })
      navigate(path(''))
      toast.show(DONE[mode])
    },
    // очистка могла пройти, а загрузка примера — упасть: счётчики — заново с сервера
    onError: () => queryClient.invalidateQueries({ queryKey: DK.state }),
  })

  return (
    <Modal
      open
      title={TITLES[mode]}
      onClose={reset.isPending ? () => {} : onClose}
      actions={
        <>
          <Button variant="text" disabled={reset.isPending} onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={confirm !== WORD || reset.isPending}
            onClick={() => reset.mutate({ mode, confirm })}
          >
            {reset.isPending ? 'Очищаем…' : CONFIRM[mode]}
          </Button>
        </>
      }
    >
      <p>
        Будут удалены все данные обоих контуров: оргструктура, процессы и процессная модель, заявки
        и расчёты, риски, ИТ-системы, юридические должности, журнал изменений.
      </p>
      <p>Сохранятся пользователи, настройки сервиса, логотипы и фото.</p>
      <p>Действие необратимо. Перед очисткой снимите резервную копию базы.</p>
      {mode === 'demo' ? <p>После очистки загрузится пример — вымышленная организация.</p> : null}
      <Input
        label={`Введите ${WORD}`}
        autoComplete="off"
        value={word}
        onChange={(event) => setWord(event.target.value)}
      />
      {reset.error ? (
        <p role="alert" className={styles.error}>
          {errorText(reset.error)}
        </p>
      ) : null}
    </Modal>
  )
}
