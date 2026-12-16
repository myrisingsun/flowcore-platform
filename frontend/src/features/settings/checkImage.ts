const TYPES = ['image/png', 'image/jpeg']

/** Проверка файла до отправки: тип и размер; иначе текст ошибки. Если браузер не определил тип
 * (пустой `type`), решает расширение .jpg / .jpeg / .png; содержимое всё равно проверяет сервер. */
export function checkImage(file: File, limitMb: number): string | null {
  const known = file.type ? TYPES.includes(file.type) : /\.(jpe?g|png)$/i.test(file.name)
  if (!known) return 'Допустимы только PNG и JPEG.'
  if (file.size > limitMb * 1024 * 1024) return `Файл больше ${limitMb} МБ.`
  return null
}
