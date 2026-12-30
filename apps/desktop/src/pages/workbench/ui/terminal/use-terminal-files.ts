import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Platform } from '@/shared/lib'
import { displayPath } from '../../model/display-path'
import { directoryQuery } from '../../model/explorer'
import type { LooseFileSource } from '../../model/files'
import type { NoticeSource } from '../../model/notices'
import type { TerminalFileHost } from '../../model/terminal-files'
import type { TabOpener } from '../editor-area/tab-opener'
import type { Reveal } from '../editor/reveal'
import type { FilePort } from '../ports'

/** What the file links of the terminals read from the page. */
export interface TerminalFilesInputs {
  /** The engine of the window, whose folder reads the Explorer keeps. */
  engine: string
  files: Pick<
    FilePort,
    | 'source'
    | 'explorer'
    | 'changes'
    | 'externalApps'
    | 'openExternal'
    | 'remoteClass'
  >
  worktrees: string[]
  /** The window uses the engine of this computer. */
  local: boolean
  /** The files outside the worktrees. */
  looseFiles?: LooseFileSource
  /** The extensions that a link opens in the default app of the system. */
  defaultAppExtensions?: readonly string[]
  platform: Platform
  opener: TabOpener
  /** Shows a folder of a worktree in the Explorer. */
  showFolder: (worktree: string, path: string) => void
  reportError: (source: NoticeSource, reason: unknown) => void
}

/** The place of a link, whose column counts from 1. */
function revealAt(line: number | undefined, column?: number) {
  return line === undefined
    ? undefined
    : {
        line,
        column: Math.max((column ?? 1) - 1, 0),
        length: 0,
        at: Date.now(),
      }
}

/**
 * The files that the programs of the terminals name, on the engine of the
 * workspace (docs/architecture/terminals.md, "Links"), and the question for
 * a file outside the open worktrees: its tab shows when it is open, and
 * else the question asks with the full path of the file. Nothing keeps the
 * answer, so each new file asks again. A window that only reads such a file
 * opens it with no question.
 */
export function useTerminalFiles({
  engine,
  files,
  worktrees,
  local,
  looseFiles,
  defaultAppExtensions,
  platform,
  opener,
  showFolder,
  reportError,
}: TerminalFilesInputs) {
  const queryCache = useQueryClient()
  const [outside, setOutside] = useState<{
    token: string
    path: string
    reveal?: Reveal
  }>()
  const openOutside = (token: string, line?: number, column?: number) => {
    if (!looseFiles) return
    const { open, close, local: asks } = looseFiles
    const path = asks ? asks.resolve(token) : open(token)
    void path
      .then((resolved) => {
        const path = displayPath(resolved)
        const reveal = revealAt(line, column)
        const kept = opener.looseToken(path)
        if (!kept && asks) return setOutside({ token, path, reveal })
        opener.loose(path, kept ?? token, reveal)
        // The open tab has its own token.
        if (kept && !asks) return close(token)
      })
      .catch((error: unknown) => reportError('Files', error))
  }
  const openAsked = () => {
    const asked = outside
    setOutside(undefined)
    if (!asked || !looseFiles) return
    void looseFiles
      .open(asked.token)
      .then(() => opener.loose(asked.path, asked.token, asked.reveal))
      .catch((error: unknown) => reportError('Files', error))
  }
  const { source, explorer, changes } = files
  const host: TerminalFileHost | undefined =
    explorer && source
      ? {
          worktrees,
          locate: explorer.locateEntry,
          // The Explorer's reads of the folders, which a change reads again.
          listDirectory: (worktree, path) =>
            queryCache.fetchQuery({
              ...directoryQuery(engine, explorer, changes, worktree, path),
              staleTime: Infinity,
            }),
          openFile: (worktree, path, line, column) =>
            opener.file(worktree, path, 'keep', revealAt(line, column)),
          showFolder,
          refuse: (message) => reportError('Terminal', message),
          defaultAppExtensions,
          apps: files.externalApps,
          // A link of another computer opens a checked copy of its file.
          external:
            files.openExternal &&
            ((target, action) =>
              void files
                .openExternal?.(target, action)
                .catch((error: unknown) => reportError('Files', error))),
          remote: !local,
          classify: files.remoteClass,
          openLoose: looseFiles && openOutside,
          platform,
        }
      : undefined
  return {
    host,
    /** The question for a file outside the open worktrees. */
    outside: {
      path: outside?.path,
      open: openAsked,
      cancel: () => setOutside(undefined),
    },
  }
}
