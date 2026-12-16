import { useState } from 'react'
import { errorText } from '../api/reference'
import { useToast } from '../components'

/** Скачивание файла (fetch + blob): флаг ожидания и текст ошибки во всплывающем сообщении. */
export function useDownload() {
  const toast = useToast()
  const [pending, setPending] = useState(false)
  const run = async (download: () => Promise<void>) => {
    setPending(true)
    try {
      await download()
    } catch (error) {
      toast.show(errorText(error))
    } finally {
      setPending(false)
    }
  }
  return { pending, run }
}
