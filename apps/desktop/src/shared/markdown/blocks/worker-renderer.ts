import { BlockCache, keyOf } from './block-cache'
import type { BlockAnswer, BlockJob, BlockRenderer } from './block-renderer'
import type { RenderGuard } from './render-guard'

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
  /** For the window to show an answer, before the mark of the guard goes. */
  show: 200,
  /** Before a worker with no job ends, which gives its memory back. */
  idle: 30_000,
}

const stopped: BlockAnswer = { kind: 'problem', reason: 'stopped' }

/**
 * Renders each block in one worker of the window, one at a time, so that a
 * source that never ends or needs much memory does not add up. A worker that
 * takes too long ends, and the next job gets a new one.
 */
export class WorkerRenderer implements BlockRenderer {
  private readonly start: () => BlockWorker
  private readonly guard: RenderGuard
  private readonly cache = new BlockCache()
  private readonly watchers = new Map<string, Set<() => void>>()
  /** The jobs that wait, one for each block that asked. */
  private readonly waiting = new Set<{ job: BlockJob }>()
  private worker?: BlockWorker
  private parseRefusals = 0
  private busy = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(start: () => BlockWorker, guard: RenderGuard) {
    this.start = start
    this.guard = guard
  }

  answer(job: BlockJob): BlockAnswer | undefined {
    return this.guard.stops(job) ? stopped : this.cache.get(keyOf(job))
  }

  watch(job: BlockJob, changed: () => void): () => void {
    const key = keyOf(job)
    const watchers = this.watchers.get(key) ?? new Set()
    this.watchers.set(key, watchers.add(changed))
    return () => {
      watchers.delete(changed)
      if (watchers.size === 0 && this.watchers.get(key) === watchers)
        this.watchers.delete(key)
    }
  }

  request(job: BlockJob): () => void {
    const entry = { job }
    this.waiting.add(entry)
    this.next()
    return () => this.waiting.delete(entry)
  }

  allow(job: BlockJob) {
    this.guard.forget()
    this.cache.delete(keyOf(job))
    for (const watchers of [...this.watchers.values()])
      for (const changed of [...watchers]) changed()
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
    // Another block with the same source can have the answer already.
    if (this.answer(first.job)) this.next()
    else this.run(first.job)
  }

  private run(job: BlockJob) {
    this.busy = true
    const leave = this.guard.enter(job)
    const finish = (answer: BlockAnswer) => {
      this.busy = false
      // A limit on a picture can leave a large layout in the worker. A
      // refusal while parsing has no layout. Bound those refusals too, but
      // avoid loading a new copy of the library for each one on a scroll.
      if (answer.kind === 'problem' && answer.reason === 'limit') {
        if (!answer.beforeLayout || ++this.parseRefusals >= 8) this.end()
      }
      setTimeout(leave, TIMES.show)
      const key = keyOf(job)
      this.cache.set(key, answer)
      for (const changed of [...(this.watchers.get(key) ?? [])]) changed()
      this.next()
    }
    const stop = (reason: 'time' | 'failed') => {
      this.end()
      finish({ kind: 'problem', reason })
    }
    const limit = (time: number, reason: 'time' | 'failed') => {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => stop(reason), time)
    }
    try {
      const worker = (this.worker ??= this.start())
      worker.onerror = () => stop('failed')
      worker.onmessage = ({ data }) => {
        if (data.kind === 'done') finish(data.answer)
        else limit(TIMES.render, 'time')
      }
      limit(TIMES.load, 'failed')
      worker.postMessage(job)
    } catch {
      stop('failed')
    }
  }

  private end() {
    clearTimeout(this.timer)
    const { worker } = this
    this.parseRefusals = 0
    this.worker = undefined
    if (!worker) return
    worker.onmessage = worker.onerror = null
    worker.terminate()
  }
}
