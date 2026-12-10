/** The options of a search. */
export interface SearchOptions {
  matchCase: boolean
  wholeWord: boolean
  regex: boolean
}

/** One match. Each column, start, and length counts UTF-16 code units. */
export interface SearchMatch {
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
