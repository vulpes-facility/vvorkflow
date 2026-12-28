import type { AddPanelOptions, DockviewApi } from 'dockview-react'
import { describe, expect, it, vi } from 'vitest'
import type { IdeEvent, SessionInfo, TerminalSession } from '@/shared/api'

// The process boundary: the IPC of Tauri, which the watch does not reach here.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { IdeWatch, Recovery, routeStream, SessionHub, WorktreeWatch } =
  await import('@/shared/api')
// The fake editor area has no DOM to focus.
vi.mock('../src/pages/workbench/ui/editor-area/focus-tab', () => ({
  focusTab: vi.fn(),
}))
const { openFile, openForAgent, openTerminals } =
  await import('../src/pages/workbench/ui/editor-area/tabs')
const { agentActionMessage } =
  await import('../src/pages/workbench/model/ide-actions')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The watch requests, in their order; a workspace in `refused` fails once. */
function recorder() {
  const sent: (string | undefined)[] = []
  const refused = new Set<string | undefined>()
  return {
    sent,
    refused,
    request: async (workspace: string | undefined) => {
      sent.push(workspace)
      if (refused.delete(workspace)) throw new Error('unknown method')
    },
  }
}

const open = (
  workspace: string,
  extra: Partial<Extract<IdeEvent, { event: 'ide.open' }>['params']> = {},
): IdeEvent => ({
  event: 'ide.open',
  params: {
    workspace,
    worktree: '/code/app',
    path: 'src/main.rs',
    kind: 'file',
    ...extra,
  },
})

const launched = (
  workspace: string,
  launch: Partial<NonNullable<SessionInfo['launched']>> = {},
): SessionInfo => ({
  id: 'l1',
  title: 'codex',
  folder: '/code/app',
  columns: 120,
  rows: 30,
  workspace,
  launched: {
    id: 'launch-1',
    parentId: 's1',
    profile: 'codex',
    depth: 1,
    launchedMs: 1,
    ...launch,
  },
})

describe('the IDE watch of a window', () => {
  it('watches the workspace of the window once for each connection, and ends the watch for the Welcome tab', async () => {
    const { sent, request } = recorder()
    const watch = new IdeWatch(request)
    watch.watch(undefined)
    watch.watch('/a')
    watch.watch('/a')
    await flush()
    expect(sent).toEqual(['/a'])
    // A new workspace replaces the scope of the watch on the connection.
    watch.watch('/b')
    await flush()
    expect(sent).toEqual(['/a', '/b'])
    // The Welcome tab ends the watch, so that agents no longer open files
    // in this window; the same workspace again needs one new watch.
    watch.watch(undefined)
    watch.watch(undefined)
    await flush()
    expect(sent).toEqual(['/a', '/b', undefined])
    watch.watch('/b')
    watch.watch('/b')
    await flush()
    expect(sent).toEqual(['/a', '/b', undefined, '/b'])
  })

  it('watches again after a reconnection or a handover, and a refused watch shows no error', async () => {
    const { sent, refused, request } = recorder()
    const watch = new IdeWatch(request)
    watch.watch('/a')
    await flush()
    // The end of the connection sends nothing; the restore watches again.
    watch.closed()
    await flush()
    expect(sent).toEqual(['/a'])
    watch.restored()
    await flush()
    expect(sent).toEqual(['/a', '/a'])
    // An engine that does not know the request refuses it: the window goes
    // on with no watch, and tries again only at the next connection.
    watch.closed()
    refused.add('/a')
    watch.restored()
    await flush()
    watch.watch('/a')
    await flush()
    expect(sent).toEqual(['/a', '/a', '/a'])
    // With no workspace, a new connection has no watch to end.
    watch.watch(undefined)
    await flush()
    expect(sent).toEqual(['/a', '/a', '/a', undefined])
    watch.closed()
    watch.restored()
    await flush()
    expect(sent).toHaveLength(4)
  })

  it('gives each listener the events of the workspace that the window shows only', () => {
    const watch = new IdeWatch(async () => {})
    const events: IdeEvent[] = []
    const stop = watch.subscribe((event) => events.push(event))
    watch.receive(open('/a'))
    watch.watch('/a')
    watch.receive(open('/a'))
    watch.receive(open('/b'))
    watch.receive({ event: 'session.created', params: launched('/a') })
    watch.watch(undefined)
    watch.receive(open('/a'))
    stop()
    watch.watch('/a')
    watch.receive(open('/a'))
    expect(events).toEqual([
      open('/a'),
      { event: 'session.created', params: launched('/a') },
    ])
  })
})

