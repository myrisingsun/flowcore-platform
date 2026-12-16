import { createContext, useContext, useEffect, useRef } from 'react'

/**
 * Отложенный ввод (текстовые фильтры с паузой 300 мс) внутри выдвижной панели фильтров:
 * по «Применить» панель вызывает зарегистрированные функции, и последний ввод попадает
 * в черновик до применения. Вне панели — ничего не делает.
 */
export type FlushRegistry = Set<() => void>

export const FlushContext = createContext<FlushRegistry | null>(null)

export function useFlushOnApply(flush: () => void): void {
  const registry = useContext(FlushContext)
  const latest = useRef(flush)
  useEffect(() => {
    latest.current = flush
  })
  useEffect(() => {
    if (!registry) return
    const run = () => latest.current()
    registry.add(run)
    return () => {
      registry.delete(run)
    }
  }, [registry])
}
