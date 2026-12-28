import { gitSource, readStatus, type WorktreeWatch } from '@/shared/api'

/** The changed paths of a worktree, after the watch of the worktree. */
export async function readChanges(watch: WorktreeWatch, worktree: string) {
  await watch.watch(worktree)
  return readStatus(worktree)
}

/**
 * The two texts of the diff of a file, as the desktop diff reads them: the
 * text in `HEAD`, and the text on the PC. A file that is not in one of them
 * has an empty text there.
 */
export async function readDiff(
  watch: WorktreeWatch,
  worktree: string,
  path: string,
) {
  await watch.watch(worktree)
  const [head, disk] = await Promise.all([
    gitSource.snapshot(worktree, path, 'HEAD'),
    gitSource.snapshot(worktree, path, 'disk'),
  ])
  if (!head && !disk)
    throw new Error(`${path} is neither in HEAD nor on the PC.`)
  return { original: head?.text ?? '', current: disk?.text ?? '' }
}
