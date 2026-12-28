import { QueryClient } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { resumeOn } from '@/pages/workbench/api/engine-resume'
import { greeting, sessionList } from '@/pages/workbench/api/engine-stream'
import { engineKeys } from '@/pages/workbench/model/query-keys'
import {
  WorkspaceSwitch,
  type SwitchSteps,
} from '@/pages/workbench/model/workspace-switch'
import { enginesKey, resumeWorkspace } from '@/shared/api'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args: unknown) =>
    command === 'stream' ? Promise.resolve() : invoke(command, args),
  Channel: class {},
}))

const session = (id: string) => ({
  id,
  title: id,
  folder: '/code',
  workspace: 'prior',
  rows: 24,
  columns: 80,
})
const repository = {
  name: 'one',
  git: false,
  worktrees: [{ path: '/one', current: true }],
}
const state = {
  groups: [{ tabs: [{ kind: 'terminal' as const, sessionId: 'old' }] }],
}
const workspace = {
  key: 'canonical',
  name: 'one',
  projects: ['/one'],
  settings: {},
  state,
}
const opened = { workspace, projects: { entries: [{ value: repository }] } }
const sessions = { value: [session('old')] }
const last = { kind: 'last' } as const
const path = { kind: 'path', path: '/alias', approve: true } as const

beforeEach(() => {
  invoke.mockReset()
  sessionList.capture().commit([])
})

function setup(extra: Partial<SwitchSteps> = {}, engine: string | null = null) {
  const cache = new QueryClient()
  cache.setQueryData(enginesKey, { current: engine, engines: [] })
  const show = vi.fn()
  const claim = vi.fn(async (_key: string | null, keys: readonly string[]) => [
    ...keys,
  ])
  const watch = vi.fn(() => () => {})
  const continued = vi.fn()
  const switcher = new WorkspaceSwitch({
    resume: resumeOn(cache),
    sessionProblem: () => {},
    claim,
    show,
    watch,
    continued,
    flush: async () => true,
    open: async () => {
      throw Error('extra project read')
    },
    sessions: async () => {
      throw Error('extra list')
    },
    tabs: async () => state,
    changed: () => {},
    leave: () => {},
    progress: () => {},
    afterPaint: (run) => run(),
    ...extra,
  })
  return { cache, show, claim, watch, continued, switcher }
}

it('captures changes before the request and through the final claim', async () => {
  const { cache, show, claim, switcher } = setup()
  invoke.mockImplementation(async () => {
    sessionList.change('new', session('new'))
    return { opened, sessions }
  })
  claim.mockImplementation(async (_key, keys) => {
    if (keys.length) sessionList.change('old', null)
    return [...keys]
  })
  expect(await switcher.resume(last, switcher.next())).toBe(true)
  expect(
    invoke.mock.calls.map(([cmd, args]) => args.request?.method ?? cmd),
  ).toEqual(['workspace.resume'])
  expect(claim).toHaveBeenCalledWith('canonical', ['prior'])
  expect(claim).toHaveBeenLastCalledWith('canonical', [])
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ from: [] }))
  expect(show).toHaveBeenCalledOnce()
  expect(sessionList.get()).toEqual([session('new')])
  expect(cache.getQueryData(engineKeys.open('local', '/one'))).toEqual(
    repository,
  )
})

it('keeps Welcome when there is no recent workspace and installs the session list', async () => {
  const { switcher, show, claim } = setup()
  invoke.mockResolvedValue({ opened: null, sessions })
  await switcher.resume(last, switcher.next())
  expect(show).not.toHaveBeenCalled()
  expect(claim).not.toHaveBeenCalled()
  expect(sessionList.get()).toEqual(sessions.value)
})

