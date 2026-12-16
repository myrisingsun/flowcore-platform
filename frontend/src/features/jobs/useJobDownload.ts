import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError } from '../../api/client'
import { downloadJobResult, JK } from '../../api/jobs'
import { useDownload } from '../useDownload'

/**
 * Скачивание результата задания (fetch + blob, useDownload). 410 — результат удалён (срок
 * хранения 7 дней истёк или файла нет): задание отмечается, «Скачать» у него больше не
 * показывается; 409 — задание ещё не выполнено. Текст сервера — во всплывающем сообщении,
 * списки заданий перечитываются.
 */
export function useJobDownload() {
  const { pending, run } = useDownload()
  const queryClient = useQueryClient()
  const [gone, setGone] = useState<string[]>([])
  return {
    pending,
    isGone: (id: string) => gone.includes(id),
    run: (id: string, name: string | null) =>
      run(async () => {
        try {
          await downloadJobResult(id, name)
        } catch (error) {
          if (error instanceof ApiError && (error.status === 409 || error.status === 410)) {
            if (error.status === 410) setGone((current) => [...current, id])
            void queryClient.invalidateQueries({ queryKey: JK.all })
          }
          throw error
        }
      }),
  }
}
