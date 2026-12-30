import { describe, expect, it, vi } from 'vitest'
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
      const stopTab = watch.retain([trees[1]!])
      const stopSearch = watch.retain(trees)
      await Promise.all(trees.map((path) => watch.watch(path)))
      expect(maximum).toBeLessThanOrEqual(4)
      expect(active.size).toBe(30)
      expect([...active.values()].some(Boolean)).toBe(false)
      await Promise.all(trees.map((path) => watch.watch(path)))
      expect(events).toHaveLength(31)
      stopSearch()
      await vi.advanceTimersByTimeAsync(1000)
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
        params: { worktree: '/code/a', paths: ['a.ts'] },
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
      { worktree: '/code/a', paths: ['a.ts'] },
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
