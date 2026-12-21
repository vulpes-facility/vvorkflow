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

/** The matches of a worktree, and whether the engine stopped at its limit. */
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

/** The matches of a result, by file, in the order of the engine. */
export function filesOf(worktree: string, result: SearchResult): SearchFile[] {
  const files: SearchFile[] = []
  for (const match of result.matches) {
    const last = files.at(-1)
    if (last?.path === match.path) last.matches.push(match)
    else files.push({ worktree, path: match.path, matches: [match] })
  }
  return files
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
