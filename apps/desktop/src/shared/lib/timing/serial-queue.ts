/** Work that runs one task after another, in the order of the calls. */
export interface SerialQueue {
  /** Whether a task has not ended. */
  readonly busy: boolean
  /** Runs `task` after the earlier tasks end, also after a failed one. */
  run: <T>(task: () => Promise<T>) => Promise<T>
}

/** A new queue with no task. */
export function serialQueue(): SerialQueue {
  let last: Promise<unknown> = Promise.resolve()
  let pending = 0
  const settle = () => {
    pending -= 1
  }
  return {
    get busy() {
      return pending > 0
    },
    run<T>(task: () => Promise<T>) {
      pending += 1
      const result = last.then(task)
      last = result.then(settle, settle)
      return result
    },
  }
}
