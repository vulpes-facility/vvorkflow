import { describe, expect, it } from 'vitest'
import {
  continuedKeys,
  endTerminals,
  showsIn,
  terminalWorktree,
  worktreeOf,
} from '../src/pages/workbench/model/terminal-owner'
import type { Repository, SessionInfo } from '../src/shared/api'

const session = (id: string, workspace?: string): SessionInfo => ({
  id,
  title: id,
  folder: '/code/api',
  columns: 80,
  rows: 24,
  workspace,
})

describe('the owner of a terminal', () => {
  it('shows a session with a key only in the window that owns the key', () => {
    const owner = {
      keys: new Set(['/code/app.vvorkflow-workspace', '/code/api']),
      named: new Set(['named']),
      detached: new Set(['detached']),
      shown: new Set(['shown']),
    }
    expect(showsIn(session('own', '/code/api'), owner)).toBe(true)
    expect(showsIn(session('other', '/code/web'), owner)).toBe(false)
    // The saved tabs of a workspace do not take a session of another owner.
    expect(showsIn(session('named', '/code/web'), owner)).toBe(false)
    expect(showsIn(session('detached', '/code/api'), owner)).toBe(false)
    expect(showsIn(session('shown', '/code/web'), owner)).toBe(true)
  })

  it('shows a session with no key only where the user showed it', () => {
    const owner = {
      keys: new Set(['/code']),
      named: new Set(['named']),
      detached: new Set<string>(),
      shown: new Set(['shown']),
    }
    // The folder of the session is in the workspace, which takes nothing.
    expect(showsIn(session('started-elsewhere'), owner)).toBe(false)
    expect(showsIn(session('named'), owner)).toBe(true)
    expect(showsIn(session('shown'), owner)).toBe(true)
  })

  it('continues the workspaces of the sessions that the saved tabs name', () => {
    const state = {
      groups: [
        {
          tabs: [
            { kind: 'terminal', sessionId: 'a' },
            { kind: 'terminal', sessionId: 'b' },
            { kind: 'terminal', sessionId: 'c' },
            { kind: 'terminal', sessionId: 'gone' },
          ],
        },
      ],
    }
    const sessions = [
      session('a', '/code/api'),
      session('b', '/code/app.vvorkflow-workspace'),
      session('c'),
      session('d', '/code/web'),
      session('e', '/code/api'),
    ]
    expect(
      continuedKeys(state, sessions, '/code/app.vvorkflow-workspace'),
    ).toEqual(['/code/api'])
    expect(continuedKeys(undefined, sessions, '/code/api')).toEqual([])
  })
})

describe('the folder of a new terminal', () => {
  const repository = (path: string, ...linked: string[]): Repository => ({
    git: true,
    name: path,
    worktrees: [
      { path, current: true },
      ...linked.map((tree) => ({ path: tree, current: false })),
    ],
  })

  it('takes the deepest worktree that holds a place', () => {
    const trees = ['C:\\code\\api', 'C:\\code\\api\\.worktrees\\fix']
    expect(worktreeOf('C:\\code\\api\\.worktrees\\fix\\src', trees)).toBe(
      trees[1],
    )
    expect(worktreeOf('C:\\code\\api-old', trees)).toBeUndefined()
    expect(worktreeOf(undefined, trees)).toBeUndefined()
  })

  it('starts in the viewed worktree, or the first project that opened', () => {
    const projects = [
      undefined,
      repository('/code/api', '/code/api-fix'),
      repository('/code/web'),
    ]
    expect(terminalWorktree(projects, '/code/web/src')).toBe('/code/web')
    expect(terminalWorktree(projects, '/code/api-fix')).toBe('/code/api-fix')
    expect(terminalWorktree(projects, '/elsewhere')).toBe('/code/api')
    expect(terminalWorktree(projects, undefined)).toBe('/code/api')
    expect(terminalWorktree([undefined], undefined)).toBeUndefined()
  })
})

it('ends each terminal, also after one that fails, and then reports the first failure', async () => {
  const ended: string[] = []
  const ending = endTerminals(['a', 'b', 'c'], (id) => {
    if (id === 'a') return Promise.reject(new Error('a is gone'))
    ended.push(id)
  })
  await expect(ending).rejects.toThrow('a is gone')
  expect(ended).toEqual(['b', 'c'])
})
