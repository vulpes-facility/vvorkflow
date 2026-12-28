import {
  openFolder,
  openWorkspace,
  saveWorkspaceState,
  type Workspace,
} from '@/shared/api'
import { DraftBook } from '../model/drafts'
import type { Checkout, Opened } from '../model/ports'

export async function openProjects(path: string): Promise<Opened> {
  const workspace = await openWorkspace(path)
  return loadProjects(
    workspace,
    new DraftBook(workspace.key, workspace.state, saveWorkspaceState),
  )
}

export async function loadProjects(
  workspace: Workspace,
  drafts: DraftBook,
): Promise<Opened> {
  const repositories = await Promise.allSettled(
    workspace.projects.map(openFolder),
  )
  const trees: Checkout[] = []
  const unavailable: string[] = []
  for (const [i, result] of repositories.entries()) {
    if (result.status === 'rejected') {
      unavailable.push(workspace.projects[i])
      continue
    }
    const repo = result.value
    for (const tree of repo.worktrees) {
      if (!trees.some((t) => t.worktree === tree.path))
        trees.push({
          name: repo.name,
          worktree: tree.path,
          branch: tree.branch,
        })
    }
  }
  return {
    workspace,
    trees,
    drafts,
    unavailable,
  }
}
