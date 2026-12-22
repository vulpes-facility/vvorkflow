import { errorText } from '@/shared/lib'

/** The options of a search. */
export interface SearchOptions {
  matchCase: boolean
  wholeWord: boolean
  regex: boolean
  include?: string
  exclude?: string
  folder?: string
  includeIgnored?: boolean
}

/** One match. Each column, start, and length counts UTF-16 code units. */
export interface SearchMatch {
  version: string
  /** The file, relative to its worktree. */
  path: string
  /** The line, from 1. */
  line: number
  /** The column of the match in the line, from 0. */
  column: number
  /** A part of the line around the match. */
  preview: string
  /** The match in `preview`. */
  start: number
  length: number
}

/**
 * A page of the matches of a worktree, and whether the search stopped
 * before the end, at the limit of the engine.
 */
export interface SearchResult {
  matches: SearchMatch[]
  truncated: boolean
}

/** The matches of one file of one worktree. */
export interface SearchFile {
  worktree: string
  path: string
  matches: SearchMatch[]
}

/**
 * The files of a result with the matches of a page of `worktree`, by file,
 * in the order of the engine. The files before stay as they were.
 */
export function withPage(
  files: SearchFile[],
  worktree: string,
  matches: SearchMatch[],
): SearchFile[] {
  if (!matches.length) return files
  const next = [...files]
  for (const match of matches) {
    const last = next.at(-1)
    if (last?.worktree === worktree && last.path === match.path)
      next[next.length - 1] = {
        ...last,
        matches: [...last.matches, match],
      }
    else next.push({ worktree, path: match.path, matches: [match] })
  }
  return next
}

/**
 * Gives each page of a search to `take` while it returns true. Leaving the
 * pages before the last one stops the search.
 */
export async function eachPage(
  pages: AsyncIterable<SearchResult>,
  take: (page: SearchResult) => boolean,
) {
  for await (const page of pages) if (!take(page)) return
}

export type ReplaceMatches = (request: {
  search: SearchOptions & { query: string; worktree: string }
  path: string
  replacement: string
  count: number
  expected: string
}) => Promise<unknown>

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
