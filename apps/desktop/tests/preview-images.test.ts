import {
  environmentManager,
  QueryClient,
  QueryObserver,
} from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  imagePlacesQuery,
  imagesToFind,
  imagesToRead,
  localImage,
  type ImageRead,
} from '@/pages/workbench/model/preview-images'
import {
  EngineRequestError,
  type LocateLinks,
  type Location,
} from '@/shared/api'

const document = 'docs/guide.md'
const url = 'vvfile://localhost/?revision=1'
const failure = (code: EngineRequestError['code']) =>
  new EngineRequestError(code, 'The engine refused the read.')
const inTree = (path: string): Location => ({
  kind: 'worktree',
  worktree: '/repo',
  path,
  entry: 'file',
})
const image = (place: Location, read?: ImageRead) =>
  localImage(
    './a.png',
    { place, error: null },
    new Map(read ? [['docs/a.png', read] as const] : []),
  )

describe('an image that the engine does not find in time', () => {
  const isServer = environmentManager.isServer()
  beforeEach(() => {
    vi.useFakeTimers()
    // The library asks again only in a window, which this test does not have.
    environmentManager.setIsServer(() => false)
  })
  afterEach(() => {
    vi.useRealTimers()
    environmentManager.setIsServer(() => isServer)
  })

  const late: Location = { kind: 'late' }
  /** A preview of two images, whose searches give `answers`, then the last one again. */
  function preview(...answers: Location[][]) {
    const locate = vi.fn<LocateLinks>(async () =>
      answers.length > 1 ? answers.shift()! : answers[0]!,
    )
    const near = { worktree: '/repo', locate }
    const query = imagePlacesQuery('local', near, document, ['a.png', 'b.png'])
    const client = new QueryClient()
    const observer = new QueryObserver(client, query)
    const stop = observer.subscribe(() => {})
    const shown = () =>
      observer.getCurrentResult().data?.map(({ place }) => place)
    return { locate, client, query, shown, stop }
  }

  it('shows when a later answer has it, and the other image shows at once', async () => {
    const a = inTree('a.png')
    const b = inTree('b.png')
    const { locate, shown, stop } = preview([a, late], [late, b])
    await vi.advanceTimersByTimeAsync(0)
    expect(shown()).toEqual([a])
    // The image that has its place keeps it after a late answer.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(locate).toHaveBeenCalledTimes(2)
    expect(shown()).toEqual([a, b])
    stop()
  })

  it('gets no more questions after some tries, until the document changes', async () => {
    const { locate, client, query, shown, stop } = preview([late, late])
    await vi.advanceTimersByTimeAsync(1_999)
    expect(locate).toHaveBeenCalledTimes(1)
    expect(shown()).toEqual([])
    await vi.advanceTimersByTimeAsync(600_000)
    expect(locate).toHaveBeenCalledTimes(4)
    expect(shown()).toEqual([late, late])
    await client.invalidateQueries({ queryKey: query.queryKey })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(locate).toHaveBeenCalledTimes(5)
    stop()
  })
})

describe('the images of a document to read', () => {
  it('asks the engine for each local URL once, and for no file outside the worktree', async () => {
    const local = (path: string) => ({ kind: 'local', path }) as const
    const written = imagesToFind([
      local('a.png'),
      local('./a%20b.png?raw=true'),
      local('a.png'),
      {
        kind: 'remote',
        url: 'https://example.com/c.png',
        host: 'example.com',
      },
      { kind: 'blocked', scheme: 'data' },
    ])
    const locate = vi.fn<LocateLinks>(async () => [inTree('docs/a.png')])
    const near = { worktree: '/repo', locate }
    const query = imagePlacesQuery('local', near, document, written)
    const { places } = await new QueryClient().fetchQuery(query)
    expect(locate.mock.calls).toEqual([
      [
        {
          base: { kind: 'document', worktree: '/repo', path: document },
          paths: ['a.png', './a b.png'],
          worktrees: ['/repo'],
          outside: false,
        },
      ],
    ])
    expect(places).toEqual([
      { written: 'a.png', place: inTree('docs/a.png') },
      { written: './a%20b.png?raw=true', place: { kind: 'none' } },
    ])
  })

  it('reads each image once by its path in the worktree, also one that is not there yet', () => {
    const places: Location[] = [
      inTree('docs/a.png'),
      inTree('docs/a.png'),
      { kind: 'missing', worktree: '/repo', path: 'media/b.svg' },
      { kind: 'none' },
      inTree('docs/report.pdf'),
    ]
    expect(
      imagesToRead(places.map((place) => ({ written: '', place }))),
    ).toEqual(['docs/a.png', 'media/b.svg'])
  })
})

describe('a local image of a document', () => {
  const a = inTree('docs/a.png')

  it('shows from the URL of its read', () => {
    expect(image(a, { data: url, error: null })).toEqual({
      kind: 'url',
      url,
      path: 'docs/a.png',
    })
  })

  it('loads until its first read ends', () => {
    const loading = { kind: 'loading', path: 'docs/a.png' }
    expect(image(a, { error: null })).toEqual(loading)
    expect(image(a)).toEqual(loading)
  })

  it.each([
    ['notFound', 'notFound'],
    ['permissionDenied', 'denied'],
    ['invalidArgument', 'unreadable'],
    ['failedPrecondition', 'unreadable'],
    ['unavailable', 'unreadable'],
  ] as const)('with the error %s has the problem %s', (code, problem) => {
    expect(image(a, { error: failure(code) })).toEqual({
      kind: 'missing',
      problem,
      path: 'docs/a.png',
    })
  })

  it('that is gone does not keep its last URL', () => {
    expect(image(a, { data: url, error: failure('notFound') })).toMatchObject({
      kind: 'missing',
      problem: 'notFound',
    })
  })

  it.each(['unavailable', 'conflict'] as const)(
    'keeps its last URL with the error %s, which passes',
    (code) => {
      expect(image(a, { data: url, error: failure(code) })).toMatchObject({
        kind: 'url',
        url,
      })
    },
  )

  it('waits for the engine to find it, and tells when that fails', () => {
    const found = (error: Error | null) =>
      localImage('./a.png', { error }, new Map())
    expect(found(null)).toEqual({ kind: 'loading', path: './a.png' })
    expect(found(failure('unavailable'))).toEqual({
      kind: 'missing',
      problem: 'unreadable',
      path: './a.png',
    })
  })

  it('tells that the engine did not find it in time', () => {
    expect(image({ kind: 'late' })).toEqual({
      kind: 'missing',
      problem: 'unreadable',
      path: './a.png',
    })
  })

  it('out of the worktree keeps the path that the document wrote', () => {
    expect(image({ kind: 'none' })).toEqual({
      kind: 'missing',
      problem: 'outside',
      path: './a.png',
    })
  })

  it.each(['a.pdf', 'a', 'clip.webm'])(
    'does not show %s, which is not an image',
    (written) => {
      expect(image(inTree(`docs/${written}`))).toEqual({
        kind: 'missing',
        problem: 'unsupported',
        path: `docs/${written}`,
      })
    },
  )
})
