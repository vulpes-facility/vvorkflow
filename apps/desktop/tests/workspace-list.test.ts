import { describe, expect, it, vi } from 'vitest'
import {
  choiceId,
  forgetBlocked,
  readsSharing,
  remoteFolderSource,
  type FolderSource,
  withLocal,
  workspaceChoices,
  workspaceFacts,
  workspacesFocus,
  type WorkspaceEntry,
  type WorkspaceGroup,
} from '../src/pages/workbench/model/workspace-list'

const entry = (key: string, facts: Partial<WorkspaceEntry> = {}) => ({
  key,
  name: key.slice(key.lastIndexOf('/') + 1),
  path: key,
  file: false,
  terminals: 0,
  ...facts,
})

describe('the remote folder source', () => {
  const key = '\\\\?\\C:\\repo'
  it('shows the drive path even if the first read fails and sends the original key', async () => {
    const error = new Error('Connection lost.')
    const browse = vi.fn<FolderSource['browse']>().mockRejectedValue(error)
    const source = remoteFolderSource(key, browse)
    expect(source.initialPath).toBe('C:\\repo')
    await expect(source.start()).rejects.toBe(error)
    expect(browse).toHaveBeenCalledExactlyOnceWith({ path: key })
  })

  it.each(['permissionDenied', 'notFound'])(
    'falls back to the root only on startup for %s',
    async (code) => {
      const error = { code }
      const browse = vi.fn<FolderSource['browse']>().mockRejectedValue(error)
      const source = remoteFolderSource(key, browse)
      await expect(source.start()).rejects.toBe(error)
      expect(browse.mock.calls).toEqual([[{ path: key }], [{}]])
      browse.mockClear()
      await expect(source.browse({ path: key })).rejects.toBe(error)
      expect(browse).toHaveBeenCalledExactlyOnceWith({ path: key })
    },
  )
})

describe('workspace list', () => {
  it('tells the terminals, the edits and the window of a row in words', () => {
    expect(workspaceFacts(entry('/w/app'))).toEqual([])
    expect(
      workspaceFacts(
        entry('/w/app', { terminals: 2, drafts: 1, window: 'other' }),
      ),
    ).toEqual(['2 terminals', '1 unsaved edit', 'open in another window'])
    expect(workspaceFacts(entry('/w/app', { window: 'this' }))).toEqual([
      'open in this window',
    ])
    // Only a hidden workspace of the local engine tells it under its name.
    expect(workspaceFacts(entry('/w/app', { sharing: 'hidden' }))).toEqual([
      'hidden from other devices',
    ])
    expect(workspaceFacts(entry('/w/app', { sharing: 'notShared' }))).toEqual(
      [],
    )
  })

  it('keeps a workspace that a window shows, or with a terminal or an edit', () => {
    expect(forgetBlocked(entry('/w/app'))).toBeUndefined()
    expect(forgetBlocked(entry('/w/app', { drafts: 0 }))).toBeUndefined()
    expect(forgetBlocked(entry('/w/app', { window: 'other' }))).toBe(
      'A window shows this workspace.',
    )
    expect(forgetBlocked(entry('/w/app', { terminals: 1 }))).toBe(
      'A terminal of this workspace runs.',
    )
    expect(forgetBlocked(entry('/w/app', { drafts: 3 }))).toBe(
      'This workspace has unsaved edits.',
    )
  })

  it('names the engine of a choice only when the app uses more than one', () => {
    const local: WorkspaceGroup = {
      engine: null,
      current: true,
      entries: [entry('/w/app', { window: 'this' })],
    }
    const remote: WorkspaceGroup = {
      engine: 'pc',
      current: false,
      entries: [entry('/w/app')],
    }
    const name = (engine: string | null) => engine ?? 'Local engine'
    expect(workspaceChoices([local], name).map(({ detail }) => detail)).toEqual(
      ['This window'],
    )
    const both = workspaceChoices([local, remote], name)
    expect(both.map(({ detail }) => detail)).toEqual([
      'Local engine · This window',
      'pc',
    ])
    // The same key on two engines makes two choices.
    expect(new Set(both.map(({ id }) => id)).size).toBe(2)
    expect(both[1].id).toBe(choiceId(remote, remote.entries[0]))
  })
})

