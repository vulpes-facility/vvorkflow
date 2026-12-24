import { counted } from '@/shared/lib'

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
  // The file that this page made or copied, which takes its next matches in
  // place: one copy for each file, not one for each match.
  let own: SearchFile | undefined
  for (const match of matches) {
    const last = next.at(-1)
    if (last?.worktree === worktree && last.path === match.path) {
      if (last !== own) {
        own = { ...last, matches: [...last.matches] }
        next[next.length - 1] = own
      }
      own.matches.push(match)
    } else {
      own = { worktree, path: match.path, matches: [match] }
      next.push(own)
    }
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

/** The state of a search, as a Search view tells it. */
export function searchStatus(
  state: 'idle' | 'searching' | 'done',
  files: SearchFile[],
  truncated: boolean,
): string {
  if (state === 'searching') return 'Searching…'
  if (state === 'idle') return ''
  const count = files.reduce((sum, file) => sum + file.matches.length, 0)
  if (count === 0) return 'No results.'
  return `${counted(count, 'result')} in ${counted(files.length, 'file')}.${truncated ? ' The search stops at its limit.' : ''}`
}
