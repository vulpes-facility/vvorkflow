import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { directoryQuery, statusQuery } from '@/pages/workbench/model/explorer'
import { fileQuery, worktreeFile } from '@/pages/workbench/model/files'
import type { StreamMessage } from '@/shared/api'

// The process boundary: the IPC of Tauri, which the watch does not reach here.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { Recovery, routeStream, SessionHub, WorktreeWatch } =
  await import('@/shared/api')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The watch requests, in their order; a worktree in `refused` fails once. */
function recorder() {
  const sent: string[] = []
  const refused = new Set<string>()
  return {
    sent,
    refused,
    requests: {
      watch: async (worktree: string) => {
        sent.push(worktree)
        if (refused.delete(worktree)) throw new Error('refused')
      },
    },
  }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { resolve, promise }
}

describe('the worktree watch', () => {
  it('watches a worktree once for each connection, and tries a failed watch again', async () => {
    const { sent, refused, requests } = recorder()
    const watch = new WorktreeWatch(requests)
    refused.add('/code/b')
    await Promise.all([watch.watch('/code/a'), watch.watch('/code/a')])
    // A failed watch resolves too, so that the read goes on.
    await watch.watch('/code/b')
    await watch.watch('/code/b')
    await watch.watch('/code/a')
    expect(sent).toEqual(['/code/a', '/code/b', '/code/b'])
  })

  it('watches again when the engine answers after the end of the connection, and then tells that each path can be new', async () => {
    const { sent, refused, requests } = recorder()
    const watch = new WorktreeWatch(requests)
    const changes: unknown[] = []
    const stop = watch.subscribe((change) => changes.push(change))
    await watch.watch('/code/a')
    watch.receive({ worktree: '/code/a', paths: ['notes.md'] })

    // The end of the connection sends nothing.
    watch.closed()
    await flush()
    expect(sent).toEqual(['/code/a'])
    // A watch that fails while the network is down comes back at the restore.
    refused.add('/code/a')
    await watch.watch('/code/a')
    watch.restored()
    await flush()
    expect(sent).toEqual(['/code/a', '/code/a', '/code/a'])
    expect(changes).toEqual([
      { worktree: '/code/a', paths: ['notes.md'] },
      { worktree: '/code/a', paths: null },
    ])

    stop()
    watch.receive({ worktree: '/code/a', paths: ['b.md'] })
    expect(changes).toHaveLength(2)
  })
})

