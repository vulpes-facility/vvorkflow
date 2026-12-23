import type { GitStatus } from './git-status'

/** The color token of each git status, for the name and the mark of a file. */
export const gitStatusTint: Record<GitStatus, string> = {
  added: 'text-git-added',
  modified: 'text-git-modified',
  deleted: 'text-git-deleted',
  untracked: 'text-git-untracked',
  conflict: 'text-git-conflict',
  ignored: 'text-git-ignored',
}