describe('the route of the IDE events', () => {
  it('sends them to the IDE watch, and tells the app core that it took them', () => {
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
    const ide = new IdeWatch(async () => {})
    ide.watch('/a')
    const events: IdeEvent[] = []
    ide.subscribe((event) => events.push(event))
    const taken: number[] = []
    const route = routeStream({
      hub,
      watch: new WorktreeWatch({ watch: async () => {} }),
      recovery: new Recovery(async () => {}, []),
      ide,
      taken: (bytes) => void taken.push(bytes),
    })
    route({ event: open('/a'), size: 70 })
    route({
      event: { event: 'session.created', params: launched('/a') },
      size: 80,
    })
    expect(events.map(({ event }) => event)).toEqual([
      'ide.open',
      'session.created',
    ])
    expect(taken).toEqual([70, 80])
    expect(acknowledged).toEqual([])
  })

  it('takes the IDE events of a page with no IDE watch, such as Android', () => {
    const taken: number[] = []
    const route = routeStream({
      hub: new SessionHub(),
      watch: new WorktreeWatch({ watch: async () => {} }),
      recovery: new Recovery(async () => {}, []),
      taken: (bytes) => void taken.push(bytes),
    })
    route({ event: open('/a'), size: 70 })
    expect(taken).toEqual([70])
  })
})

interface FakePanel {
  id: string
  title?: string
  params: Record<string, unknown>
  inactive?: boolean
  activations: number
  api: {
    setActive: () => void
    setTitle: (title: string) => void
    updateParameters: (params: Record<string, unknown>) => void
  }
}

/** The tabs of an editor area, which record how each one opens. */
function editorArea() {
  const panels = new Map<string, FakePanel>()
  const api = {
    getPanel: (id: string) => panels.get(id),
    // One group, which the fake does not model.
    activeGroup: undefined,
    get panels() {
      return [...panels.values()]
    },
    addPanel: (options: AddPanelOptions) => {
      const panel: FakePanel = {
        id: options.id,
        title: options.title,
        params: { ...(options.params as Record<string, unknown>) },
        inactive: options.inactive,
        activations: options.inactive ? 0 : 1,
        api: {
          setActive: () => {
            panel.activations += 1
          },
          setTitle: (title) => {
            panel.title = title
          },
          updateParameters: (params) => Object.assign(panel.params, params),
        },
      }
      panels.set(options.id, panel)
      return panel
    },
  }
  return { api: api as unknown as DockviewApi, panels }
}

const session = (info: SessionInfo): TerminalSession => ({
  id: info.id,
  title: info.title,
  folder: info.folder,
  fromAgent: Boolean(info.launched),
  subscribe: () => () => {},
})

