import type { IDockviewPanel } from 'dockview-react'
import { describe, expect, it, vi } from 'vitest'
import type { TerminalSession } from '../src/shared/api/index.ts'
import type { ExplorerRepository } from '../src/pages/workbench/model/explorer.ts'
import { terminalPanelId } from '../src/pages/workbench/ui/editor-area/tabs.ts'
import {
  detachProject,
  projectParts,
  type ProjectRemovalPorts,
} from '../src/pages/workbench/ui/explorer/use-project-removal.ts'

const repository: ExplorerRepository = {
  name: 'app',
  git: true,
  worktrees: [{ path: '/p/app' }, { path: '/p/app-fix' }],
}

const panel = (id: string, params: Record<string, unknown>) =>
  ({ id, params }) as unknown as IDockviewPanel

const panels = [
  panel('a', { kind: 'file', worktree: '/p/app', path: 'a.ts' }),
  panel('b', { kind: 'diff', worktree: '/p/app-fix', path: 'b.ts' }),
  panel('c', { kind: 'file', worktree: '/p/other', path: 'c.ts' }),
  panel(terminalPanelId('s1'), { kind: 'terminal', sessionId: 's1' }),
]

const sessions: TerminalSession[] = [
  { id: 's1', title: 'one', folder: '/p/app-fix' },
  { id: 's2', title: 'two', folder: '/p/other' },
  { id: 's3', title: 'three' },
]

function ports(removed: boolean | void = true) {
  const journal = {
    detached: new Set(['old']),
    expanded: ['r\0/p/app\0src', 'r\0/p/other\0lib'] as string[] | undefined,
    detach: vi.fn((ids: Set<string>) => void (journal.detached = ids)),
    expand: vi.fn((ids: string[]) => void (journal.expanded = ids)),
    flush: vi.fn(async () => true),
  }
  const released: string[] = []
  const kill = vi.fn()
  const removeProject = vi.fn(async () => removed)
  const used: ProjectRemovalPorts = {
    dock: {
      panels,
      getPanel: (id: string) => panels.find((entry) => entry.id === id),
    },
    guard: { release: (entry) => void (entry && released.push(entry.id)) },
    journal,
    removeProject: removeProject as ProjectRemovalPorts['removeProject'],
    kill,
  }
  return { used, journal, released, kill, removeProject }
}

describe('Remove from workspace', () => {
  it('finds the file tabs and the terminals of each worktree of the project', () => {
    const parts = projectParts(repository, panels, sessions)
    expect(parts.files.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(parts.terminals.map((session) => session.id)).toEqual(['s1'])
  })

  it('detaches the terminals, forgets the folders and closes the tabs of the project, and keeps the terminals', async () => {
    const { used, journal, released, kill, removeProject } = ports()
    const parts = projectParts(repository, panels, sessions)
    await detachProject(repository, parts, 'keep', used)
    expect(removeProject).toHaveBeenCalledWith(repository, ['old', 's1'])
    expect([...journal.detached]).toEqual(['old', 's1'])
    expect(journal.expanded).toEqual(['r\0/p/other\0lib'])
    expect(released).toEqual(['a', 'b', terminalPanelId('s1')])
    expect(journal.flush).toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
  })

  it('ends the terminals of the project only after the workspace is written', async () => {
    const { used, journal, kill } = ports()
    const parts = projectParts(repository, panels, sessions)
    await detachProject(repository, parts, 'end', used)
    expect(kill.mock.calls).toEqual([['s1']])
    expect(journal.flush.mock.invocationCallOrder[0]).toBeLessThan(
      kill.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('changes nothing when the engine refuses', async () => {
    const { used, journal, released, kill } = ports(false)
    const parts = projectParts(repository, panels, sessions)
    await detachProject(repository, parts, 'end', used)
    expect(journal.detach).not.toHaveBeenCalled()
    expect(journal.expand).not.toHaveBeenCalled()
    expect(released).toEqual([])
    expect(journal.flush).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
  })
})
