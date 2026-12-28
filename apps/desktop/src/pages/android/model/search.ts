import { useEffect, useState } from 'react'
import { withPage, type SearchFile, type SearchOptions } from '@/shared/search'
import { usePorts, type Engine } from './ports'

type Search = Engine['searchText']

/** The options of a search that the phone has: no filters of files. */
export type SearchFlags = Pick<
  SearchOptions,
  'matchCase' | 'wholeWord' | 'regex'
>

/**
 * The pages of a text search of `worktrees`, one worktree after the other,
 * as the Search view of the desktop asks for them. Leaving the pages, or the
 * abort of `signal`, stops the search on the PC, and no worktree after it
 * starts.
 */
export async function* searchWorktrees(
  search: Search,
  worktrees: string[],
  query: string,
  flags: SearchFlags,
  signal: AbortSignal,
) {
  for (const worktree of worktrees) {
    if (signal.aborted) return
    for await (const page of search(worktree, query, flags, signal))
      yield { worktree, page }
  }
}

/** A text search, and the matches of its pages so far, by file. */
export interface FoundText {
  state: 'idle' | 'searching' | 'done'
  files: SearchFile[]
  /** Whether the search stopped at the limit of the engine. */
  truncated: boolean
  error?: unknown
}

const idle: FoundText = { state: 'idle', files: [], truncated: false }

/** The matches, and the search that they belong to. */
type Kept = FoundText & { search: string }

/**
 * Runs a text search, and gives each change of its matches to `update`,
 * until its end or the abort of `signal`.
 */
async function follow(
  search: Search,
  worktrees: string[],
  query: string,
  flags: SearchFlags,
  signal: AbortSignal,
  update: (change: (found: Kept) => Kept) => void,
) {
  try {
    for await (const { worktree, page } of searchWorktrees(
      search,
      worktrees,
      query,
      flags,
      signal,
    )) {
      // A page can come between the abort and the end of the loop.
      if (signal.aborted) return
      update((found) => ({
        ...found,
        files: withPage(found.files, worktree, page.matches),
        truncated: found.truncated || page.truncated,
      }))
    }
    if (!signal.aborted) update((found) => ({ ...found, state: 'done' }))
  } catch (error) {
    if (!signal.aborted) update((found) => ({ ...found, ...idle, error }))
  }
}

/**
 * The text search of the worktrees of a workspace: each page adds its
 * matches as it comes. A new search, `run` of the same query included, and
 * the end of the view stop the search before it at once on the PC. Without
 * a query nothing searches. While `enabled` is false, the search stops and
 * its matches so far stay; it starts again when `enabled` is true again.
 * The matches go with the view.
 */
export function useTextSearch({
  worktrees,
  query,
  flags,
  run,
  enabled,
}: {
  worktrees: string[]
  query: string
  flags: SearchFlags
  /** The count of the searches that the user asked for: each one searches again. */
  run: number
  enabled: boolean
}): FoundText {
  const { searchText } = usePorts().engine
  // Paths have no NUL, so one string stands for the list.
  const trees = worktrees.join('\0')
  // A workspace whose projects all went has nothing to search.
  const live = enabled && !!query && worktrees.length > 0
  // A new search starts the matches again.
  const search = JSON.stringify([trees, query, flags, run, live])
  const [found, setFound] = useState<Kept>({ search, ...idle })
  if (found.search !== search)
    setFound(
      live
        ? { search, ...idle, state: 'searching' }
        : query
          ? { ...found, search, state: 'idle' }
          : { search, ...idle },
    )
  useEffect(() => {
    if (!live) return
    const stop = new AbortController()
    // Only the matches of this search take its pages.
    void follow(
      searchText,
      trees.split('\0'),
      query,
      flags,
      stop.signal,
      (change) =>
        setFound((current) =>
          current.search === search ? change(current) : current,
        ),
    )
    return () => stop.abort()
  }, [searchText, trees, query, flags, live, search])
  return found
}
