import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { freshAnswer } from '@/pages/workbench/api/engine-workspaces'
import {
  freshEntry,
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
describe('an action on a row of the last answer', () => {
  it('acts at once on a row of a fresh answer', async () => {
    const shown = { ...last('build', ['/srv/ci/runner']), refreshing: false }
    const answer = vi.fn()
    const fresh = await freshEntry(shown, shown.entries[0]!, answer)
    expect(fresh.entry).toBe(shown.entries[0])
    expect(answer).not.toHaveBeenCalled()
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

describe('the fresh answer of an engine', () => {
  function shownView() {
    const client = new QueryClient()
    const list = deferred<WorkspaceSection[]>()
    const read = vi.fn(() => list.promise)
    const probe = deferred<WorkspaceSection | null>()
    const ask = vi.fn(() => probe.promise)
    const observers = [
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
    const stops = observers.map((observer) => observer.subscribe(() => {}))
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
    const answer = freshAnswer(view.client, 'build', last('build', []))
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
    const answer = freshAnswer(view.client, null, last(null, []))
    view.list.resolve([section('build')])
    view.probe.resolve(section(null, { workspaces: [row('/work/app')] }))
    expect((await answer)?.entries.map(({ key }) => key)).toEqual(['/work/app'])
    expect(view.ask).toHaveBeenCalledTimes(1)
    view.close()
  })

  it('keeps the shown group when no read of the view runs', async () => {
    const shown = last('build', ['/srv/ci/runner'])
    const group = await freshAnswer(new QueryClient(), 'build', shown)
    expect(group?.refreshing).toBe(false)
    expect(group?.entries).toEqual(shown.entries)
  })
})
