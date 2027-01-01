import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BlockAnswer,
  BlockJob,
} from '../src/shared/markdown/blocks/block-renderer'
import { BlockCache } from '../src/shared/markdown/blocks/block-cache'
import { markupWeight } from '../src/shared/markdown/blocks/markup-weight'
import { RenderGuard } from '../src/shared/markdown/blocks/render-guard'
import {
  TIMES,
  WorkerRenderer,
  type BlockWorker,
  type WorkerMessage,
} from '../src/shared/markdown/blocks/worker-renderer'
import { WeightBudget } from '../src/shared/markdown/markdown-preview/weight-budget'

const job = (source: string): BlockJob => ({
  kind: 'math',
  source,
  display: false,
})
const shown: BlockAnswer = {
  kind: 'mathml',
  markup: '<math></math>',
  weight: 1,
}

/** The renderer with workers that answer only when the test says so. */
function renderer(guard = new RenderGuard()) {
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
  }, guard)
  return { blocks, workers }
}

describe('the worker that renders the blocks', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('starts with the first job, renders one at a time, and ends when it is idle', () => {
    const { blocks, workers } = renderer()
    expect(workers).toHaveLength(0)
    blocks.request(job('a'))
    blocks.request(job('b'))
    expect(workers[0]!.jobs).toEqual([job('a')])
    expect(blocks.answer(job('a'))).toBeUndefined()
    workers[0]!.send({ kind: 'started' })
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(blocks.answer(job('a'))).toBe(shown)
    expect(workers[0]!.jobs).toEqual([job('a'), job('b')])
    workers[0]!.send({ kind: 'done', answer: shown })
    vi.advanceTimersByTime(TIMES.idle - 1)
    expect(workers[0]!.ended).toBe(false)
    vi.advanceTimersByTime(1)
    expect(workers[0]!.ended).toBe(true)
    blocks.request(job('c'))
    expect(workers).toHaveLength(2)
  })

  it('renders the same source one time, and tells each block that shows it', () => {
    const { blocks, workers } = renderer()
    const changed = vi.fn()
    const gone = vi.fn()
    blocks.watch(job('a'), changed)
    blocks.watch(job('a'), changed)
    blocks.watch(job('a'), gone)()
    blocks.watch(job('b'), gone)
    blocks.request(job('a'))
    blocks.request(job('a'))
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(workers[0]!.jobs).toEqual([job('a')])
    expect(changed).toHaveBeenCalled()
    expect(gone).not.toHaveBeenCalled()
  })

  it('ends a worker that renders too long, and gives the next job a new one', () => {
    const { blocks, workers } = renderer()
    blocks.request(job('endless'))
    blocks.request(job('next'))
    // The time of the render starts after the library is there.
    vi.advanceTimersByTime(TIMES.render * 2)
    expect(workers[0]!.ended).toBe(false)
    workers[0]!.send({ kind: 'started' })
    vi.advanceTimersByTime(TIMES.render)
    expect(blocks.answer(job('endless'))).toEqual({
      kind: 'problem',
      reason: 'time',
    })
    expect(workers[0]!.ended).toBe(true)
    // A late answer of the old worker reaches no job.
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(blocks.answer(job('next'))).toBeUndefined()
    expect(workers[1]!.jobs).toEqual([job('next')])
    workers[1]!.send({ kind: 'done', answer: shown })
    expect(blocks.answer(job('next'))).toBe(shown)
  })

  it('gives the next job a new worker after an answer over a limit', () => {
    const { blocks, workers } = renderer()
    for (const name of ['a', 'b', 'c']) blocks.request(job(name))
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(workers[0]!.ended).toBe(false)
    const refused = { kind: 'problem', reason: 'limit', message: '' } as const
    workers[0]!.send({ kind: 'done', answer: refused })
    expect(blocks.answer(job('b'))).toBe(refused)
    expect(workers[0]!.ended).toBe(true)
    expect(workers[1]!.jobs).toEqual([job('c')])
  })

  it('renders again after a failure only when the user asks', () => {
    const { blocks, workers } = renderer()
    const changed = vi.fn()
    blocks.watch(job('a'), changed)
    blocks.request(job('a'))
    workers[0]!.worker.onerror?.({} as ErrorEvent)
    const failed = { kind: 'problem', reason: 'failed' }
    expect(blocks.answer(job('a'))).toEqual(failed)
    blocks.request(job('a'))
    expect(workers).toHaveLength(1)
    changed.mockClear()
    blocks.allow(job('a'))
    expect(blocks.answer(job('a'))).toBeUndefined()
    expect(changed).toHaveBeenCalled()
    blocks.request(job('a'))
    expect(workers[1]!.jobs).toEqual([job('a')])
    // The library does not load.
    vi.advanceTimersByTime(TIMES.load)
    expect(blocks.answer(job('a'))).toEqual(failed)
  })

  it('drops a job that the block takes back before it starts', () => {
    const { blocks, workers } = renderer()
    blocks.request(job('a'))
    blocks.request(job('typed'))()
    blocks.request(job('b'))
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(workers[0]!.jobs).toEqual([job('a'), job('b')])
  })

  it('does not run a source that ended the window before the user asks', () => {
    const marks = storage()
    renderer(new RenderGuard(marks)).blocks.request(job('bomb'))
    // The window ended here, and starts again.
    const { blocks, workers } = renderer(new RenderGuard(marks))
    expect(blocks.answer(job('bomb'))).toEqual({
      kind: 'problem',
      reason: 'stopped',
    })
    blocks.request(job('bomb'))
    expect(workers).toHaveLength(0)
    blocks.allow(job('bomb'))
    blocks.request(job('bomb'))
    workers[0]!.send({ kind: 'done', answer: shown })
    expect(marks.text()).not.toBe('[]')
    vi.advanceTimersByTime(TIMES.show)
    expect(marks.text()).toBe('[]')
  })
})

