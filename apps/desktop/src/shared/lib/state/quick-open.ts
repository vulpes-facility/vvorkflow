import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { childPath, displayPath } from '../paths/display-path'
import { engineScope, useActiveEngine } from './query-scope'

/** The pause in the typing, in milliseconds, before Quick Open asks the engine. */
export const QUICK_OPEN_PAUSE = 50

/** The request `search.files`: the best files of the worktrees for a text. */
export type QuickOpenList = (
  worktrees: string[],
  query: string,
) => Promise<{ files: { worktree: string; path: string }[] }>

/** A file of the Quick Open list, as the desktop and Android show it. */
export interface QuickOpenFile {
  id: string
  worktree: string
  path: string
  /** The name of the file. */
  name: string
  /** Its folder, after its worktree when the list has more than one worktree. */
  detail: string
}

export function quickOpenFile(
  { worktree, path }: { worktree: string; path: string },
  manyWorktrees: boolean,
): QuickOpenFile {
  const names = path.split('/')
  return {
    id: worktree + '\0' + path,
    worktree,
    path,
    name: names.at(-1)!,
    detail: displayPath(
      childPath(manyWorktrees ? worktree : '', names.slice(0, -1).join('/')),
    ),
  }
}

/**
 * The files of Quick Open for `text` (`docs/architecture/tools.md`, rule 9).
 * The engine ranks the files of all the worktrees for each text, in one
 * request, which waits for a pause in the typing, so that fast typing does
 * not list the worktrees for each key. A new text stops the list of the text
 * before on the engine, and the list of the text before stays until the new
 * one comes. Without `list`, nothing is asked.
 */
/** The key of a Quick Open list of the source `source` of the engine `engine`. */
export function quickOpenKey(
  engine: string,
  source: string | undefined,
  worktrees: readonly string[],
  text: string,
) {
  return [
    ...engineScope(engine),
    'quick-open',
    source,
    worktrees,
    text,
  ] as const
}

export function useQuickOpen({
  source,
  worktrees,
  text,
  list,
}: {
  /** The engine or the PC, so that two of them never share a list. */
  source?: string
  worktrees: readonly string[]
  text: string
  list?: QuickOpenList
}) {
  const [asked, setAsked] = useState(text)
  useEffect(() => {
    if (!list) return
    const timer = setTimeout(() => setAsked(text), QUICK_OPEN_PAUSE)
    return () => clearTimeout(timer)
  }, [list, text])
  const listed = useQuery({
    queryKey: quickOpenKey(useActiveEngine(), source, worktrees, asked),
    // A list of the worktrees before can show until the new one comes, so
    // each list keeps whether it has more than one worktree.
    queryFn: async () => ({
      ...(await list!([...worktrees], asked)),
      manyWorktrees: worktrees.length > 1,
    }),
    enabled: !!list,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  })
  return {
    files: (listed.data?.files ?? []).map((file) =>
      quickOpenFile(file, listed.data!.manyWorktrees),
    ),
    /** No list has come yet. */
    pending: !!list && listed.isPending,
    error: listed.error ?? undefined,
    /** The files can be the files of the text before. */
    stale:
      !!list &&
      (asked !== text || listed.isPending || listed.isPlaceholderData),
    retry: () => void listed.refetch(),
  }
}
