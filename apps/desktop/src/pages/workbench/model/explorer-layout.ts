import {
  repositoryKey,
  type ExplorerRepository,
  type ExplorerWorktree,
} from './explorer'

export interface RowMove {
  path: string
  target: string
  edge: 'before' | 'after'
}

export type WorktreeAction =
  | { kind: 'visibility'; path: string; hidden: boolean }
  | ({ kind: 'move'; neighbors: string[] } & RowMove)

interface Scope {
  engine: string
  workspace: string
  repository: string
}

export interface ExplorerChange extends Scope {
  action: WorktreeAction | { kind: 'sync'; paths: string[] }
}

export interface ExplorerPreference extends Scope {
  rows: { path: string; hidden: boolean; missing?: number }[]
}

/** Use only the checkouts the engine just opened. Preferences cannot add a path. */
export function explorerLayout(
  repositories: ExplorerRepository[],
  preferences: readonly ExplorerPreference[] | undefined,
  engine: string,
  workspace?: string,
) {
  const saved = new Map(
    preferences
      ?.filter((view) => view.engine === engine && view.workspace === workspace)
      .map((view) => [view.repository, view.rows]),
  )
  const ordered = repositories.map((repo) => {
    // A plain folder or an older engine can omit the repository ID.
    // Keep its key when a different checkout becomes the first visible one.
    const repositoryId = repositoryKey(repo)
    const rows = saved.get(repositoryId)
    if (!rows) return repo
    const live = new Map(repo.worktrees.map((tree) => [tree.path, tree]))
    const worktrees: ExplorerWorktree[] = []
    for (const row of rows) {
      const tree = live.get(row.path)
      if (!tree) continue
      live.delete(row.path)
      worktrees.push(row.hidden ? { ...tree, hidden: true } : tree)
    }
    return {
      ...repo,
      repositoryId,
      worktrees: [...worktrees, ...live.values()],
    }
  })
  const visible = ordered.flatMap((repo) => {
    const worktrees = repo.worktrees.filter((tree) => !tree.hidden)
    return worktrees.length ? [{ ...repo, worktrees }] : []
  })
  return { ordered, visible }
}

/** File writes need a current grant and the version of a complete workspace. */
export function canOrderProjects(
  workspace:
    | { file?: string | null; version?: string | null; projects: string[] }
    | undefined,
  repositories: ExplorerRepository[],
  permissions: readonly string[] | null | undefined,
) {
  if (
    !workspace?.file ||
    !workspace.version ||
    repositories.length < 2 ||
    (permissions !== null && !permissions?.includes('files.write'))
  )
    return false
  const opened = new Set(repositories.flatMap(projectsOf))
  return workspace.projects.every((project) => opened.has(project))
}

export function projectsOf(repository: ExplorerRepository): string[] {
  return repository.project
    ? [repository.project, ...(repository.alsoOpened ?? [])]
    : []
}

/** Projects of the same repository share one row. Move them as one group. */
export function moveBeside(
  paths: string[],
  move: RowMove,
  group = [move.path],
) {
  const moving = new Set(group)
  if (!paths.includes(move.path) || moving.has(move.target)) return paths
  const kept = paths.filter((path) => !moving.has(path))
  const at = kept.indexOf(move.target)
  if (at === -1) return paths
  kept.splice(
    at + Number(move.edge === 'after'),
    0,
    ...paths.filter((path) => moving.has(path)),
  )
  return kept
}
