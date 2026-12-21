import { useEffect, useState } from 'react'

/**
 * The value once it has stayed the same for `delay` milliseconds, as a
 * preview waits for a pause in typing. The first value that is not
 * undefined passes at once, so a view shows its content when it opens.
 */
export function useSettledValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  if (settled === undefined && value !== undefined) setSettled(() => value)
  useEffect(() => {
    if (Object.is(settled, value)) return
    const timer = setTimeout(() => setSettled(() => value), delay)
    return () => clearTimeout(timer)
  }, [value, settled, delay])
  return settled
}
