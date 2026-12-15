import { describe, expect, it, vi } from 'vitest'

// The process boundary: the IPC of Tauri, which the watch does not reach here.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { routeStream, SessionHub, WorktreeWatch } = await import('@/shared/api')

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

  it('watches again after the end of the connection, and then tells that each path can be new', async () => {
    const { sent, requests } = recorder()
    const watch = new WorktreeWatch(requests)
    const changes: unknown[] = []
    const stop = watch.subscribe((change) => changes.push(change))
    await watch.watch('/code/a')
    watch.receive({ worktree: '/code/a', paths: ['notes.md'] })

    watch.closed()
    await flush()
    expect(sent).toEqual(['/code/a', '/code/a'])
    expect(changes).toEqual([
      { worktree: '/code/a', paths: ['notes.md'] },
      { worktree: '/code/a', paths: null },
    ])

    stop()
    watch.receive({ worktree: '/code/a', paths: ['b.md'] })
    expect(changes).toHaveLength(2)
  })
})

describe('the route of the stream', () => {
  it('sends a change to the watch, the sessions to the hub, and the end of the connection to both', async () => {
    const { requests } = recorder()
    const watch = new WorktreeWatch(requests)
    const acknowledged: number[] = []
    const hub = new SessionHub({
      attach: async () => {},
      detach: async () => {},
      write: async () => {},
      resize: async () => {},
      acknowledge: (bytes) => void acknowledged.push(bytes),
    })
    const taken: number[] = []
    let mailChanges = 0
    const route = routeStream(
      hub,
      watch,
      (bytes) => void taken.push(bytes),
      () => {
        mailChanges += 1
      },
    )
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

    expect(taken).toEqual([60, 40])
    expect(mailChanges).toBe(2)
    expect(acknowledged).toEqual([70, 50])
    expect(changes).toEqual([
      { worktree: '/code/a', paths: ['a.ts'] },
      { worktree: '/code/a', paths: null },
    ])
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