it.each(['route', 'disconnect', 'newer switch', 'flush', 'owner'])(
  'discards staged data after a change of %s',
  async (reason) => {
    const { cache, switcher, show, claim, watch } = setup({
      flush: async () => {
        if (reason === 'route')
          cache.setQueryData(enginesKey, { current: 'another', engines: [] })
        if (reason === 'disconnect') greeting.restored()
        if (reason === 'newer switch') switcher.next()
        return reason !== 'flush'
      },
      ...(reason === 'owner' && { claim: async () => undefined }),
    })
    invoke.mockResolvedValue({ opened, sessions })
    expect(await switcher.resume(path, switcher.next())).toBe(false)
    expect(cache.getQueryData(engineKeys.open('local', '/one'))).toBeUndefined()
    expect(sessionList.get()).toEqual([])
    expect(show).not.toHaveBeenCalled()
    expect(watch).not.toHaveBeenCalled()
    if (reason !== 'owner') expect(claim).toHaveBeenLastCalledWith(null, [])
  },
)

it('keeps a denied list unknown, replaces a stale repository and reads only the deferred slot', async () => {
  const { cache, switcher, show } = setup({}, 'peer')
  const key = engineKeys.open('peer', '/one')
  cache.setQueryData(key, repository)
  sessionList.change('live', session('live'))
  const denied = { error: { code: 'permissionDenied', message: 'Not shared' } }
  invoke
    .mockResolvedValueOnce({
      opened: {
        workspace: { ...workspace, projects: ['/one', '/two'] },
        projects: { entries: [denied, { deferred: true }] },
      },
      sessions: denied,
    })
    .mockResolvedValueOnce(repository)
  await switcher.resume(path, switcher.next())
  expect(show).toHaveBeenCalledOnce()
  expect(cache.getQueryState(key)?.error?.message).toBe('Not shared')
  expect(cache.getQueryData(key)).toBeUndefined()
  expect(sessionList.get()).toEqual([session('live')])
  expect(invoke.mock.calls.map(([, args]) => args.request)).toEqual([
    {
      method: 'workspace.resume',
      params: { target: { kind: 'path', path: '/alias' } },
    },
    { method: 'folder.open', params: { path: '/two' } },
  ])
})

it.each(['unavailable', 'tooLarge'])(
  'shows the workspace before a late list (%s) and claims continuations once',
  async (code) => {
    const { switcher, show, continued } = setup({}, 'peer')
    const target = { ...path, pickedFolderVersion: 'identity' }
    let finish!: (value: unknown) => void
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve
    })
    invoke
      .mockResolvedValueOnce({
        opened,
        sessions: { error: { code, message: 'Late' } },
      })
      .mockReturnValueOnce(pending)
    await switcher.resume(target, switcher.next())
    expect(show).toHaveBeenCalledOnce()
    expect(continued).not.toHaveBeenCalled()
    expect(invoke.mock.calls.map(([, args]) => args.request)).toEqual([
      { method: 'workspace.resume', params: { target } },
      { method: 'session.list', params: {} },
    ])
    finish(sessions.value)
    await vi.waitFor(() =>
      expect(continued).toHaveBeenCalledWith('canonical', ['prior']),
    )
    expect(show).toHaveBeenCalledOnce()
  },
)

it.each(['switch', 'reconnect'])(
  'ignores a late session list failure after a %s',
  async (change) => {
    const sessionProblem = vi.fn()
    const { switcher } = setup({ sessionProblem })
    let reject!: (reason: unknown) => void
    const pending = new Promise<never>((_, fail) => {
      reject = fail
    })
    invoke
      .mockResolvedValueOnce({
        opened,
        sessions: { error: { code: 'unavailable', message: 'Late' } },
      })
      .mockReturnValueOnce(pending)
    await switcher.resume(last, switcher.next())
    if (change === 'switch') switcher.next()
    else greeting.restored()
    sessionProblem.mockClear()
    reject({ code: 'unavailable', message: 'Disconnected' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sessionProblem).not.toHaveBeenCalled()
  },
)

it('rejects missing, misaligned or malformed sections without opening a path twice', async () => {
  for (const bad of [
    null,
    { workspace, projects: { entries: [] } },
    { workspace, projects: { deferred: false } },
  ]) {
    invoke.mockResolvedValueOnce({ opened: bad, sessions })
    await expect(resumeWorkspace(path)).rejects.toMatchObject({
      code: 'invalidResponse',
    })
  }
  expect(invoke).toHaveBeenCalledTimes(3)
})
