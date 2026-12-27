import { expect, it } from 'vitest'
import { WorkspaceDisplay } from '@/pages/workbench/model/workspace-display'
import type { WorkspaceSection } from '@/shared/api'

it('removes only the selected engine row and fences a late completion', async () => {
  const page = new WorkspaceDisplay()
  const list = (engine: string | null): WorkspaceSection => ({
    engine,
    current: !engine,
    error: null,
    settings: false,
    workspaces: ['app', 'docs'].map((key) => ({
      key,
      name: key,
      file: null,
      drafts: 0,
      terminals: 0,
      window: null,
    })),
  })
  page.open({ current: 'build', engines: [] }, true, async (id) => list(id))
  await Promise.all([page.freshAnswer(null), page.freshAnswer('build')])
  let finish!: (section: WorkspaceSection) => void
  const late = new Promise<WorkspaceSection>((resolve) => {
    finish = resolve
  })
  page.refresh(['build'], () => late)
  page.forget('build', 'app')
  finish(list('build'))
  await late
  await expect(page.freshAnswer('build')).rejects.toThrow('closed')
  expect(page.snapshot().get(null)?.entries).toHaveLength(2)
  expect(
    page
      .snapshot()
      .get('build')
      ?.entries.map((row) => row.key),
  ).toEqual(['docs'])
})
