import { expect, it, vi } from 'vitest'
import { parseMarkdown } from '../src/shared/markdown/markdown-document'
import {
  MarkdownParser,
  type ParseAnswer,
  type ParseRequest,
  type ParseWorker,
} from '../src/shared/markdown/markdown-parser'

/** A worker that parses each request when the test says so. */
function fakeWorker() {
  const requests: ParseRequest[] = []
  const worker: ParseWorker = {
    terminate: vi.fn(),
    onmessage: null,
    onerror: null,
    postMessage: (request) => requests.push(request),
  }
  const answer = () => {
    const request = requests.shift()!
    const data: ParseAnswer = {
      id: request.id,
      document: parseMarkdown(request.text, request.prefix),
    }
    worker.onmessage?.({ data } as MessageEvent<ParseAnswer>)
  }
  return { worker, requests, answer }
}

it('parses each text in one worker, and gives each preview its own document', async () => {
  const fake = fakeWorker()
  let started = 0
  const parser = new MarkdownParser(() => {
    started += 1
    return fake.worker
  })
  const first = parser.parse('# One', 'md-a-')
  const second = parser.parse('# Two', 'md-b-')
  expect(fake.requests.map(({ text }) => text)).toEqual(['# One', '# Two'])
  fake.answer()
  fake.answer()
  expect((await first).prefix).toBe('md-a-')
  expect(JSON.stringify((await second).tree)).toContain('Two')
  expect(started).toBe(1)
})

it('releases a large parse only after the other previews have their trees', async () => {
  const first = fakeWorker()
  const next = fakeWorker()
  const workers = [first, next]
  const parser = new MarkdownParser(() => workers.shift()!.worker)
  const large = parser.parse('a'.repeat(512 * 1024), 'md-a-')
  const concurrent = parser.parse('# Next', 'md-b-')
  first.answer()
  expect((await large).prefix).toBe('md-a-')
  expect(first.worker.terminate).not.toHaveBeenCalled()
  first.answer()
  expect((await concurrent).prefix).toBe('md-b-')
  expect(first.worker.terminate).toHaveBeenCalledOnce()
  const after = parser.parse('New text', 'md-a-')
  next.answer()
  expect(JSON.stringify((await after).tree)).toContain('New text')
  expect(next.worker.terminate).not.toHaveBeenCalled()
})

it('parses on the main thread when the worker cannot start or fails', async () => {
  const fake = fakeWorker()
  const parser = new MarkdownParser(() => fake.worker)
  const waiting = parser.parse('# Waiting', 'md-a-')
  fake.worker.onerror?.({} as ErrorEvent)
  expect(JSON.stringify((await waiting).tree)).toContain('Waiting')
  // Each later text parses here too.
  expect(
    JSON.stringify((await parser.parse('# Later', 'md-a-')).tree),
  ).toContain('Later')
  expect(fake.requests).toHaveLength(1)

  const none = new MarkdownParser(() => undefined)
  expect((await none.parse('# Here', 'md-c-')).prefix).toBe('md-c-')
})
