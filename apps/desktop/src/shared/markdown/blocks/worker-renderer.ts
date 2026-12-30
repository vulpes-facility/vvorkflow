import type { BlockAnswer, BlockJob, BlockRenderer } from './block-renderer'

/** A message of the block worker. */
export type WorkerMessage =
  /** The library is there, and the render starts now. */
  { kind: 'started' } | { kind: 'done'; answer: BlockAnswer }

/** The part of a `Worker` that the renderer uses, which a test can replace. */
export interface BlockWorker {
  postMessage(job: BlockJob): void
  terminate(): void
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

/** The times in milliseconds that the renderer waits. */
export const TIMES = {
  /** For the code of the library, from the disk. */
  load: 20_000,
  /** For one render. */
  render: 3_000,
  /** Before a worker with no job ends, which gives its memory back. */
  idle: 30_000,
}

interface Waiting {
  job: BlockJob
  done: (answer: BlockAnswer | undefined) => void
}

/**
 * Renders each block in one worker of the window, one at a time, so that a
 * source that never ends or needs much memory does not add up. A worker that
 * takes too long ends, and the next job gets a new one.
 */
export class WorkerRenderer implements BlockRenderer {
  private readonly start: () => BlockWorker
  private readonly waiting = new Set<Waiting>()
  private worker?: BlockWorker
  private busy = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(start: () => BlockWorker) {
    this.start = start
  }

  render(job: BlockJob, signal: AbortSignal): Promise<BlockAnswer | undefined> {
    if (signal.aborted) return Promise.resolve(undefined)
    return new Promise((done) => {
      const waiting = { job, done }
      this.waiting.add(waiting)
      signal.addEventListener('abort', () => {
        if (this.waiting.delete(waiting)) done(undefined)
      })
      this.next()
    })
  }

  private next() {
    if (this.busy) return
    const [first] = this.waiting
    clearTimeout(this.timer)
    if (!first) {
      this.timer = setTimeout(() => this.end(), TIMES.idle)
      return
    }
    this.waiting.delete(first)
    this.busy = true
    const finish = (answer: BlockAnswer, worker?: 'end') => {
      if (worker) this.end()
      this.busy = false
      first.done(answer)
      this.next()
    }
    const failed = () => finish({ kind: 'problem', reason: 'failed' }, 'end')
    const limit = (time: number, late: () => void) => {
      clearTimeout(this.timer)
      this.timer = setTimeout(late, time)
    }
    try {
      const worker = (this.worker ??= this.start())
      worker.onerror = failed
      worker.onmessage = ({ data }) => {
        if (data.kind === 'done') return finish(data.answer)
        limit(TIMES.render, () =>
          finish(
            {
              kind: 'problem',
              reason: 'limit',
              message: `It took more than ${TIMES.render / 1000} seconds.`,
            },
            'end',
          ),
        )
      }
      limit(TIMES.load, failed)
      worker.postMessage(first.job)
    } catch {
      failed()
    }
  }

  private end() {
    clearTimeout(this.timer)
    const { worker } = this
    this.worker = undefined
    if (!worker) return
    worker.onmessage = worker.onerror = null
    worker.terminate()
  }
}