describe('the tabs that agents open', () => {
  it('keeps the read-only title when a Windows Markdown panel returns to its file', () => {
    const { api, panels } = editorArea()
    const path = String.raw`C:\Users\example\.codex\AGENTS.md`
    openFile(api, undefined, path)
    const panel = [...panels.values()][0]!
    expect(panel.title).toBe('AGENTS.md (read-only)')

    // Simulate an in-place preview. User instructions have no toggle command.
    panel.api.updateParameters({ kind: 'preview', inPlace: true })
    panel.api.setTitle('AGENTS.md (preview)')
    openFile(api, undefined, path)
    expect(panels.size).toBe(1)
    expect(panel).toMatchObject({
      title: 'AGENTS.md (read-only)',
      params: { kind: 'file', inPlace: undefined },
    })
  })

  it('opens a file in a background tab at the line and the column of the agent', () => {
    const { api, panels } = editorArea()
    const event = open('/a', { line: 12, column: 4 })
    if (event.event !== 'ide.open') throw new Error('an open')
    const panel = openForAgent(api, event.params)
    expect(panel.id).toBe('file\0/code/app\0src/main.rs')
    const tab = panels.get(panel.id)
    expect(tab).toMatchObject({
      title: 'main.rs',
      inactive: true,
      activations: 0,
      params: {
        kind: 'file',
        worktree: '/code/app',
        path: 'src/main.rs',
        reveal: { line: 12, column: 3, length: 0 },
      },
    })
  })

  it('opens the diff of a file, and a file with no line at its start', () => {
    const { api, panels } = editorArea()
    const diff = openForAgent(api, {
      workspace: '/a',
      worktree: '/code/app',
      path: 'src/main.rs',
      kind: 'diff',
    })
    expect(panels.get(diff.id)).toMatchObject({
      title: 'main.rs (changes)',
      inactive: true,
      params: { kind: 'diff', reveal: undefined },
    })
  })

  it('leaves an open tab in its place, and gives it the new line for its next show', () => {
    const { api, panels } = editorArea()
    const first = openForAgent(api, {
      workspace: '/a',
      worktree: '/code/app',
      path: 'src/main.rs',
      kind: 'file',
      line: 3,
    })
    const again = openForAgent(api, {
      workspace: '/a',
      worktree: '/code/app',
      path: 'src/main.rs',
      kind: 'file',
      line: 40,
      column: 2,
    })
    expect(again).toBe(first)
    expect(panels.size).toBe(1)
    const tab = panels.get(first.id)!
    expect(tab.activations).toBe(0)
    expect(tab.params.reveal).toMatchObject({ line: 40, column: 1 })
  })

  it('opens the terminal of a launched session in a background tab, and a terminal of the user in front', () => {
    const { api, panels } = editorArea()
    const user = session({ ...launched('/a'), id: 'u1', launched: undefined })
    const agent = session(launched('/a'))
    openTerminals(api, [user, agent])
    expect(panels.get('terminal:u1')).toMatchObject({ activations: 1 })
    expect(panels.get('terminal:l1')).toMatchObject({
      title: 'codex',
      inactive: true,
      activations: 0,
      params: { kind: 'terminal', sessionId: 'l1' },
    })
    // A launched session that has its tab stays behind; the user's own
    // request shows it.
    openTerminals(api, [agent])
    expect(panels.get('terminal:l1')?.activations).toBe(0)
    openTerminals(api, [agent], { shown: true })
    expect(panels.get('terminal:l1')?.activations).toBe(1)
  })
})

describe('the notice of an agent action', () => {
  it('names the agent and the file that it opened', () => {
    const file = open('/a', { agent: 'codex' })
    const diff = open('/a', { agent: 'claude', kind: 'diff' })
    expect(agentActionMessage(file)).toBe('codex opened src/main.rs')
    expect(agentActionMessage(diff)).toBe(
      'claude opened the changes of src/main.rs',
    )
    expect(agentActionMessage(open('/a'))).toBe('An agent opened src/main.rs')
  })

  it('names the agent and what it started', () => {
    const created = (launch: Partial<NonNullable<SessionInfo['launched']>>) =>
      agentActionMessage({
        event: 'session.created',
        params: launched('/a', launch),
      })
    expect(created({ parentProgram: 'claude' })).toBe('claude started codex')
    expect(created({ parentProgram: 'agy', profile: 'shell' })).toBe(
      'agy started a terminal',
    )
    expect(created({})).toBe('An agent started codex')
    expect(
      agentActionMessage({
        event: 'session.created',
        params: { ...launched('/a'), launched: undefined },
      }),
    ).toBeUndefined()
  })
})
