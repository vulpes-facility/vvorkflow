import { describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { forgotten } from '@/pages/workbench/api/engine-workspaces'
import type { WorkspaceSection } from '@/shared/api'

const row = (key: string) => ({
  key,
  name: key.slice(key.lastIndexOf('/') + 1),
  file: null,
  drafts: null,
  terminals: 0,
  window: null,
})

// The section of the local engine with no window comes from the probe of
// the shown Workspaces view, which no read of the list of the windows
// changes (docs/architecture/workbench.md, "Workspaces view", rule 7).
describe('Remove from recent of the local engine with no window', () => {
  function shownView() {
    const client = new QueryClient()
    const probe = vi.fn((): Promise<WorkspaceSection | null> =>
      Promise.resolve({
        engine: null,
        current: false,
        stopped: false,
        error: null,
        settings: false,
        workspaces: [row('/work/app'), row('/work/api')],
      }),
    )
    const observer = new QueryObserver(client, {
      queryKey: ['engine', 'workspaces', 'local', true],
      queryFn: probe,
      staleTime: Infinity,
    })
    const unsubscribe = observer.subscribe(() => {})
    const rows = () =>
      observer.getCurrentResult().data?.workspaces.map(({ key }) => key)
    return { client, probe, rows, unsubscribe }
  }

  it('takes the row out of the answer of the probe and asks nothing more', async () => {
    const view = shownView()
    await vi.waitFor(() => expect(view.rows()).toHaveLength(2))
    forgotten(view.client, null, '/work/app')
    expect(view.rows()).toEqual(['/work/api'])
    expect(view.probe).toHaveBeenCalledTimes(1)
    view.unsubscribe()
  })

  it('leaves the local engine alone for a removal on a remote engine', async () => {
    const view = shownView()
    await vi.waitFor(() => expect(view.rows()).toHaveLength(2))
    forgotten(view.client, 'build', '/work/app')
    expect(view.rows()).toEqual(['/work/app', '/work/api'])
    expect(view.probe).toHaveBeenCalledTimes(1)
    view.unsubscribe()
  })
})
