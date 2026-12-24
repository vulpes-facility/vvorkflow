import { errorText } from '@/shared/lib'
import type {
  SearchFile,
  SearchMatch,
  SearchOptions,
  SearchResult,
} from '@/shared/search'

export type { SearchFile, SearchMatch, SearchOptions, SearchResult }

/**
 * Replaces the matches of a search in one file, or only the match `index`
 * of them, and answers the matches of the file after the write.
 */
export type ReplaceMatches = (request: {
  search: SearchOptions & { query: string; worktree: string }
  path: string
  replacement: string
  count: number
  expected: string
  index?: number
}) => Promise<SearchResult>

/** The longest query of a search, in characters (docs/architecture/tools.md). */
export const QUERY_LIMIT = 1000

/**
 * The query of a search from the selection of an editor, with its line breaks
 * as LF, and escaped for a regular expression of the Rust crate `regex` as
 * `regex::escape` escapes: none for an empty selection or one longer than a
 * query.
 */
export function seedQuery(selection: string, regex: boolean) {
  const text = selection.replace(/\r\n?/g, '\n')
  const length = [...text].length
  if (length === 0 || length > QUERY_LIMIT) return
  return regex ? text.replace(/[\\.+*?()|[\]{}^$#&\-~]/g, '\\$&') : text
}

/**
 * The files of a result after a replacement in one file, with the matches
 * that the engine found in the written file: none drops the file.
 */
export function withFileMatches(
  files: SearchFile[],
  worktree: string,
  path: string,
  matches: SearchMatch[],
): SearchFile[] {
  return files.flatMap((file) =>
    file.worktree !== worktree || file.path !== path
      ? [file]
      : matches.length
        ? [{ ...file, matches }]
        : [],
  )
}

/**
 * The row that takes the focus after the replacement of the match `index`
 * of `file`, the file at `place` of the result before: the match at the same
 * place in the file, or else the file that takes its place, or the file
 * before it.
 */
export function nextAfterReplace(
  next: SearchFile[],
  place: number,
  file: SearchFile,
  index: number,
): { file: SearchFile; match?: number } | undefined {
  const same = next[place]
  if (same?.worktree === file.worktree && same.path === file.path)
    return { file: same, match: Math.min(index, same.matches.length - 1) }
  const other = next[place] ?? next[place - 1]
  return other && { file: other }
}

/** Apply only the snapshots in the confirmed result set. Partial failures
 * leave the other files intact and are reported individually. */
export async function replaceResults(
  files: SearchFile[],
  options: SearchOptions & { query: string },
  replacement: string,
  replace: ReplaceMatches,
  dirty: (worktree: string, path: string) => boolean,
  current: () => boolean,
) {
  let changed = 0
  const errors: { worktree: string; path: string; message: string }[] = []
  for (const { worktree, path, matches } of files) {
    if (!current()) break
    if (dirty(worktree, path)) {
      errors.push({ worktree, path, message: 'Unsaved edits.' })
      continue
    }
    const expected = matches[0]?.version
    if (!expected) {
      errors.push({ worktree, path, message: 'Missing file version.' })
      continue
    }
    try {
      await replace({
        search: { ...options, worktree },
        path,
        replacement,
        count: matches.length,
        expected,
      })
      changed += matches.length
    } catch (reason) {
      errors.push({
        worktree,
        path,
        message: errorText(reason),
      })
    }
  }
  return { changed, errors }
}
