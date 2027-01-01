import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import {
  engineKeys,
  fileIds,
  readsAgain,
} from '@/pages/workbench/model/query-keys'
import type { SessionInfo, TerminalSink } from '@/shared/api'

// The process boundary: the IPC of Tauri. Behind it, a fake app core and
// engine on a network that drops and returns, on the clock of Vitest.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    onmessage?: (data: ArrayBuffer) => void
  },
}))

const shell = (id: string): SessionInfo => ({
  id,
  title: 'zsh',
  folder: '/code/a',
  columns: 80,
  rows: 24,
})

/** One request that the web UI sent, and whether the engine got it. */
interface Sent {
  at: number
  method: string
  reached: boolean
}

/**
 * The app core and the engine: while the network is down, each request
 * fails as the app client fails it (`unavailable`), and a drop sends
 * `connection.closed` on the stream, as the app core does. An engine of
 * another protocol refuses each request as the app client refuses it
 * (`connectionRefused`).
 */
function appCore() {
  const sent: Sent[] = []
  const state = {
    up: true,
    watching: undefined as Promise<void> | undefined,
    greeting: Promise.resolve('0.19.0'),
    sessions: [shell('5f0c2a9e41b7d386')],
    /** The methods that the engine refuses, as a peer with no permission. */
    refused: new Set<string>(),
    /** The refusal of the connection, as by an engine of another protocol. */
    refusal: undefined as string | undefined,
  }
  let channel: { onmessage?: (data: ArrayBuffer) => void } | undefined
  invoke.mockImplementation(async (command: string, args) => {
    if (command === 'stream') {
      channel = args.channel
      return
    }
    if (command === 'ack') return
    const { method, params } = args.request
    sent.push({ at: Date.now(), method, reached: state.up })
    if (!state.up)
      throw {
        code: 'unavailable',
        message: 'The engine stopped before it answered.',
      }
    if (state.refusal !== undefined)
      throw { code: 'connectionRefused', message: state.refusal }
    if (state.refused.has(method))
      throw { code: 'permissionDenied', message: 'Refused.' }
    if (method === 'hello')
      return {
        protocol: params.protocol,
        root: '/code',
        engineVersion: await state.greeting,
      }
    if (method === 'worktree.watch') await state.watching
    if (method === 'search.files')
      return { files: [{ worktree: '/code/a', path: 'file.md', score: 1 }] }
    if (method === 'session.list') return state.sessions
    if (method === 'session.attach')
      return state.sessions.find((each) => each.id === params.session)
    return {}
  })
  // A batch of one event: its length as 4 bytes in big-endian order, then its JSON.
  const event = (name: string, params = {}) => {
    const json = new TextEncoder().encode(
      JSON.stringify({ event: name, params }),
    )
    const batch = new Uint8Array(4 + json.byteLength)
    new DataView(batch.buffer).setUint32(0, json.byteLength)
    batch.set(json, 4)
    channel!.onmessage!(batch.buffer)
  }
  return {
    sent,
    state,
    event,
    /** The network drops: the app core ends the connection. */
    drop() {
      state.up = false
      event('connection.closed')
    },
    /** The connection ends, and the engine answers at once. */
    close: () => event('connection.closed'),
    /** The requests of a method, from a time on. */
    of: (method: string, from = 0) =>
      sent.filter((each) => each.method === method && each.at >= from),
  }
}

const sink: TerminalSink = {
  screen: (_c, _r, _b, done) => done(),
  output: (_d, done) => done(),
  resize: () => {},
  end: () => {},
}

/** The desktop parts on the stream, new for each test. */
async function desktop() {
  vi.resetModules()
  return import('@/pages/workbench/api/engine-stream')
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((finish) => {
    resolve = finish
  })
  return { resolve, promise }
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
})
afterEach(() => {
  vi.useRealTimers()
  invoke.mockReset()
})

