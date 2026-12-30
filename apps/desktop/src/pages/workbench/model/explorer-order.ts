import {
  repositoryNodeId,
  worktreeNodeId,
  type ExplorerRepository,
} from './explorer'
import type { RowMove, WorktreeAction } from './explorer-layout'

export interface RowOrder {
  siblings: ReadonlyMap<string, string>
  previous?: string
  next?: string
  place: (targetId: string, edge: RowMove['edge']) => void
}

/** The menu and the pointer both move a row beside a sibling in this list. */
export function explorerOrder(
  repositories: ExplorerRepository[],
  showing: ReadonlySet<string>,
  moveProject?: (move: RowMove) => void,
  change?: (repo: ExplorerRepository, action: WorktreeAction) => void,
) {
  const result = new Map<string, RowOrder>()
  function group(members: [string, string][], move: (move: RowMove) => void) {
    if (members.length < 2) return
    const siblings = new Map(members)
    members.forEach(([id, path], index) => {
      result.set(id, {
        siblings,
        previous: members[index - 1]?.[0],
        next: members[index + 1]?.[0],
        place(targetId, edge) {
          const target = siblings.get(targetId)
          if (target && path !== target) move({ path, target, edge })
        },
      })
    })
  }
  if (moveProject) {
    const projects: [string, string][] = []
    for (const repo of repositories) {
      if (repo.project) projects.push([repositoryNodeId(repo), repo.project])
    }
    if (projects.length === repositories.length) group(projects, moveProject)
  }
  if (change) {
    for (const repo of repositories) {
      const show = showing.has(repositoryNodeId(repo))
      const neighbors = repo.worktrees
        .filter((tree) => show || !tree.hidden)
        .map((tree) => tree.path)
      group(
        neighbors.map((path) => [worktreeNodeId(path), path]),
        (move) => change(repo, { kind: 'move', ...move, neighbors }),
      )
    }
  }
  return result
}
