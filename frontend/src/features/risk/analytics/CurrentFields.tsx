import matrixStyles from '../matrix/Risk.module.css'
import { currentFieldsNote } from './model'

/** Пометка режима «снимок»: показатели и измерения, взятые на сегодня. */
export function CurrentFields({ fields }: { fields: string[] }) {
  const note = currentFieldsNote(fields)
  if (!note) return null
  return (
    <p className={matrixStyles.hint} role="note">
      {note}
    </p>
  )
}