// Only the shown Workspaces view asks the local engine that no window uses,
// and reads what the other devices see only while that engine answers
// (docs/architecture/workbench.md, "Workspaces view", rule 1).
describe('the local engine in the list', () => {
  const build: WorkspaceGroup = {
    engine: 'build',
    current: true,
    entries: [entry('/srv/ci/runner')],
  }
  const running: WorkspaceGroup = {
    engine: null,
    current: false,
    entries: [entry('/work/app')],
  }

  it('comes first only from the probe of the shown view, or from a window', () => {
    // A closed view, the Welcome tab and the menus have no probe.
    expect(withLocal([build], undefined)).toEqual([build])
    expect(withLocal([build], 'checking')).toEqual([
      { engine: null, current: false, checking: true, entries: [] },
      build,
    ])
    expect(withLocal([build], running)).toEqual([running, build])
    const window = { ...running, current: true }
    expect(withLocal([window, build], running)).toEqual([window, build])
  })

  it('reads what the other devices see only in the shown view of an engine that answers', () => {
    expect(readsSharing(true, [running, build])).toBe(true)
    expect(readsSharing(false, [running, build])).toBe(false)
    expect(readsSharing(true, [build])).toBe(false)
    for (const local of [
      { ...running, stopped: true, entries: [] },
      { ...running, checking: true, entries: [] },
      // The last answer: the engine may not run now.
      { ...running, refreshing: true },
      { ...running, error: 'The engine does not answer.', entries: [] },
    ])
      expect(readsSharing(true, [local, build])).toBe(false)
  })
})

// The status items reveal the Workspaces view (docs/architecture/workbench.md,
// "Workspaces view", rule 11).
describe('the focus of a reveal in the Workspaces view', () => {
  const group = (facts: Partial<WorkspaceGroup>): WorkspaceGroup => ({
    engine: 'build',
    current: true,
    entries: [entry('/r/api'), entry('/r/web', { window: 'this' })],
    ...facts,
  })
  const local = group({ engine: null, current: false })

  it('gives the workspace the row of the window, in the section of its engine', () => {
    expect(workspacesFocus([local, group({})], 'workspace')).toEqual({
      engine: 'build',
      row: '/r/web',
      waiting: false,
    })
  })

  it('gives the engine its section, also when it shows the row', () => {
    expect(workspacesFocus([local, group({})], 'engine')).toEqual({
      engine: 'build',
      waiting: false,
    })
  })

  it('gives the header when the window has no workspace or the list lacks its row', () => {
    const none = group({ entries: [entry('/r/api')] })
    expect(workspacesFocus([none], 'workspace')).toEqual({
      engine: 'build',
      row: undefined,
      waiting: false,
    })
  })

  it('waits on the header while an answer can bring the row', () => {
    for (const facts of [
      { checking: true, entries: [] },
      { refreshing: true, entries: [entry('/r/api')] },
    ]) {
      expect(workspacesFocus([group(facts)], 'workspace')).toEqual({
        engine: 'build',
        row: undefined,
        waiting: true,
      })
    }
    // The last answer already has the row.
    expect(workspacesFocus([group({ refreshing: true })], 'workspace')).toEqual(
      { engine: 'build', row: '/r/web', waiting: false },
    )
  })

  it('never waits for a row of a section with an error or a stopped engine', () => {
    for (const facts of [
      { error: 'Access denied.' },
      { stopped: true, engine: null },
    ]) {
      expect(
        workspacesFocus([group({ ...facts, refreshing: true })], 'workspace'),
      ).toEqual({
        engine: facts.engine === undefined ? 'build' : null,
        row: undefined,
        waiting: false,
      })
    }
  })

  it('has no focus without a section of the engine of the window', () => {
    expect(workspacesFocus([local], 'workspace')).toBeUndefined()
    expect(workspacesFocus([], 'engine')).toBeUndefined()
  })
})
