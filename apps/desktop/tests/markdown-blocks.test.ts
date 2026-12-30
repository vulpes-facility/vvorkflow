import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BlockAnswer,
  BlockJob,
} from '../src/shared/markdown/blocks/block-renderer'
import { RenderGuard } from '../src/shared/markdown/blocks/render-guard'
import {
  TIMES,
  WorkerRenderer,
  type BlockWorker,
  type WorkerMessage,
} from '../src/shared/markdown/blocks/worker-renderer'

const job = (source: string): BlockJob => ({
  kind: 'math',
  source,
  display: false,
})
const shown: BlockAnswer = { kind: 'mathml', markup: '<math></math>' }

/** The renderer with workers that answer only when the test says so. */
function renderer() {
  const workers: {
    jobs: BlockJob[]
    ended: boolean
    worker: BlockWorker
    send: (message: WorkerMessage) => void
  }[] = []
  const blocks = new WorkerRenderer(() => {
    const jobs: BlockJob[] = []
    const worker: BlockWorker = {
      postMessage: (sent) => void jobs.push(sent),
      terminate: () => void (state.ended = true),
      onmessage: null,
      onerror: null,
    }
    const state = {
      jobs,
      worker,
      ended: false,
      send: (data: WorkerMessage) =>
        worker.onmessage?.({ data } as MessageEvent<WorkerMessage>),
    }
    workers.push(state)
    return worker
  })
  return { blocks, workers }
}
const forever = new AbortController().signal

describe('the worker that renders the blocks', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('starts with the first job, renders one at a time, and ends when it is idle', async () => {
    const { blocks, workers } = renderer()
    expect(workers).toHaveLength(0)
    const first = blocks.render(job('a'), forever)
    const second = blocks.render(job('b'), forever)
    expect(workers[0]!.jobs).toEqual([job('a')])
    workers[0]!.send({ kind: 'started' })
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(await first).toEqual(shown)
    expect(workers[0]!.jobs).toEqual([job('a'), job('b')])
    workers[0]!.send({ kind: 'done', answer: shown })
    await second
    vi.advanceTimersByTime(TIMES.idle - 1)
    expect(workers[0]!.ended).toBe(false)
    vi.advanceTimersByTime(1)
    expect(workers[0]!.ended).toBe(true)
    void blocks.render(job('c'), forever)
    expect(workers).toHaveLength(2)
  })

  it('ends a worker that renders too long, and gives the next job a new one', async () => {
    const { blocks, workers } = renderer()
    const endless = blocks.render(job('endless'), forever)
    const next = blocks.render(job('next'), forever)
    // The time of the render starts after the library is there.
    vi.advanceTimersByTime(TIMES.render * 2)
    expect(workers[0]!.ended).toBe(false)
    workers[0]!.send({ kind: 'started' })
    vi.advanceTimersByTime(TIMES.render)
    expect(await endless).toMatchObject({ kind: 'problem', reason: 'limit' })
    expect(workers[0]!.ended).toBe(true)
    // A late answer of the old worker reaches no job.
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(workers[1]!.jobs).toEqual([job('next')])
    workers[1]!.send({ kind: 'done', answer: shown })
    expect(await next).toEqual(shown)
  })

  it('tells that a worker that fails or does not load gives no picture', async () => {
    const { blocks, workers } = renderer()
    const fails = blocks.render(job('a'), forever)
    workers[0]!.worker.onerror?.({} as ErrorEvent)
    expect(await fails).toEqual({ kind: 'problem', reason: 'failed' })
    const hangs = blocks.render(job('b'), forever)
    vi.advanceTimersByTime(TIMES.load)
    expect(await hangs).toEqual({ kind: 'problem', reason: 'failed' })
  })

  it('drops a job that is not needed before it starts', async () => {
    const { blocks, workers } = renderer()
    void blocks.render(job('a'), forever)
    const gone = new AbortController()
    const dropped = blocks.render(job('typed'), gone.signal)
    gone.abort()
    expect(await dropped).toBeUndefined()
    void blocks.render(job('b'), forever)
    workers[0]!.send({ kind: 'done', answer: shown })
    await Promise.resolve()
    expect(workers[0]!.jobs).toEqual([job('a'), job('b')])
    expect(await blocks.render(job('c'), gone.signal)).toBeUndefined()
  })
})

describe('the mark of a render', () => {
  /** A storage that the windows share. */
  function storage() {
    let text: string | null = null
    return {
      getItem: () => text,
      setItem: (_key: string, value: string) => void (text = value),
      text: () => text,
    }
  }

  it('stops a source that ended the window, until the user renders it again', () => {
    const shared = storage()
    new RenderGuard(shared).enter(job('secret bomb'))
    expect(shared.text()).not.toContain('secret')
    // The window ended here, and starts again.
    const again = new RenderGuard(shared)
    expect(again.stops(job('secret bomb'))).toBe(true)
    expect(again.stops(job('good'))).toBe(false)
    again.enter(job('secret bomb'))()
    expect(again.stops(job('secret bomb'))).toBe(false)
    expect(new RenderGuard(shared).stops(job('secret bomb'))).toBe(false)
  })

  it('keeps the marks of the other renders', () => {
    const shared = storage()
    const guard = new RenderGuard(shared)
    const done = guard.enter(job('a'))
    guard.enter(job('b'))
    done()
    const again = new RenderGuard(shared)
    expect(again.stops(job('a'))).toBe(false)
    expect(again.stops(job('b'))).toBe(true)
  })

  it('works with a storage that has other text or refuses to write', () => {
    const guard = new RenderGuard({
      getItem: () => 'no json',
      setItem: () => {
        throw new Error('full')
      },
    })
    expect(guard.stops(job('a'))).toBe(false)
    expect(() => guard.enter(job('a'))()).not.toThrow()
    expect(new RenderGuard().stops(job('a'))).toBe(false)
  })
})
