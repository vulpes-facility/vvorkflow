import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import type { Terminal } from '@xterm/xterm'
import { readColorToken } from '../lib'

/** The most matches that a find in a terminal highlights and counts. */
export const TERMINAL_FIND_LIMIT = 1000

/** The options of a find in a terminal. */
export interface TerminalFindOptions {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

/**
 * The matches of a find: their count, up to the limit, the 1-based number of
 * the selected match among them, and whether the limit hides more matches.
 */
export interface TerminalFindResults {
  total: number
  current?: number
  capped: boolean
}

/**
 * The find of one terminal, in its screen and its scrollback
 * (docs/architecture/terminals.md, "Find").
 */
export interface TerminalFind {
  /**
   * Highlights each match of `query` and selects one of them. A step selects
   * the match before (`previous`, older output) or after (`next`, newer
   * output) the selected match. Without a step, the selected match stays
   * while it still matches, and the find otherwise selects the last match
   * before it, so the newest output comes first. The query MUST be valid
   * for the options: a regular expression of JavaScript for `regex`.
   */
  find(
    query: string,
    options: TerminalFindOptions,
    step?: 'previous' | 'next',
  ): void
  /**
   * Removes the highlights and the selection of the last find. Without a
   * find, the selection of the user stays.
   */
  clear(): void
  /** Gives the focus to the input of the terminal. */
  focus(): void
  /**
   * Calls `listener` with the matches after each find, also when new output
   * changes them. Answers the function that stops it.
   */
  onResults(listener: (results: TerminalFindResults) => void): () => void
}

const sameOptions = (one: TerminalFindOptions, other: TerminalFindOptions) =>
  one.caseSensitive === other.caseSensitive &&
  one.wholeWord === other.wholeWord &&
  one.regex === other.regex

/**
 * The colors of the matches, from the tokens of the current scheme: the
 * colors of a match in the editor, and the ring around the selected match,
 * so that it differs by more than its color (WCAG 2.2 SC 1.4.1).
 */
function decorations(): NonNullable<ISearchOptions['decorations']> {
  const match = readColorToken('--editor-match')
  const current = readColorToken('--editor-match-current')
  return {
    matchBackground: match,
    matchOverviewRuler: match ?? '',
    activeMatchBackground: current,
    activeMatchBorder: readColorToken('--ring'),
    activeMatchColorOverviewRuler: current ?? '',
  }
}

/**
 * Gives a terminal the find of the xterm.js search add-on. `refresh` finds
 * again with the colors of a new scheme.
 */
export function terminalFind(terminal: Terminal) {
  const addon = new SearchAddon({ highlightLimit: TERMINAL_FIND_LIMIT })
  terminal.loadAddon(addon)
  let last: { query: string; options: TerminalFindOptions } | undefined
  const listeners = new Set<(results: TerminalFindResults) => void>()
  const results = addon.onDidChangeResults(({ resultIndex, resultCount }) => {
    const found: TerminalFindResults = {
      total: resultCount,
      capped: resultCount >= TERMINAL_FIND_LIMIT,
      ...(resultIndex >= 0 && { current: resultIndex + 1 }),
    }
    for (const listener of listeners) listener(found)
  })
  function find(
    query: string,
    options: TerminalFindOptions,
    step?: 'previous' | 'next',
  ) {
    if (!step && last?.query === query && sameOptions(last.options, options))
      return
    // The add-on highlights again only for another query, so another option
    // starts a new find, which keeps the selected match while it matches.
    if (last && !sameOptions(last.options, options)) addon.clearDecorations()
    last = { query, options }
    const search = { ...options, decorations: decorations() }
    if (step === 'next') addon.findNext(query, search)
    else addon.findPrevious(query, { ...search, incremental: !step })
  }
  function refresh() {
    if (!last) return
    const { query, options } = last
    addon.clearDecorations()
    last = undefined
    find(query, options)
  }
  // The normal screen and the alternate screen have their own text.
  const screen = terminal.buffer.onBufferChange(refresh)
  return {
    find,
    clear() {
      if (!last) return
      last = undefined
      addon.clearDecorations()
      terminal.clearSelection()
    },
    focus: () => terminal.focus(),
    onResults(listener: (results: TerminalFindResults) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    refresh,
    dispose() {
      screen.dispose()
      results.dispose()
      listeners.clear()
    },
  } satisfies TerminalFind & { refresh(): void; dispose(): void }
}
