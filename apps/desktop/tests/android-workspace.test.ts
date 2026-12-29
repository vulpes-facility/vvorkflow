import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { connect } from '@/pages/android/api/computers'
import { openProjects } from '@/pages/android/api/workspace'
import { sessionsQuery } from '@/pages/android/model/queries'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args: unknown) =>
    command === 'ack' ? Promise.resolve() : invoke(command, args),
  Channel: class {},
}))
afterEach(() => {
  invoke.mockReset()
})

const pc = { name: 'Studio', address: 'studio.local:7000', id: 'pc' }
const welcome = {
  protocol: 22,
  root: '/code',
  permissions: ['files.read', 'terminal'],
}
const draft = { worktree: '/gone', path: 'note', text: 'unsaved', version: '1' }
const workspace = {
  key: '/canonical',
  name: 'app',
  projects: ['/one', '/gone', '/three'],
  settings: {},
  state: { android: 1, drafts: [draft, {}] },
}
const repo = (path: string) => ({
  name: path,
  git: true,
  worktrees: [{ path, current: true }],
})
const denied = { error: { code: 'permissionDenied', message: 'Not shared.' } }
const shell = (id: string, key = workspace.key) => ({
  id,
  workspace: key,
  title: 'sh',
  folder: '/one',
  rows: 24,
  columns: 80,
})
const opened = {
  workspace,
  projects: {
    entries: [{ value: repo('/one') }, denied, { value: repo('/three') }],
  },
}
const sessions = {
  value: [shell('ended'), shell('live'), shell('other', '/another')],
}
const requests = () =>
  invoke.mock.calls
    .filter(([cmd]) => cmd === 'request')
    .map(([, args]) => args.request)

async function phone(hello = welcome) {
  invoke.mockResolvedValueOnce(hello).mockResolvedValueOnce(undefined)
  return connect(pc)
}

it('opens the selected path once, preserves drafts and drops ended and unrelated terminals', async () => {
  const connection = await phone()
  invoke.mockImplementation(async () => {
    connection.hub.receive({
      event: {
        event: 'session.ended',
        params: { session: 'ended', exitCode: 0, signal: null },
      },
      size: 0,
    })
    return { opened, sessions }
  })
  const result = await openProjects('/alias', connection)
  expect(requests()).toEqual([
    {
      method: 'workspace.resume',
      params: { target: { kind: 'path', path: '/alias' } },
    },
  ])
  expect(result.trees.map((t) => t.worktree)).toEqual(['/one', '/three'])
  expect(result.unavailable).toEqual(['/gone'])
  expect(result.drafts.snapshot()).toEqual([draft])
  expect(result.drafts.unreadable).toBe('drafts')
  expect(connection.sessions.get()).toEqual([shell('live')])
  // The first terminal view can paint the snapshot while checking for newer sessions.
  const query = sessionsQuery(connection.sessions, pc.id, workspace.key)
  expect(query.initialData).toEqual([shell('live')])
  invoke.mockResolvedValueOnce([shell('new'), shell('elsewhere', '/another')])
  const cache = new QueryClient()
  expect(await cache.fetchQuery(query)).toEqual([shell('new')])
  cache.clear()
})

it('reads only deferred slots and keeps the first checkout of a duplicate', async () => {
  const connection = await phone()
  invoke
    .mockResolvedValueOnce({
      opened: {
        workspace,
        projects: {
          entries: [{ value: repo('/one') }, denied, { deferred: true }],
        },
      },
      sessions,
    })
    .mockResolvedValueOnce(repo('/one'))
  const result = await openProjects('/alias', connection)
  expect(result.trees.map((t) => t.worktree)).toEqual(['/one'])
  expect(requests().slice(1)).toEqual([
    { method: 'folder.open', params: { path: '/three' } },
  ])
})

it('opens Files even if all projects are deferred and a folder fails', async () => {
  const connection = await phone()
  invoke
    .mockResolvedValueOnce({
      opened: { workspace, projects: { deferred: true } },
      sessions: denied,
    })
    .mockResolvedValueOnce(repo('/one'))
    .mockRejectedValueOnce(denied.error)
    .mockResolvedValueOnce(repo('/three'))
  const result = await openProjects('/alias', connection)
  expect(result.unavailable).toEqual(['/gone'])
  expect(connection.sessions.get()).toEqual([])
  expect(requests().map((r) => r.method)).toEqual([
    'workspace.resume',
    'folder.open',
    'folder.open',
    'folder.open',
  ])
})

it('ignores a session payload without terminal permission', async () => {
  const connection = await phone({ ...welcome, permissions: ['files.read'] })
  invoke.mockResolvedValueOnce({ opened, sessions })
  await openProjects('/alias', connection)
  expect(connection.sessions.get()).toEqual([])
  expect(requests()).toHaveLength(1)
})

it('discards an open if the stream closes before the deferred project returns', async () => {
  const connection = await phone()
  invoke
    .mockResolvedValueOnce({
      opened: {
        workspace,
        projects: {
          entries: [{ value: repo('/one') }, denied, { deferred: true }],
        },
      },
      sessions,
    })
    .mockImplementationOnce(async () => {
      connection.recovery.closed()
      return repo('/three')
    })
    .mockResolvedValueOnce(welcome)
  await expect(openProjects('/alias', connection)).rejects.toThrow(
    'connection changed',
  )
  expect(connection.sessions.get()).toEqual([])
})

it('keeps Files usable and offers a fresh list after a transient session failure', async () => {
  const connection = await phone()
  const error = { code: 'unavailable', message: 'Disconnected' }
  invoke
    .mockResolvedValueOnce({ opened, sessions: { error } })
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce([shell('live')])
  const result = await openProjects('/alias', connection)
  expect(result.trees).toHaveLength(2)
  const cache = new QueryClient()
  const query = sessionsQuery(connection.sessions, pc.id, workspace.key)
  await expect(cache.fetchQuery(query)).rejects.toMatchObject(error)
  expect(await cache.fetchQuery(query)).toEqual([shell('live')])
  cache.clear()
})
