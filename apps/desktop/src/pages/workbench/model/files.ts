import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useRef, useState } from 'react'
import { ChangesContext } from './changes'

/** The text of a file, byte for byte, and its version. */
export interface FileText {
  text: string
  /** A value that changes when the bytes change, such as their hash. */
  version: string
}

/**
 * The answer of a write: the new version, or a conflict when the file is not
 * at the version that the edits started from.
 */
export type WriteAnswer = { version: string } | { conflict: true }

/**
 * The text files of the open worktrees (`docs/architecture.md`, "Files"):
 * the engine in the app, or sample files in the stories. The front end does
 * not know if the engine is local or remote. Queries keep their answers under
 * `id`, as for the Explorer.
 */
export interface FileSource {
  id: string
  /**
   * Reads a file. Rejects with an error whose message tells why, for example
   * for a file that is not text.
   */
  read: (worktree: string, path: string) => Promise<FileText>
  /**
   * Writes a file when it is at the version `expected`. Rejects with an
   * error for each other refusal.
   */
  write: (
    worktree: string,
    path: string,
    text: string,
    expected: string,
  ) => Promise<WriteAnswer>
  /**
   * Reads a file in the commit `HEAD` of its worktree, for the diff.
   * Resolves to null for a file that is not in that commit, which the diff
   * shows as new; rejects with an error for each other refusal.
   */
  head?: (worktree: string, path: string) => Promise<FileText | null>
  /** Reads the PDF snapshot, converting a copy of an Office file on request. */
  document?: (worktree: string, path: string) => Promise<Uint8Array>
  /**
   * Makes the URL of an image, a video, or a sound, for its state now.
   * A later change of the file needs a new URL.
   */
  mediaUrl?: (worktree: string, path: string) => Promise<string>
}

function message(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown)
}

/** The answer of one save in the order of the saves. */
type Saved = { ok: true; version: string } | { ok: false }

/**
 * One open file: the text of the disk, which reads again when the window
 * gets the focus, and the saves of its edits (`docs/architecture.md`,
 * "Files", "Text", rules 6 to 8).
 *
 * - A save sends the version that its edits started from, which the editor
 *   gives. A save that finds another version on the disk is a conflict, which
 *   the user resolves: write over the file with the version of a new read, or
 *   take the text of the disk.
 * - The saves go one after the other, in the order of the user. A save that
 *   waits for a save that wrote takes its version, because its edits are on
 *   that text; after a save that did not write, it keeps its own.
 */
export function useOpenFile(
  source: FileSource,
  worktree: string,
  path: string,
  /** Whether the file shows as a diff with its text in `HEAD`. */
  diff = false,
) {
  const queryClient = useQueryClient()
  // Each read watches its worktree first, so that no change is lost.
  const changes = useContext(ChangesContext)
  const queryKey = ['file', source.id, worktree, path]
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      await changes?.watch(worktree)
      return source.read(worktree, path)
    },
  })
  const { head } = source
  const committed = useQuery({
    queryKey: ['head', source.id, worktree, path],
    queryFn: async () => {
      await changes?.watch(worktree)
      return head!(worktree, path)
    },
    enabled: diff && head !== undefined,
  })
  /** The text of a save that found another version on the disk. */
  const [conflict, setConflict] = useState<string>()
  /** The error of the last save. */
  const [problem, setProblem] = useState<string>()
  const last = useRef<Promise<Saved> | undefined>(undefined)

  async function write(text: string, expected: string): Promise<Saved> {
    setProblem(undefined)
    try {
      const answer = await source.write(worktree, path, text, expected)
      if ('conflict' in answer) {
        setConflict(text)
        return { ok: false }
      }
      queryClient.setQueryData<FileText>(queryKey, {
        text,
        version: answer.version,
      })
      return { ok: true, version: answer.version }
    } catch (thrown) {
      setProblem(message(thrown))
      return { ok: false }
    }
  }

  return {
    /** The text of the disk, once it is read. */
    disk: query.data,
    /** The text in `HEAD` for a diff: empty for a file that is not in it. */
    original: diff
      ? committed.data === null
        ? ''
        : committed.data?.text
      : undefined,
    /** Why the file did not open; for a diff, also why `HEAD` did not read. */
    failure:
      (query.data ? undefined : query.error?.message) ??
      (diff && committed.data === undefined
        ? committed.error?.message
        : undefined),
    /** The error of the last save, or of a later read, while the text stays. */
    problem: problem ?? (query.data ? query.error?.message : undefined),
    conflict,
    /** Reads the file again, and its text in `HEAD` for a diff. */
    reread: () => {
      if (diff) void committed.refetch()
      return query.refetch()
    },
    /**
     * Saves the text of the editor, from the version that it started from.
     *
     * @returns Whether the disk has the text.
     */
    save(text: string, expected: string): Promise<boolean> {
      const before = last.current
      const next = (async (): Promise<Saved> => {
        if (!before) return write(text, expected)
        const done = await before
        return write(text, done.ok ? done.version : expected)
      })()
      last.current = next
      return next.then((done) => {
        // Only a save already in the queue can inherit this version. A
        // later save may start from a new read of another program's edits.
        if (last.current === next) last.current = undefined
        return done.ok
      })
    },
    /** Writes the text of the conflict over the file that is on the disk now. */
    async overwrite(): Promise<boolean> {
      const text = conflict
      setConflict(undefined)
      if (text === undefined) return false
      const read = await query.refetch()
      if (!read.isSuccess) return false
      const done = await write(text, read.data.version)
      return done.ok
    },
    /**
     * Reads the file again for the user, who drops the edits.
     *
     * @returns The text of the disk, which the editor then takes.
     */
    async takeDisk(): Promise<FileText | undefined> {
      setConflict(undefined)
      const read = await query.refetch()
      // A failed refetch can still carry the previous text from the cache.
      return read.isSuccess ? read.data : undefined
    },
    cancelConflict() {
      setConflict(undefined)
    },
  }
}
