/** The git status of a path, as the Explorer and the Android files show it. */
export type GitStatus =
  'added' | 'modified' | 'deleted' | 'untracked' | 'conflict' | 'ignored'

export const gitStatusNames: Record<GitStatus, string> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  untracked: 'untracked',
  conflict: 'conflict',
  ignored: 'ignored',
}

/** The status that a screen reader hears after the name of a file or a folder. */
export function gitStatusLabel(status: GitStatus, folder: boolean) {
  return folder
    ? `contains ${gitStatusNames[status]} files`
    : gitStatusNames[status]
}

/** The order of importance, from the most important status. */
const importance: GitStatus[] = [
  'conflict',
  'deleted',
  'modified',
  'added',
  'untracked',
]

/**
 * Finds the status of a path from the changed paths of its worktree.
 *
 * @param path The path relative to the worktree; empty for the worktree.
 * @returns The most important status of the path itself, of the paths in
 * it for a folder, and of a folder above it that git reports as a whole, such
 * as an untracked or an ignored folder. An ignored path in a folder does not
 * make the folder ignored. A path with no change has none.
 */
export function pathStatus(
  changes: readonly { path: string; status: GitStatus }[] | undefined,
  path: string,
  folder: boolean,
): GitStatus | undefined {
  if (!changes) return undefined
  const asFolder = `${path}/`
  const statuses = new Set<GitStatus>()
  for (const change of changes) {
    // The path itself, as a file, or as a folder that git reports as a whole.
    const own = change.path === path || change.path === asFolder
    // A path in the folder; an ignored one does not make the folder ignored.
    const inside =
      folder &&
      (path === '' || change.path.startsWith(asFolder)) &&
      change.status !== 'ignored'
    // A folder above, that git reports as a whole, holds the path.
    const above =
      path !== '' &&
      change.path.endsWith('/') &&
      change.path !== asFolder &&
      path.startsWith(change.path)
    if (own || inside || above) statuses.add(change.status)
  }
  // The most important status wins, so a deletion in an untracked or an
  // ignored folder still shows; ignored shows only when nothing else does.
  return (
    importance.find((status) => statuses.has(status)) ??
    (statuses.has('ignored') ? 'ignored' : undefined)
  )
}