/** A storage that the windows share. */
function storage() {
  let text: string | null = null
  return {
    getItem: () => text,
    setItem: (_key: string, value: string) => void (text = value),
    text: () => text,
  }
}

describe('the cache of the answers', () => {
  it('drops the oldest answers over its limit', () => {
    const cache = new BlockCache(100)
    const big: BlockAnswer = { ...shown, markup: 'x'.repeat(45) }
    cache.set('a', big)
    cache.set('b', big)
    cache.set('c', big)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('c')).toBe(big)
    cache.set('c', shown)
    cache.set('d', big)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('c')).toBe(shown)
  })
})

describe('the weight of the formulas', () => {
  it('counts the parts of a fraction two times more for each level', () => {
    expect(markupWeight('<math><mi>x</mi><mspace/></math>')).toBe(3)
    const fraction = (inner: string) => `<mfrac>${inner}<mi>1</mi></mfrac>`
    expect(markupWeight(fraction('<mi>x</mi>'))).toBe(5)
    expect(markupWeight(fraction(fraction('<mi>x</mi>')))).toBe(13)
    expect(markupWeight('<mrow>'.repeat(40))).toBe(40)
    expect(markupWeight('<mrow>'.repeat(41))).toBeUndefined()
    const row = (parts: number) => `<mrow>${'<mi>x</mi>'.repeat(parts)}</mrow>`
    expect(markupWeight(row(500))).toBe(501)
    expect(markupWeight(row(501))).toBeUndefined()
    expect(markupWeight(row(499).repeat(10))).toBe(5_000)
    expect(markupWeight(row(500).repeat(10))).toBeUndefined()
  })

  it('gives room to the formulas of a document while there is some', () => {
    const budget = new WeightBudget(10)
    const told: string[] = []
    const take = (name: string, weight: number) =>
      budget.take(weight, (room) => told.push(`${name} ${room}`))
    const first = take('a', 6)
    const second = take('b', 6)
    take('c', 4)
    expect(told).toEqual(['a true', 'b false', 'c true'])
    first()
    expect(told.at(-1)).toBe('b true')
    second()
    take('d', 6)
    expect(told.at(-1)).toBe('d true')
  })

  it('tells that a block waits for room', () => {
    const budget = new WeightBudget(10)
    const seen: boolean[] = []
    const stop = budget.watch(() => seen.push(budget.crowded()))
    const first = budget.take(6, () => {})
    const second = budget.take(6, () => {})
    expect(seen.at(-1)).toBe(true)
    second()
    expect(seen.at(-1)).toBe(false)
    budget.take(6, () => {})
    first()
    expect(seen.at(-1)).toBe(false)
    stop()
    const { length } = seen
    budget.take(6, () => {})
    expect(seen).toHaveLength(length)
  })
})

describe('the mark of a render', () => {
  it('stops a source that ended the window, until the user renders it again', () => {
    const shared = storage()
    new RenderGuard(shared).enter(job('secret bomb'))
    expect(shared.text()).not.toContain('secret')
    // The window ended here, and starts again.
    const again = new RenderGuard(shared)
    expect(again.stops(job('secret bomb'))).toBe(true)
    expect(again.stops(job('good'))).toBe(false)
    again.forget()
    expect(again.stops(job('secret bomb'))).toBe(false)
    again.enter(job('secret bomb'))()
    expect(new RenderGuard(shared).stops(job('secret bomb'))).toBe(false)
  })

  it('keeps the same text in different languages independent across starts', () => {
    const shared = storage()
    const source = 'digraph Twin { a }'
    const formula = job(source)
    const dot = { kind: 'dot', source, colors: { dark: false } } as const
    const mermaid = { ...dot, kind: 'mermaid' } as const
    const guard = new RenderGuard(shared)
    const finish = guard.enter(dot)
    const again = new RenderGuard(shared)
    expect(again.stops({ ...dot, colors: { dark: true } })).toBe(true)
    expect(again.stops(mermaid)).toBe(false)
    expect(again.stops(formula)).toBe(false)
    guard.enter(formula)
    finish()
    const next = new RenderGuard(shared)
    expect(next.stops(formula)).toBe(true)
    expect(next.stops(dot)).toBe(false)
    expect(next.stops(mermaid)).toBe(false)
    expect(shared.text()).not.toContain(source)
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
