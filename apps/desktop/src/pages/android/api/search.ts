import {
  experimental_streamedQuery as streamedQuery,
  queryOptions,
} from '@tanstack/react-query'
import { searchText } from '@/shared/api'
import { withPage, type SearchFile, type SearchOptions } from '@/shared/search'

/** The options of a search that the phone has: no filters of files. */
export type SearchFlags = Pick<
  SearchOptions,
  'matchCase' | 'wholeWord' | 'regex'
>

/** The matches of a search so far, by file, and whether it stopped at its limit. */
export interface FoundText {
  files: SearchFile[]
  truncated: boolean
}

/**
 * The pages of a text search of `worktrees`, one worktree after the other,
 * as the Search view of the desktop asks for them. Leaving the pages, or the
 * abort of `signal`, stops the search on the PC.
 */
async function* searchWorktrees(
  worktrees: string[],
  query: string,
  flags: SearchFlags,
  signal: AbortSignal,
) {
  for (const worktree of worktrees)
    for await (const page of searchText(worktree, query, flags, signal))
      yield { worktree, page }
}

/**
 * The text search of the worktrees of a workspace on the PC `source`: each
 * page adds its matches as it comes. A search that no view shows any more,
 * such as after a new search or Back, stops at once on the PC, and its
 * matches go.
 */
export const textSearch = (
  source: string,
  worktrees: string[],
  query: string,
  flags: SearchFlags,
  /** The count of the searches that the user asked for: each one searches again. */
  run: number,
) =>
  queryOptions({
    queryKey: ['pc', source, 'search', worktrees, query, flags, run],
    queryFn: streamedQuery({
      streamFn: ({ signal }) =>
        searchWorktrees(worktrees, query, flags, signal),
      reducer: (found: FoundText, { worktree, page }) => ({
        files: withPage(found.files, worktree, page.matches),
        truncated: found.truncated || page.truncated,
      }),
      initialValue: { files: [], truncated: false },
    }),
    gcTime: 0,
    staleTime: Infinity,
  })
