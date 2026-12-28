import { describe, expect, it, vi } from 'vitest'
import {
  pageActions,
  type PageActionsInputs,
} from '../src/pages/workbench/ui/page-actions.ts'

const list = vi.fn() as unknown as NonNullable<
  PageActionsInputs['agents']['list']
>

function inputs(change: Partial<PageActionsInputs> = {}): PageActionsInputs {
  return {
    workspaces: {
      openFolder: vi.fn(),
      openWorkspace: vi.fn(),
      createProject: vi.fn(),
    },
    terminals: { open: vi.fn(), openWith: vi.fn() },
    agents: { list },
    local: true,
    remoteFolders: false,
    action: (id) => Object.assign(() => {}, { command: id }),
    engine: { id: 'e1', name: 'This computer', known: true },
    viewed: '/p/app',
    ...change,
  }
}

const command = (run: unknown) => (run as { command?: string })?.command

describe('the actions of the Welcome and Settings tabs', () => {
  it('runs each action as its command does', () => {
    const actions = pageActions(inputs())
    expect(command(actions.openFolder)).toBe('open-folder')
    expect(command(actions.openWorkspace)).toBe('open-workspace')
    expect(command(actions.newProject)).toBe('new-project')
    expect(command(actions.newTerminal)).toBe('new-terminal')
  })

  it('opens a folder of a remote engine only when the engine can choose one, and a workspace file only on this computer', () => {
    const remote = { local: false, remoteFolders: false }
    expect(pageActions(inputs(remote)).openFolder).toBeUndefined()
    expect(pageActions(inputs(remote)).openWorkspace).toBeUndefined()
    const folders = pageActions(inputs({ ...remote, remoteFolders: true }))
    expect(command(folders.openFolder)).toBe('open-folder')
  })

  it('has no button for a port that the window does not have', () => {
    const actions = pageActions(
      inputs({ workspaces: {}, terminals: {}, agents: {} }),
    )
    expect(actions.openFolder).toBeUndefined()
    expect(actions.openWorkspace).toBeUndefined()
    expect(actions.newProject).toBeUndefined()
    expect(actions.newTerminal).toBeUndefined()
    expect(actions.newTerminalWith).toBeUndefined()
    expect(actions.harnesses).toBeUndefined()
  })

  it('starts a harness in the worktree that it names, or else in the viewed worktree', () => {
    const openWith = vi.fn()
    const actions = pageActions(inputs({ terminals: { openWith } }))
    actions.newTerminalWith?.({ command: 'claude' } as never, '/p/other')
    actions.newTerminalWith?.({ command: 'codex' } as never)
    expect(openWith.mock.calls).toEqual([
      [{ command: 'claude' }, '/p/other'],
      [{ command: 'codex' }, '/p/app'],
    ])
  })

  it('lists the harnesses only when the name of the engine is known', () => {
    expect(pageActions(inputs()).harnesses).toEqual({
      engine: 'e1',
      name: 'This computer',
      list,
    })
    const unknown = { id: 'e1', name: 'e1', known: false }
    expect(pageActions(inputs({ engine: unknown })).harnesses).toBeUndefined()
  })
})