it('Quick Open answers while the engine is still starting the watch', async () => {
  const core = appCore()
  const pending = deferred()
  core.state.watching = pending.promise
  const { worktreeWatch } = await desktop()
  const { engineSource } = await import('@/pages/workbench/api/engine-explorer')
  const close = worktreeWatch.retain(['/code/a'], 'search')
  await advance(0)
  expect(core.of('worktree.watch')).toHaveLength(1)
  const result = vi.fn()
  void engineSource.searchFiles!(['/code/a'], 'file').then(result)
  await advance(0)
  expect(result).toHaveBeenCalledWith({
    files: [{ worktree: '/code/a', path: 'file.md', score: 1 }],
  })
  pending.resolve()
  close()
  worktreeWatch.sync(new Set())
  await advance(0)
})

describe('the restore after a loss of the connection', () => {
  it('keeps the project commands and old label until the next greeting after recovery', async () => {
    const core = appCore()
    const { greeting, openEngineStream } = await desktop()
    const { greetingQuery } =
      await import('@/pages/workbench/api/engine-projects')
    await openEngineStream()
    const client = new QueryClient()
    const query = new QueryObserver(
      client,
      greetingQuery('local', greeting.current()),
    )
    const stop = query.subscribe(() => {})
    const unsubscribe = greeting.subscribe(() =>
      query.setOptions(greetingQuery('local', greeting.current())),
    )
    await advance(0)
    expect(query.getCurrentResult().data?.engineVersion).toBe('0.19.0')
    const next = deferred()
    core.state.greeting = next.promise.then(() => '0.20.0')
    core.close()
    await advance(0)
    expect(core.of('hello')).toHaveLength(2)
    expect(query.getCurrentResult()).toMatchObject({
      isSuccess: true,
      isPlaceholderData: true,
      data: { engineVersion: '0.19.0' },
    })
    next.resolve()
    await advance(0)
    expect(query.getCurrentResult()).toMatchObject({
      isSuccess: true,
      isPlaceholderData: false,
      data: { engineVersion: '0.20.0' },
    })
    unsubscribe()
    stop()
    client.clear()
  })

  it('opens the project folders before watching and reading a cold engine', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch } = await desktop()
    await openEngineStream()
    worktreeWatch.sync(new Set(['/code/a', '/linked']))
    await advance(0)

    const folders = deferred()
    const reopen = vi.fn(() => folders.promise)
    worktreeWatch.onReopen(reopen)
    const reads: string[] = []
    worktreeWatch.subscribe(({ worktree }) => reads.push(worktree))
    core.drop()
    await advance(100)
    expect(reopen).not.toHaveBeenCalled()
    core.state.up = true
    await advance(400)
    expect(reopen).toHaveBeenCalledExactlyOnceWith()
    // A file that becomes visible during recovery also waits for folder.open.
    const visible = worktreeWatch.watch('/linked').then(() => reads.push('tab'))
    await advance(0)
    expect(core.of('worktree.watch', 100)).toEqual([])
    expect(reads).toEqual([])

    folders.resolve()
    await visible
    await advance(0)
    expect(core.of('worktree.watch', 100)).toHaveLength(2)
    expect(reads.sort()).toEqual(['/code/a', '/linked', 'tab'])
    // The synthetic refresh must not open the same folders a second time.
    expect(reopen).toHaveBeenCalledTimes(1)
    worktreeWatch.receive({ worktree: '/linked', paths: null })
    expect(reopen).toHaveBeenLastCalledWith('/linked')
  })

  it('clears a failed reread and delivers later changes to the file and Explorer', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch } = await desktop()
    await openEngineStream()
    const tree = '/code/a'
    const client = new QueryClient()
    const observe = (queryKey: readonly string[]) => {
      const query = new QueryObserver(client, {
        queryKey,
        retry: false,
        queryFn: async () => {
          await worktreeWatch.watch(tree)
          if (core.state.refused.has('worktree.watch'))
            throw new Error('Folder is not open.')
          return revision
        },
      })
      query.subscribe(() => {})
      return query
    }
    let revision = 1
    const file = observe(
      engineKeys.file('local', fileIds.worktree('engine', tree, 'a.txt')),
    )
    const folder = observe(engineKeys.directory('local', 'engine', tree, ''))
    worktreeWatch.subscribe((change) => {
      void client.invalidateQueries({
        predicate: (query) => readsAgain('local', change, query.queryKey),
      })
    })
    await advance(0)
    core.state.refused.add('worktree.watch')
    core.close()
    await advance(0)
    expect(file.getCurrentResult().error?.message).toBe('Folder is not open.')
    expect(file.getCurrentResult().data).toBe(1)

    revision++
    worktreeWatch.onReopen(async () => {
      await Promise.resolve()
      core.state.refused.clear()
    })
    const before = core.of('worktree.watch').length
    core.close()
    await advance(0)
    expect(core.of('worktree.watch')).toHaveLength(before + 1)
    expect(file.getCurrentResult().error).toBeNull()
    expect(file.getCurrentResult().data).toBe(2)
    revision++
    core.event('worktree.changed', {
      worktree: tree,
      paths: ['a.txt', 'b.txt'],
    })
    await advance(0)
    expect(file.getCurrentResult().data).toBe(3)
    expect(folder.getCurrentResult().data).toBe(3)
    file.destroy()
    folder.destroy()
    client.clear()
  })

  it('drops an obsolete folder restore and only refreshes the current worktrees', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/old')
    const first = deferred()
    const second = deferred()
    worktreeWatch.onReopen(
      vi.fn(() => second.promise).mockReturnValueOnce(first.promise),
    )
    const reads: string[] = []
    worktreeWatch.subscribe(({ worktree }) => reads.push(worktree))
    core.close()
    await advance(0)
    core.close()
    await advance(0)
    worktreeWatch.sync(new Set(['/new']))
    first.resolve()
    await advance(0)
    expect(core.of('worktree.watch')).toHaveLength(1)
    expect(reads).toEqual([])
    second.resolve()
    await advance(0)
    expect(core.of('worktree.watch')).toHaveLength(2)
    expect(reads).toEqual(['/new'])
  })

  it('watches the worktrees again and attaches the shown terminals when the network returns', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch, sessionHub } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/code/a')
    const changes: unknown[] = []
    worktreeWatch.subscribe((change) => changes.push(change))
    sessionHub.session(core.state.sessions[0]).subscribe(sink)
    await advance(0)

    core.drop()
    await advance(2_000)
    core.state.up = true
    await advance(20_000)

    expect(core.of('worktree.watch', 2_000).some((r) => r.reached)).toBe(true)
    expect(core.of('session.attach', 2_000).some((r) => r.reached)).toBe(true)
    expect(changes).toEqual([{ worktree: '/code/a', paths: null }])
    // While the network is down, only the probe goes.
    expect(core.sent.filter((r) => !r.reached).map((r) => r.method)).toEqual(
      expect.arrayContaining(['session.list']),
    )
    expect(
      core.sent.filter((r) => !r.reached && r.method !== 'session.list'),
    ).toEqual([])
  })

  it('lists the sessions again, so that a session that ended or started in the loss shows and an ended one leaves nothing', async () => {
    const core = appCore()
    const { openEngineStream, sessionList, sessionHub } = await desktop()
    await openEngineStream()
    await sessionList.refresh()
    expect(sessionList.get().map((each) => each.id)).toEqual([
      '5f0c2a9e41b7d386',
    ])
    // A session in the list that no terminal shows.
    const ended = sessionHub.session(core.state.sessions[0])

    core.drop()
    core.state.sessions = [shell('a1b2c3d4e5f60718')]
    await advance(2_000)
    core.state.up = true
    await advance(20_000)

    expect(sessionList.get().map((each) => each.id)).toEqual([
      'a1b2c3d4e5f60718',
    ])
    // It ended in the loss with no end event: the hub forgot it.
    expect(sessionHub.session(shell('5f0c2a9e41b7d386'))).not.toBe(ended)
  })

  it('reads the mail and the workspace again only when the network returns', async () => {
    const core = appCore()
    const { openEngineStream, engineMail, workspaceWatch } = await desktop()
    await openEngineStream()
    const mail: number[] = []
    engineMail.subscribe(() => mail.push(Date.now()))
    workspaceWatch.subscribe({ key: '/code/w', update() {}, failed() {} })
    await advance(0)
    expect(core.of('workspace.open')).toHaveLength(1)

    core.drop()
    await advance(2_000)
    core.state.up = true
    await advance(20_000)

    expect(mail).toHaveLength(1)
    expect(mail[0]).toBeGreaterThanOrEqual(2_000)
    const reads = core.of('workspace.open').slice(1)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((r) => r.reached)).toBe(true)
  })

  it('probes at once, then after 0.5 s and twice as long each time up to 10 s, and starts again at a new end', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/code/a')

    core.drop()
    await advance(60_000)
    core.state.up = true
    await advance(20_000)
    expect(core.of('session.list').map((r) => r.at)).toEqual([
      0, 500, 1_500, 3_500, 7_500, 15_500, 25_500, 35_500, 45_500, 55_500,
      65_500,
    ])
    // The parts ask once, after the probe that reached the engine.
    expect(
      core
        .of('worktree.watch')
        .slice(1)
        .map((r) => r.at),
    ).toEqual([65_500])

    const start = Date.now()
    core.drop()
    await advance(4_000)
    core.drop()
    await advance(2_000)
    core.state.up = true
    await advance(20_000)
    expect(core.of('session.list', start).map((r) => r.at - start)).toEqual([
      0, 500, 1_500, 3_500, 4_000, 4_500, 5_500, 7_500,
    ])
  })

  it('takes a refusal of the engine as its answer', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch, recovery } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/code/a')
    core.state.refused.add('session.list')

    core.close()
    await advance(0)

    expect(recovery.reconnecting()).toBe(false)
    expect(core.of('worktree.watch').map((r) => r.reached)).toEqual([
      true,
      true,
    ])
  })

  it('stops the probes at a refused connection, shows it, and probes again at Retry', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch, recovery } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/code/a')
    const versions =
      'The protocols differ: client 21, engine 22. Update this app.'

    core.drop()
    await advance(2_000)
    core.state.up = true
    core.state.refusal = versions
    await advance(60_000)
    // The probe after the network returns is refused, and no probe follows.
    const probes = core.of('session.list').length
    await advance(60_000)
    expect(core.of('session.list')).toHaveLength(probes)
    expect(recovery.reconnecting()).toBe(false)
    expect(recovery.refusal()).toMatchObject({
      code: 'connectionRefused',
      message: versions,
    })
    // The parts ask for nothing while the connection is refused.
    expect(core.of('worktree.watch', 2_000)).toEqual([])

    core.state.refusal = undefined
    recovery.retry()
    await advance(0)
    expect(recovery.refusal()).toBeUndefined()
    expect(core.of('worktree.watch', 2_000).map((r) => r.reached)).toEqual([
      true,
    ])
  })

  it('takes a refusal of a request by an engine that it reaches as its answer, not as a refused connection', async () => {
    const core = appCore()
    const { openEngineStream, worktreeWatch, recovery } = await desktop()
    await openEngineStream()
    await worktreeWatch.watch('/code/a')
    const original = invoke.getMockImplementation()!
    invoke.mockImplementation(async (command: string, args) => {
      if (command === 'request' && args.request.method === 'session.list')
        throw { code: 'failedPrecondition', message: 'A newer engine serves.' }
      return original(command, args)
    })

    core.close()
    await advance(0)

    expect(recovery.refusal()).toBeUndefined()
    expect(recovery.reconnecting()).toBe(false)
    expect(core.of('worktree.watch')).toHaveLength(2)
  })

  it('tells that it reconnects from the first probe that fails until the network returns', async () => {
    const core = appCore()
    const { openEngineStream, recovery } = await desktop()
    await openEngineStream()
    const states: boolean[] = []
    recovery.subscribe(() => states.push(recovery.reconnecting()))

    // A first probe that reaches the engine shows nothing.
    core.close()
    await advance(20_000)
    expect(states).toEqual([])

    core.drop()
    await advance(0)
    expect(recovery.reconnecting()).toBe(true)
    await advance(30_000)
    core.state.up = true
    await advance(20_000)
    expect(recovery.reconnecting()).toBe(false)
    expect(states).toEqual([true, false])
  })
})
