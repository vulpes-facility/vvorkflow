/** The best files of one worktree for the text of Quick Open. */
export interface RankedFiles {
  worktree: string
  /** The rank of the engine, the lowest first, and the best files first. */
  files: { path: string; score: number }[]
}

/** The files that Quick Open shows. */
const SHOWN = 100

/**
 * The best files of the worktrees, which the engine ranks for each
 * worktree: the lowest rank first, then the shorter path, then the order of
 * the worktrees and of the files of each.
 */
export function bestFiles(lists: RankedFiles[]) {
  return lists
    .flatMap(({ worktree, files }) =>
      files.map(({ path, score }) => ({ worktree, path, score })),
    )
    .sort((a, b) => a.score - b.score || a.path.length - b.path.length)
    .slice(0, SHOWN)
}
