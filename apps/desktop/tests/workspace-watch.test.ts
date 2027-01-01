import { describe, expect, it, vi } from 'vitest'
import type { Workspace } from '@/shared/api'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  Channel: class {},
}))
const {
  EngineRequestError,
  Recovery,
  WorkspaceWatch,
  WorktreeWatch,
  SessionHub,
  removalMessage,
  sameDefinition,
  workspaceFailure,
  routeStream,
} = await import('@/shared/api')
const { editWorkspace, ProfileConflict } =
  await import('../src/pages/workbench/api/workspace-edit')
function deferred() {
  let resolve!: (workspace: Workspace) => void
  const promise = new Promise<Workspace>((finish) => {
    resolve = finish
  })
  return { resolve, promise }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const view = (key: string, version: string): Workspace => ({
  key,
  name: key,
  file: key,
  version,
  projects: ['/one'],
  settings: {},
})

describe('the workspace file watch', () => {
  it('serializes a switch and reads again after an event during a read', async () => {
    const first = deferred()
    const second = deferred()
    const read = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(view('/b', '3'))
    const update = vi.fn()
    const failed = vi.fn()
    const watch = new WorkspaceWatch(read)
    const stop = watch.subscribe({ key: '/a', update, failed })
    stop()
    watch.subscribe({ key: '/b', update, failed })
    expect(read).toHaveBeenCalledTimes(1)
    first.resolve(view('/a', '1'))
    await flush()
    watch.changed()
    watch.changed()
    second.resolve(view('/b', '2'))
    await flush()
    expect(read.mock.calls).toEqual([['/a'], ['/b'], ['/b']])
    expect(update.mock.calls).toEqual([[view('/b', '3')]])
    expect(failed).not.toHaveBeenCalled()
  })

  it('keeps the last valid list on failure and refreshes on repair and reconnect', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(view('/a', '1'))
      .mockRejectedValueOnce(new Error('bad JSON'))
      .mockResolvedValue(view('/a', '2'))
    const update = vi.fn()
    const failed = vi.fn()
    const taken = vi.fn()
    const watch = new WorkspaceWatch(read)
    const route = routeStream({
      hub: new SessionHub(),
      watch: new WorktreeWatch(),
      recovery: new Recovery(async () => {}, [{ restored: watch.changed }]),
      taken,
      workspaceChanged: watch.changed,
    })
    const stop = watch.subscribe({ key: '/a', update, failed })
    await flush()
    route({ event: { event: 'workspace.changed', params: {} }, size: 42 })
    await flush()
    expect(taken).toHaveBeenCalledWith(42)
    expect(failed).toHaveBeenCalledOnce()
    expect(update.mock.calls).toEqual([[view('/a', '1')]])
    route({ event: { event: 'workspace.changed', params: {} }, size: 43 })
    await flush()
    expect(update).toHaveBeenLastCalledWith(view('/a', '2'))
    route({ event: { event: 'connection.closed', params: {} }, size: 50 })
    await flush()
    stop()
    watch.changed()
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('names removed projects and leaves additions quiet', () => {
    const before = view('/a', '1')
    const after = { ...before, projects: ['/one', '/two'] }
    expect(removalMessage(before, after)).toBeUndefined()
    expect(removalMessage(after, before)).toContain('/two')
  })
})

describe('workspace edits on two clients', () => {
  const base = view('/a', '1')
  const latest = {
    ...base,
    version: '2',
    projects: ['/one', '/two'],
    settings: { terminalProfile: 'bash' },
  }
  const read = async () => latest
  const save = () =>
    vi
      .fn()
      .mockRejectedValueOnce(new EngineRequestError('conflict', 'stale'))
      .mockResolvedValue(latest)

  it('moves beside another project on the current settings, but never replaces a concurrent order', async () => {
    const original = { ...base, projects: ['/one', '/two', '/three'] }
    const updated = { ...latest, projects: original.projects }
    const edit = {
      move: { path: '/three', target: '/one', edge: 'before' as const },
      group: ['/three'],
    }
    const write = save()
    await editWorkspace(original, edit, async () => updated, write)
    expect(write).toHaveBeenLastCalledWith(
      '/a',
      ['/three', '/one', '/two'],
      updated.settings,
      '2',
    )
    const raced = save()
    const changed = vi
      .fn()
      .mockResolvedValue({ ...updated, projects: ['/two', '/one', '/three'] })
    await expect(editWorkspace(original, edit, changed, raced)).rejects.toThrow(
      'current project order',
    )
    expect(raced).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledWith('/a')
    for (const version of [null, undefined]) {
      const blocked = vi.fn()
      await expect(
        editWorkspace({ ...original, version }, edit, read, blocked),
      ).rejects.toThrow()
      expect(blocked).not.toHaveBeenCalled()
    }
  })

  it('replays an addition and removal on the latest projects and settings', async () => {
    const add = save()
    await editWorkspace(base, { add: '/three' }, read, add)
    expect(add).toHaveBeenLastCalledWith(
      '/a',
      ['/one', '/two', '/three'],
      latest.settings,
      '2',
    )
    const remove = save()
    await editWorkspace(base, { remove: '/one' }, read, remove)
    expect(remove).toHaveBeenLastCalledWith(
      '/a',
      ['/two'],
      latest.settings,
      '2',
    )
  })
  it('applies a settings edit over a changed list', async () => {
    const write = save()
    await editWorkspace(
      base,
      { settings: { terminalProfile: 'sh' } },
      async () => ({ ...latest, settings: {} }),
      write,
    )
    expect(write).toHaveBeenLastCalledWith(
      '/a',
      latest.projects,
      { terminalProfile: 'sh' },
      '2',
    )
  })
  it('writes only the changed editor fields and preserves a concurrent profile', async () => {
    const write = save()
    await editWorkspace(
      base,
      { settings: { editorWordWrap: false, editorTabSize: 4 } },
      read,
      write,
    )
    expect(write).toHaveBeenLastCalledWith(
      '/a',
      latest.projects,
      { ...latest.settings, editorWordWrap: false, editorTabSize: 4 },
      '2',
    )
    const clear = vi.fn().mockResolvedValue(latest)
    await editWorkspace(
      { ...latest, settings: { ...latest.settings, editorWordWrap: true } },
      { settings: { editorWordWrap: undefined } },
      read,
      clear,
    )
    expect(clear).toHaveBeenCalledWith(
      '/a',
      latest.projects,
      { terminalProfile: 'bash', editorWordWrap: undefined },
      '2',
    )
  })
  it('refuses to overwrite a concurrent change to the same tab size', async () => {
    const write = save()
    await expect(
      editWorkspace(
        base,
        { settings: { editorTabSize: 2 } },
        async () => ({ ...latest, settings: { editorTabSize: 8 } }),
        write,
      ),
    ).rejects.toThrow(/tab size.*8.*2/)
    expect(write).toHaveBeenCalledOnce()
  })
  it('retains both conflicting profile choices and retries only on request', async () => {
    const write = save()
    const edit = { settings: { terminalProfile: 'zsh' } }
    const attempt = editWorkspace(base, edit, read, write)
    await expect(attempt).rejects.toThrow(ProfileConflict)
    await expect(attempt).rejects.toThrow(/bash.*zsh/)
    expect(write).toHaveBeenCalledOnce()
    await editWorkspace(latest, edit, read, write)
    expect(write).toHaveBeenLastCalledWith(
      '/a',
      latest.projects,
      edit.settings,
      '2',
    )
  })
})

describe('filtered remote workspaces', () => {
  const before = {
    ...view('/a', '1'),
    version: null,
    projects: ['/one', '/two'],
  }
  it('updates visible projects and settings without resubscribing to identical data', () => {
    expect(sameDefinition(before, { ...before, projects: ['/two'] })).toBe(
      false,
    )
    expect(
      sameDefinition(before, { ...before, projects: ['/two', '/one'] }),
    ).toBe(false)
    expect(
      sameDefinition(before, {
        ...before,
        projects: [...before.projects, '/three'],
      }),
    ).toBe(false)
    expect(
      sameDefinition(before, {
        ...before,
        settings: { editorWordWrap: false },
      }),
    ).toBe(false)
    const next = { ...before, settings: { terminalProfile: 'sh' } }
    expect(sameDefinition(before, next)).toBe(false)
    expect(
      sameDefinition(next, {
        ...next,
        projects: [...next.projects],
        settings: { ...next.settings },
      }),
    ).toBe(true)
    expect(sameDefinition(before, { ...before, version: '2' })).toBe(false)
  })

  it('displays drive and UNC paths in notices without changing keys', () => {
    const key = '\\\\?\\C:\\a $&.vvorkflow-workspace'
    const project = '\\\\?\\UNC\\host\\share\\one'
    const workspace = { ...before, key, projects: [project] }
    const notice = removalMessage(workspace, before)
    expect(notice).toContain('\\\\host\\share\\one')
    expect(notice).not.toContain('\\\\?\\')
    expect(workspaceFailure(key, new Error(key + ' is invalid.'))).toBe(
      'C:\\a $&.vvorkflow-workspace is invalid.',
    )
    expect(workspace.key).toBe(key)
    expect(workspace.projects).toEqual([project])
  })
})
