import { describe, expect, it, vi } from 'vitest'
import {
  WorkspaceDisplay,
  shownGroups,
  sharingDisplay,
} from '@/pages/workbench/model/workspace-display'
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

  it.each([{ refreshing: true }, { refreshing: false, requiresAnswer: true }])(
    'cancels a pending selection on a newer switch (%o)',
    async (state) => {
      const { runSwitch, done, ready, steps } = switches()
      const shown = { ...last('build', ['/srv/ci/runner']), ...state }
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
    },
  )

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

const catalog = {
  current: 'build',
  engines: [{ id: 'build', name: 'Build', address: 'host' }],
}
const warm = {
  display: {
    version: { epoch: 'existing', revision: 9 },
    entries: [
      {
        engine: null,
        revision: 2,
        value: { kind: 'workspaces', data: [row('/app')] },
      },
      {
        engine: 'build',
        revision: 3,
        value: { kind: 'workspaces', data: [row('/srv/web')] },
      },
      {
        engine: null,
        revision: 4,
        value: {
          kind: 'sharing',
          data: [{ ...row('/app'), status: 'hidden' }],
        },
      },
    ],
  },
  overlays: [
    { engine: 'build', key: '/srv/web', window: 'this' as const, drafts: 3 },
  ],
}

describe('the workspace display on a new page', () => {
  it('fills a missing offline section on demand and keeps live empty answers', async () => {
    const page = new WorkspaceDisplay()
    page.open(catalog, true, async (id) =>
      section(id, id ? { error: 'offline' } : {}),
    )
    await Promise.all([page.freshAnswer(null), page.freshAnswer('build')])
    page.seed(warm)
    const groups = shownGroups(catalog, page.snapshot())
    expect(groups[0].entries).toEqual([])
    expect(groups[1]).toMatchObject({ error: 'offline', retained: true })
    expect(groups[1].entries[0]).toMatchObject({ key: '/srv/web', drafts: 3 })
    expect((await page.freshAnswer('build')).entries).toEqual([])
  })
  it('shows both sections, claims, drafts and sharing before any live read', async () => {
    const page = new WorkspaceDisplay(warm)
    const groups = shownGroups(catalog, page.snapshot())
    expect(groups.map((item) => item.entries[0].key)).toEqual([
      '/app',
      '/srv/web',
    ])
    expect(groups[1].entries[0]).toMatchObject({ window: 'this', drafts: 3 })
    expect(sharingDisplay(warm)?.[0].status).toBe('hidden')
    await expect(page.freshAnswer('build')).rejects.toThrow('closed')
  })
  it('keeps display values through remount, and only accepts the live answer of this opening', async () => {
    const page = new WorkspaceDisplay(warm)
    const earlier = deferred<WorkspaceSection>()
    const later = deferred<WorkspaceSection>()
    const shown = () => shownGroups(catalog, page.snapshot())[1]
    page.open(catalog, true, (id) =>
      id ? earlier.promise : Promise.resolve(section(null)),
    )
    await page.freshAnswer(null)
    page.close()
    await expect(page.freshAnswer('build')).rejects.toThrow('closed')
    const read = vi.fn((id: string | null) =>
      id ? later.promise : Promise.resolve(section(null)),
    )
    page.open(catalog, true, read)
    page.refresh(['build'], read)
    expect(read).toHaveBeenCalledTimes(2)
    earlier.resolve(section('build', { workspaces: [row('/wrong')] }))
    await earlier.promise
    expect(shown().entries[0].key).toBe('/srv/web')
    const action = freshEntry(shown(), shown().entries[0], page.freshAnswer)
    later.resolve(section('build', { workspaces: [row('/new')] }))
    await expect(action).rejects.toThrow('no longer')
    expect(shown().entries[0].key).toBe('/new')
  })
  it('coalesces changes during a read and acts only on the next answer', async () => {
    const page = new WorkspaceDisplay(warm)
    const first = deferred<WorkspaceSection>()
    const read = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(section('build', { workspaces: [row('/new')] }))
    page.refresh(['build'], read)
    const action = page.freshAnswer('build')
    page.invalidate(['build'], read)
    page.invalidate(['build'], read)
    expect(read).toHaveBeenCalledTimes(1)
    first.resolve(section('build', { workspaces: [row('/old')] }))
    expect((await action).entries[0].key).toBe('/new')
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('keeps successful rows and counts across offline errors, then drops them on denial', async () => {
    const page = new WorkspaceDisplay(warm)
    const shown = () => shownGroups(catalog, page.snapshot())[1]
    page.open(catalog, true, async (engine) =>
      section(engine, { error: 'Offline' }),
    )
    await page.freshAnswer('build')
    expect(shown().entries).toHaveLength(1)
    expect(shown().retained).toBe(true)
    await expect(
      freshEntry(shown(), shown().entries[0], page.freshAnswer),
    ).rejects.toThrow('Offline')
    page.refresh(['build'], async (id) =>
      section(id, { error: 'Denied', settings: true }),
    )
    await page.freshAnswer('build')
    expect(shown().entries).toHaveLength(0)
    expect(shown().settings).toBe(true)
  })
  it('reads no saved peer on a hidden view and treats empty success as an answer', async () => {
    const page = new WorkspaceDisplay(warm)
    const read = vi.fn(async (id: string | null) => section(id))
    page.open({ ...catalog, current: null }, false, read)
    await page.freshAnswer(null)
    expect(read.mock.calls).toEqual([[null]])
    expect(shownGroups(catalog, page.snapshot())[0].checking).toBeFalsy()
    page.open({ ...catalog, current: null, remoteEnabled: false }, true, read)
    expect(page.snapshot().has('build')).toBe(false)
  })
})
