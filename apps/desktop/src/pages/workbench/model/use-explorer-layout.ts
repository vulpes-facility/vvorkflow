import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent } from 'react'
import { settingsKey } from '@/shared/api'
import { repositoryKey, type ExplorerRepository } from './explorer'
import {
  explorerLayout,
  type ExplorerChange,
  type WorktreeAction,
} from './explorer-layout'
import type { Settings, SettingsSource } from './settings'

/** The engine owns the admitted set. Only the view remembers order and visibility. */
export function useExplorerLayout(
  repositories: ExplorerRepository[],
  source: SettingsSource | undefined,
  settings: Settings | undefined,
  engine: string,
  workspace: string | undefined,
  failed: (error: unknown) => void,
) {
  const cache = useQueryClient()
  const write = source?.editExplorer
  const ready = !!write && !!settings && !!workspace
  function apply(changes: ExplorerChange[]) {
    if (!write || !changes.length) return
    // The answer can already be stale when another window changed a row.
    void write(changes).then(
      () => cache.invalidateQueries({ queryKey: settingsKey }),
      failed,
    )
  }
  // Record the first observed order too, so new checkouts always append.
  // Only discovery starts a sync. A settings notice cannot re-add a
  // forgotten workspace or evicted view.
  const key = ready
    ? JSON.stringify([
        engine,
        workspace,
        repositories.map((repo) => [
          repositoryKey(repo),
          ...repo.worktrees.map((tree) => tree.path),
        ]),
      ])
    : ''
  const synchronize = useEffectEvent(() => {
    if (!workspace) return
    const changes: ExplorerChange[] = []
    for (const repo of repositories) {
      const repository = repositoryKey(repo)
      const paths = repo.worktrees.map((tree) => tree.path)
      const saved = settings?.explorerViews?.find(
        (view) =>
          view.engine === engine &&
          view.workspace === workspace &&
          view.repository === repository,
      )
      const known = new Set(
        saved?.rows
          .filter((row) => row.missing === undefined)
          .map((row) => row.path),
      )
      if (known.size !== paths.length || paths.some((path) => !known.has(path)))
        changes.push({
          engine,
          workspace,
          repository,
          action: { kind: 'sync', paths },
        })
    }
    apply(changes)
  })
  useEffect(() => {
    if (key) synchronize()
  }, [key])
  const change = ready
    ? (repo: ExplorerRepository, action: WorktreeAction) => {
        const scope = { engine, workspace, repository: repositoryKey(repo) }
        // A very large workspace can have evicted this view. A new user
        // choice can create it again without replaying stale hidden flags.
        const saved = settings.explorerViews?.some(
          (view) =>
            view.engine === engine &&
            view.workspace === workspace &&
            view.repository === scope.repository,
        )
        const changes: ExplorerChange[] = []
        if (!saved)
          changes.push({
            ...scope,
            action: {
              kind: 'sync',
              paths: repo.worktrees.map((row) => row.path),
            },
          })
        changes.push({ ...scope, action })
        apply(changes)
      }
    : undefined
  return {
    ...explorerLayout(repositories, settings?.explorerViews, engine, workspace),
    change,
  }
}
