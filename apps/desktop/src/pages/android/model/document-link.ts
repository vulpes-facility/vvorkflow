import { locateLink, type Location, type LocateLinks } from '@/shared/api'
import type { FileRef } from './drafts'

/** An entry of an open worktree that a link of a document leads to. */
export type LinkedEntry = Extract<Location, { kind: 'worktree' }>

/**
 * Finds the entry of a link of the Markdown document `document`
 * (docs/architecture/files.md, "Paths of links"). A phone opens only the
 * entries of the open worktrees. Rejects with the reason for each other link.
 */
export async function linkedEntry(
  locate: LocateLinks,
  { worktree, path }: FileRef,
  link: string,
  worktrees: readonly string[],
): Promise<LinkedEntry> {
  const found = await locateLink(locate, {
    base: { kind: 'document', worktree, path },
    path: link,
    worktrees,
    outside: false,
  })
  if (found.kind === 'missing') throw new Error(`${link} does not exist.`)
  if (found.kind !== 'worktree')
    throw new Error(`${link} is not in an open folder of the workspace.`)
  return found
}
