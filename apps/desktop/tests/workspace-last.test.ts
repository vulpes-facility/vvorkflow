import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import {
  freshAnswer,
  opening,
  shownGroups,
} from '@/pages/workbench/api/engine-workspaces'
import {
  freshEntry,
  switchToRow,
  type RunSwitch,
  type SwitchSteps,
  type WorkspaceGroup,
} from '@/pages/workbench/model/workspace-list'
import type { WorkspaceSection } from '@/shared/api'

const row = (key: string, window: 'this' | 'other' | null = null) => ({
  key,
  name: key.slice(key.lastIndexOf('/') + 1),
  file: null,
  drafts: null,
  terminals: 0,
  window,
})

const section = (
  engine: string | null,
  facts: Partial<WorkspaceSection> = {},
): WorkspaceSection => ({
  engine,
  current: false,
  stopped: false,
  error: null,
  settings: false,
  workspaces: [],
  ...facts,
})

const entry = (key: string) => ({
  key,
  name: key.slice(key.lastIndexOf('/') + 1),
  path: key,
  file: false,
  terminals: 0,
})

/** A group of the last answer, which the shown view marks as refreshing. */
const last = (engine: string | null, keys: string[]): WorkspaceGroup => ({
  engine,
  current: false,
  refreshing: true,
  entries: keys.map(entry),
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => (resolve = yes))
  return { promise, resolve }
}

// An action on a row of the last answer waits for the fresh answer of its
// engine, and acts on the fresh row (docs/architecture/workbench.md,
// "Workspaces view", rule 4).
describe('an action on a row', () => {
  it('acts at once on the row of the same workspace in a fresh group', async () => {
    const shown = { ...last('build', ['/srv/ci/runner']), refreshing: false }
    const answer = vi.fn()
    const fresh = await freshEntry(shown, entry('/srv/ci/runner'), answer)
    expect(fresh.entry).toEqual(shown.entries[0])
    expect(answer).not.toHaveBeenCalled()
  })

  // A menu that stays open while the new answer comes keeps the row of the
  // older list.
  it('refuses a row of an older list that the fresh group no longer has', async () => {
    const now: WorkspaceGroup = {
      engine: 'build',
      current: false,
      entries: [entry('/srv/ci/deploy')],
    }
    await expect(
      freshEntry(now, entry('/srv/ci/runner'), vi.fn()),
    ).rejects.toThrow('runner is no longer a recent workspace.')
  })

  it('takes the fresh row, with the window of now', async () => {
    const shown = last('build', ['/srv/ci/runner'])
    const now: WorkspaceGroup = {
      engine: 'build',
      current: false,
      entries: [{ ...entry('/srv/ci/runner'), window: 'other' }],
    }
    const fresh = await freshEntry(shown, shown.entries[0]!, () =>
      Promise.resolve(now),
    )
    expect(fresh.group).toBe(now)
    expect(fresh.entry.window).toBe('other')
  })

  it('refuses a workspace that left the list, and the error of the engine', async () => {
    const shown = last('build', ['/srv/ci/runner'])
    const gone = { engine: 'build', current: false, entries: [] }
    await expect(
      freshEntry(shown, shown.entries[0]!, () => Promise.resolve(gone)),
    ).rejects.toThrow('runner is no longer a recent workspace.')
    await expect(
      freshEntry(shown, shown.entries[0]!, () =>
        Promise.resolve({ ...gone, error: 'The engine does not answer.' }),
      ),
    ).rejects.toThrow('The engine does not answer.')
  })
})

describe('a switch to a row', () => {
  /** The steps of the window: a newer switch replaces the older. */
  function switches() {
    let generation = 0
    const done: string[] = []
    const runSwitch: RunSwitch = async (name, run) => {
      done.push(`start ${name}`)
      const request = ++generation
      return run(() => request === generation)
    }
    const ready = deferred<boolean>()
    const steps = (answer: SwitchSteps['answer']): SwitchSteps => ({
      answer,
      runSwitch,
      ready: () => {
        done.push('ready')
        return ready.promise
      },
      focus: async (_group, entry) => void done.push(`focus ${entry.name}`),
      open: (_group, entry, run) =>
        run(entry.name, async () => void done.push(`open ${entry.name}`)),
    })
    return { runSwitch, done, ready, steps }
  }

  it('writes the backup, then starts the switch, for a fresh row', async () => {
    const { done, ready, steps } = switches()
    const shown = { ...last('build', ['/srv/ci/runner']), refreshing: false }
    ready.resolve(true)
    await switchToRow(shown, shown.entries[0]!, steps(vi.fn()))
    expect(done).toEqual(['ready', 'start runner', 'open runner'])
  })

  it('makes one switch of the wait, the backup and the open', async () => {
    const { done, ready, steps } = switches()
    const shown = last('build', ['/srv/ci/runner'])
    ready.resolve(true)
    await switchToRow(
      shown,
      shown.entries[0]!,
      steps(() => Promise.resolve({ ...shown, refreshing: false })),
    )
    expect(done).toEqual(['start runner', 'ready', 'open runner'])
  })

  it('focuses the window of now with no backup', async () => {
    const { done, steps } = switches()
    const shown = last('build', ['/srv/ci/runner'])
    const now: WorkspaceGroup = {
      engine: 'build',
      current: false,
      entries: [{ ...entry('/srv/ci/runner'), window: 'other' }],
    }
    await switchToRow(
      shown,
      shown.entries[0]!,
      steps(() => Promise.resolve(now)),
    )
    expect(done).toEqual(['start runner', 'focus runner'])
  })

  it('starts nothing when a newer switch started while it waited', async () => {
    const { runSwitch, done, ready, steps } = switches()
    const shown = last('build', ['/srv/ci/runner'])
    const answer = deferred<WorkspaceGroup>()
    const older = switchToRow(
      shown,
      shown.entries[0]!,
      steps(() => answer.promise),
    )
    await runSwitch('deploy', () => Promise.resolve())
    answer.resolve({ ...shown, refreshing: false })
    ready.resolve(true)
    await older
    expect(done).toEqual(['start runner', 'start deploy'])
  })

  it('starts nothing when a newer switch started during the backup', async () => {
    const { runSwitch, done, ready, steps } = switches()
    const shown = last('build', ['/srv/ci/runner'])
    const older = switchToRow(
      shown,
      shown.entries[0]!,
      steps(() => Promise.resolve({ ...shown, refreshing: false })),
    )
    await vi.waitFor(() => expect(done).toContain('ready'))
    await runSwitch('deploy', () => Promise.resolve())
    ready.resolve(true)
    await older
    expect(done).toEqual(['start runner', 'ready', 'start deploy'])
  })
})