describe('desktop worktree watches on demand', () => {
  it('watches one registry with 30 collapsed checkouts and keeps shared readers until the last release', async () => {
    vi.useFakeTimers()
    try {
      const trees = Array.from({ length: 30 }, (_, i) => '/tree/' + i)
      const anchor = trees[0]!
      const active = new Map<string, boolean>()
      const events: string[] = []
      let starting = 0
      let maximum = 0
      const watch = new WorktreeWatch({
        async watch(path, light = false) {
          starting++
          maximum = Math.max(starting, maximum)
          await Promise.resolve()
          events.push((light ? 'registry ' : 'files ') + path)
          active.set(path, light)
          starting--
        },
        async unwatch(path) {
          events.push('stop ' + path)
          active.delete(path)
        },
      })
      watch.sync(new Set(trees), new Set([anchor]))
      await vi.advanceTimersByTimeAsync(0)
      expect(events).toEqual(['registry ' + anchor])
      const stopFirst = watch.retain(trees.slice(0, 1), 'search')
      await vi.advanceTimersByTimeAsync(0)
      expect(active).toEqual(new Map([[anchor, false]]))
      stopFirst()
      const stopTab = watch.retain([trees[1]!])
      const stopSearch = watch.retain(trees, 'search')
      await Promise.all(trees.map((path) => watch.watch(path)))
      expect(maximum).toBeLessThanOrEqual(4)
      expect(active.size).toBe(30)
      expect([...active.values()].some(Boolean)).toBe(false)
      await Promise.all(trees.map((path) => watch.watch(path)))
      expect(events).toHaveLength(31)
      stopSearch()
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      expect(active.size).toBe(30)
      const close = watch.retain(trees, 'search')
      await vi.advanceTimersByTimeAsync(0)
      expect(events).toHaveLength(31)
      close()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(active).toEqual(
        new Map([
          [anchor, true],
          [trees[1]!, false],
        ]),
      )
      stopTab()
      await vi.advanceTimersByTimeAsync(1000)
      expect(active).toEqual(new Map([[anchor, true]]))
      watch.closed()
      active.clear()
      await watch.restored()
      await vi.advanceTimersByTimeAsync(0)
      expect(active).toEqual(new Map([[anchor, true]]))
      watch.sync(new Set(), new Set())
      await vi.advanceTimersByTimeAsync(0)
      expect(active.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the next free starts to a file tab and a status read in a full search queue', async () => {
    const paths = Array.from({ length: 30 }, (_, i) => '/tree/' + i)
    const fileTree = paths[29]!
    const statusTree = paths[28]!
    const starts: string[] = []
    const gates = new Map(paths.map((path) => [path, deferred()]))
    const watch = new WorktreeWatch({
      async watch(path) {
        starts.push(path)
        await gates.get(path)!.promise
      },
    })
    watch.sync(new Set(paths), new Set())
    // Pick a result and close Quick Open while four requests are busy.
    watch.retain(paths, 'search')()
    expect(starts).toEqual(paths.slice(0, 4))
    const client = new QueryClient()
    const read = vi.fn(async () => ({ text: 'hello', version: 'v1' }))
    const file = worktreeFile(
      { id: 'app', read, write: vi.fn() },
      fileTree,
      'a.txt',
      watch,
    )
    const contents = client.fetchQuery(fileQuery('local', file))
    const readStatus = vi.fn(async () => [])
    const status = client.fetchQuery(
      statusQuery('local', { id: 'app', readStatus }, watch, statusTree),
    )
    // Repeated readers share one start. The next ordinary row was hidden
    // in another window and must leave the queue before any slot opens.
    const again = watch.watch(fileTree)
    watch.dropSearch([paths[4]!])
    expect(starts).toHaveLength(4)
    gates.get(paths[0]!)!.resolve()
    await flush()
    expect(starts.slice(4)).toEqual([fileTree])
    expect(read).not.toHaveBeenCalled()
    gates.get(paths[1]!)!.resolve()
    await flush()
    expect(starts.slice(4)).toEqual([fileTree, statusTree])
    expect(readStatus).not.toHaveBeenCalled()
    gates.get(fileTree)!.resolve()
    gates.get(statusTree)!.resolve()
    await Promise.all([contents, status, again])
    expect(read).toHaveBeenCalledTimes(1)
    expect(readStatus).toHaveBeenCalledTimes(1)
    for (const gate of gates.values()) gate.resolve()
    await flush()
    expect(starts.slice(6)).toEqual(paths.slice(5, 28))
    watch.sync(new Set(), new Set())
    client.clear()
  })

  it('drops the search hold on hide and preserves the registry and other readers', async () => {
    const active = new Map<string, boolean>()
    const watch = new WorktreeWatch({
      async watch(path, light = false) {
        active.set(path, light)
      },
      async unwatch(path) {
        active.delete(path)
      },
    })
    const paths = ['/main', '/tab', '/hidden', '/visible']
    watch.sync(new Set(paths), new Set(['/main']))
    const stopTab = watch.retain(['/tab'])
    const closeSearch = watch.retain(paths, 'search')
    await flush()
    closeSearch()
    watch.dropSearch(['/main', '/tab', '/hidden'])
    await flush()
    expect(active).toEqual(
      new Map([
        ['/main', true],
        ['/tab', false],
        ['/visible', false],
      ]),
    )
    stopTab()
    watch.sync(new Set(), new Set())
    await flush()
    expect(active.size).toBe(0)
  })

  it('bounds idle search watches, keeps active tabs and drops removed paths', async () => {
    vi.useFakeTimers()
    try {
      const trees = Array.from({ length: 36 }, (_, i) => '/tree/' + i)
      const active = new Set<string>()
      const watch = new WorktreeWatch({
        async watch(path) {
          active.add(path)
        },
        async unwatch(path) {
          active.delete(path)
        },
      })
      watch.sync(new Set(trees), new Set())
      const closeTab = watch.retain([trees[0]!])
      const endSearch = watch.retain(trees, 'search')
      await vi.advanceTimersByTimeAsync(0)
      expect(active.size).toBe(36)
      endSearch()
      await vi.advanceTimersByTimeAsync(0)
      expect(active).toEqual(new Set([trees[0]!, ...trees.slice(-32)]))
      // A reader with a shorter lifetime must not end the search watch.
      watch.retain([trees[5]!])()
      watch.sync(new Set(trees.slice(0, -1)), new Set())
      await vi.advanceTimersByTimeAsync(1000)
      expect(active.has(trees[5]!)).toBe(true)
      expect(active.has(trees.at(-1)!)).toBe(false)
      closeTab()
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(active.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['watch', 'listing'])(
    'covers a gap when the %s arrives first',
    async (first) => {
      const started = deferred()
      const listing = deferred()
      const watch = new WorktreeWatch({ watch: () => started.promise })
      const client = new QueryClient()
      const listDirectory = vi
        .fn()
        .mockImplementationOnce(async () => {
          await listing.promise
          return []
        })
        .mockResolvedValue([{ kind: 'file', name: 'new.md' }])
      const readStatus = vi.fn(async () => [])
      const source = { id: 'engine', listDirectory, readStatus }
      const options = directoryQuery('local', source, watch, '/tree', '')
      const observer = new QueryObserver(client, options)
      const stop = observer.subscribe(() => {})
      const marks = client.fetchQuery(
        statusQuery('local', source, watch, '/tree'),
      )
      expect(listDirectory).toHaveBeenCalledTimes(1)
      expect(readStatus).not.toHaveBeenCalled()
      if (first === 'listing') {
        listing.resolve()
        await flush()
        expect(observer.getCurrentResult().data).toEqual([])
        expect(readStatus).not.toHaveBeenCalled()
        started.resolve()
      } else {
        started.resolve()
        await flush()
        listing.resolve()
      }
      await marks
      await flush()
      expect(observer.getCurrentResult().data).toEqual([
        { kind: 'file', name: 'new.md' },
      ])
      expect(listDirectory).toHaveBeenCalledTimes(2)
      await observer.refetch()
      await flush()
      expect(listDirectory).toHaveBeenCalledTimes(3)
      stop()
      client.clear()
    },
  )

  it('keeps the same watch through rapid toggles and removes a vanished checkout immediately', async () => {
    vi.useFakeTimers()
    try {
      const sent = vi.fn(async () => {})
      const unwatch = vi.fn(async () => {})
      const watch = new WorktreeWatch({ watch: sent, unwatch })
      watch.sync(new Set(['/tree']), new Set())
      for (let i = 0; i < 10; i++) {
        watch.retain(['/tree'])()
        await vi.advanceTimersByTimeAsync(150)
      }
      expect(sent).toHaveBeenCalledTimes(1)
      expect(unwatch).not.toHaveBeenCalled()
      watch.sync(new Set(), new Set())
      await vi.advanceTimersByTimeAsync(0)
      expect(unwatch).toHaveBeenCalledTimes(1)
      watch.closed()
      await watch.restored()
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the route of the stream', () => {
  it('sends a change to the watch, the sessions to the hub, and the end of the connection to the recovery', async () => {
    const { requests } = recorder()
    const watch = new WorktreeWatch(requests)
    const acknowledged: number[] = []
    const hub = new SessionHub({
      attach: async () => {},
      detach: async () => {},
      hide: async () => {},
      write: async () => {},
      kill: async () => {},
      clear: async () => {},
      resize: async () => {},
      acknowledge: (bytes) => void acknowledged.push(bytes),
    })
    const taken: number[] = []
    let mailChanges = 0
    const mailChanged = () => {
      mailChanges += 1
    }
    const recovery = new Recovery(async () => {}, [
      watch,
      hub,
      { restored: mailChanged },
    ])
    const route = routeStream({
      hub,
      watch,
      recovery,
      taken: (bytes) => void taken.push(bytes),
      mailChanged,
    })
    const changes: unknown[] = []
    watch.subscribe((change) => changes.push(change))
    await watch.watch('/code/a')

    route({
      event: {
        event: 'worktree.changed',
        params: {
          worktree: '/code/a',
          paths: ['a.ts'],
          listingUnchanged: true,
        },
      },
      size: 60,
    })
    route({
      event: {
        event: 'session.resized',
        params: { session: '5f0c2a9e41b7d386', columns: 100, rows: 30 },
      },
      size: 70,
    })
    route({ event: { event: 'mail.changed', params: {} }, size: 40 })
    route({ event: { event: 'connection.closed', params: {} }, size: 50 })
    await flush()

    expect(taken).toEqual([60, 40, 50])
    expect(mailChanges).toBe(2)
    expect(acknowledged).toEqual([70])
    expect(changes).toEqual([
      { worktree: '/code/a', paths: ['a.ts'], listingUnchanged: true },
      { worktree: '/code/a', paths: null },
    ])
  })

  it('goes on after a terminal stops during large output', () => {
    // The app core reads the connection while the web UI has less than
    // 1 MiB of the stream to take (STREAM_LIMIT of the app client).
    const limit = 1024 * 1024
    let unread = 0
    const waiting: StreamMessage[] = []
    const taken = (bytes: number) => {
      unread -= bytes
      pass()
    }
    const hub = new SessionHub({
      attach: async () => {},
      detach: async () => {},
      hide: async () => {},
      write: async () => {},
      kill: async () => {},
      clear: async () => {},
      resize: async () => {},
      acknowledge: taken,
    })
    let mailChanges = 0
    const watch = new WorktreeWatch(recorder().requests)
    const route = routeStream({
      hub,
      watch,
      recovery: new Recovery(async () => {}, [watch, hub]),
      taken,
      mailChanged: () => {
        mailChanges += 1
      },
    })
    function pass() {
      while (waiting.length > 0 && unread < limit) {
        const message = waiting.shift()!
        unread += message.size
        route(message)
      }
    }
    const session = '5f0c2a9e41b7d386'
    // A terminal that never takes its output, as one that closes before
    // xterm.js writes it.
    const stop = hub
      .session({
        id: session,
        title: 'zsh',
        folder: '/code/a',
        columns: 80,
        rows: 24,
      })
      .subscribe({ screen() {}, output() {}, resize() {}, end() {} })
    for (let i = 0; i < 32; i++)
      waiting.push({
        frame: { kind: 'output', session, bytes: new Uint8Array(3) },
        size: 64 * 1024,
      })
    waiting.push({ event: { event: 'mail.changed', params: {} }, size: 30 })
    pass()
    expect(unread).toBe(limit)
    expect(mailChanges).toBe(0)
    stop()
    expect(mailChanges).toBe(1)
    expect(waiting).toEqual([])
    expect(unread).toBe(0)
  })
})

it('drops removed worktrees and orders a fast reopen after unwatch', async () => {
  const calls: string[] = []
  const watch = new WorktreeWatch({
    watch: async (path) => {
      calls.push('watch ' + path)
    },
    unwatch: async (path) => {
      calls.push('stop ' + path)
    },
  })
  watch.sync(new Set(['main', 'linked', 'gone']))
  watch.sync(new Set(['main']))
  watch.sync(new Set(['main', 'linked']))
  await flush()
  watch.closed()
  watch.restored()
  await flush()
  expect(calls).toEqual([
    'watch main',
    'watch linked',
    'watch gone',
    'stop linked',
    'stop gone',
    'watch linked',
    'watch main',
    'watch linked',
  ])
})