describe('the fresh answer of an engine', () => {
  function shownView() {
    const client = new QueryClient()
    const list = deferred<WorkspaceSection[]>()
    const read = vi.fn(() => list.promise)
    const probe = deferred<WorkspaceSection | null>()
    const ask = vi.fn(() => probe.promise)
    const views = [
      new QueryObserver(client, {
        queryKey: ['engine', 'workspaces', 'sections', true],
        queryFn: read,
        gcTime: 0,
      }),
      new QueryObserver(client, {
        queryKey: ['engine', 'workspaces', 'local', true],
        queryFn: ask,
        staleTime: Infinity,
        gcTime: 0,
      }),
    ]
    const stops = views.map((view) => view.subscribe(() => {}))
    return {
      client,
      list,
      read,
      probe,
      ask,
      close: () => stops.forEach((stop) => stop()),
    }
  }

  it('waits for the read that the opening started and asks nothing more', async () => {
    const view = shownView()
    const answer = freshAnswer(view.client, 'build')
    view.list.resolve([
      section('build', { workspaces: [row('/srv/ci/runner', 'this')] }),
    ])
    const group = await answer
    expect(group?.entries.map(({ key, window }) => [key, window])).toEqual([
      ['/srv/ci/runner', 'this'],
    ])
    expect(view.read).toHaveBeenCalledTimes(1)
    view.close()
  })

  it('takes the local engine that no window uses from the probe', async () => {
    const view = shownView()
    const answer = freshAnswer(view.client, null)
    view.list.resolve([section('build')])
    view.probe.resolve(section(null, { workspaces: [row('/work/app')] }))
    expect((await answer)?.entries.map(({ key }) => key)).toEqual(['/work/app'])
    expect(view.ask).toHaveBeenCalledTimes(1)
    view.close()
  })

  // The view can close while the action waits: the probe that ended is then
  // gone, and no new probe may start while the view is hidden.
  it('keeps the probe that ended when the view closes before the list comes', async () => {
    const view = shownView()
    view.probe.resolve(section(null, { workspaces: [row('/work/app')] }))
    await vi.waitFor(() =>
      expect(
        view.client.getQueryData(['engine', 'workspaces', 'local', true]),
      ).toBeTruthy(),
    )
    const answer = freshAnswer(view.client, null)
    view.close()
    await vi.waitFor(() =>
      expect(
        view.client
          .getQueryCache()
          .find({ queryKey: ['engine', 'workspaces', 'local', true] }),
      ).toBeUndefined(),
    )
    view.list.resolve([section('build')])
    expect((await answer)?.entries.map(({ key }) => key)).toEqual(['/work/app'])
    expect(view.ask).toHaveBeenCalledTimes(1)
    expect(view.read).toHaveBeenCalledTimes(1)
  })

  it('rejects, and asks nothing, when the view has no read', async () => {
    const client = new QueryClient()
    await expect(freshAnswer(client, 'build')).rejects.toThrow(
      'The Workspaces view closed before the new list came.',
    )
    expect(client.getQueryCache().getAll()).toHaveLength(0)
  })
})

describe('the sections of the view that opens', () => {
  // A window that opens with the view shown has no list of the windows to
  // show in the place of the answer.
  it('waits also when no list of the windows came yet', () => {
    const client = new QueryClient()
    const view = new QueryObserver(client, {
      queryKey: ['engine', 'workspaces', 'sections', true],
      queryFn: () => new Promise<WorkspaceSection[]>(() => {}),
      placeholderData: (windows?: WorkspaceSection[]) => windows,
    })
    const stop = view.subscribe(() => {})
    const read = view.getCurrentResult()
    expect(read.isPlaceholderData).toBe(false)
    expect(opening(true, read)).toBe(true)
    expect(opening(false, read)).toBe(false)
    stop()
  })

  it('shows the last answers, or the list of the windows, as refreshing', () => {
    const lastList = [section('build', { workspaces: [row('/srv/ci/runner')] })]
    const windows = [section(null, { workspaces: [row('/work/app')] })]
    expect(
      shownGroups(true, lastList, windows).map((group) => [
        group.engine,
        group.refreshing,
      ]),
    ).toEqual([['build', true]])
    expect(shownGroups(true, undefined, windows)[0]?.refreshing).toBe(true)
    const [checking] = shownGroups(
      true,
      [section('lab', { checking: true })],
      windows,
    )
    expect(checking?.checking).toBe(true)
    expect(checking?.refreshing).toBeUndefined()
    expect(shownGroups(false, lastList, windows)[0]?.refreshing).toBe(undefined)
  })
})
