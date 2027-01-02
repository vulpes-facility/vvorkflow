import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { ChangeSource } from './changes'
import { documentKey } from './editor-documents'
import { engineKeys, fileIds } from './query-keys'
import { errorText, useActiveEngine } from '@/shared/lib'

export interface ByteRange {
  offset: number
  length: number
  revision?: string
}

export interface RangeData {
  bytes: Uint8Array
  size: number
  revision: string
}
export type ReadRange = (range: ByteRange) => Promise<RangeData>

/** Keep only the size refusal in the file cache, never a partial text.
 * Refetching a refusal must not unmount the reader between versions. */
export type FileRead = FileText | { tooLarge: string; revision?: string }
// Mirrors TEXT_LIMIT in vvorkflow-engine/src/files.rs only to skip redundant
// reads of large files. Only a refusal of a full read can start the reader.
const editLimit = 4 * 1024 * 1024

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
  read: (worktree: string, path: string) => Promise<FileRead>
  readRange?: (
    worktree: string,
    path: string,
    range: ByteRange,
  ) => ReturnType<ReadRange>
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
   * Makes a new file with the text, never over a file that is there.
   *
   * @returns The version. Rejects with an error that tells why, also when a
   *   file is there.
   */
  create?: (worktree: string, path: string, text: string) => Promise<string>
  /**
   * Reads a file in the commit `HEAD` of its worktree, for the diff.
   * Resolves to null for a file that is not in that commit, which the diff
   * shows as new; rejects with an error for each other refusal.
   */
  head?: (worktree: string, path: string) => Promise<FileText | null>
  /** Reads the original PDF or Office snapshot without starting an application. */
  document?: (worktree: string, path: string) => Promise<Uint8Array>
  /** Converts a temporary copy to PDF only on a user's explicit request. */
  convertOffice?: (worktree: string, path: string) => Promise<Uint8Array>
  /**
   * Makes the URL of an image, a video, or a sound, for its state now.
   * A later change of the file needs a new URL.
   */
  mediaUrl?: (worktree: string, path: string) => Promise<string>
}

/**
 * The files outside the open worktrees, each by the token of its terminal
 * link (`docs/architecture/files.md`, "Files outside the worktrees"). A token
 * reaches its one file, never its folder.
 */
export interface LooseFileSource {
  /**
   * Keeps a token for a tab, until {@link LooseFileSource.close}.
   *
   * @returns The full path of its file.
   */
  open: (token: string) => Promise<string>
  close: (token: string) => Promise<void>
  /** Reads the file of a token that a tab keeps. */
  read: (token: string) => Promise<FileRead>
  readRange?: (token: string, range: ByteRange) => ReturnType<ReadRange>
  /** Makes the URL of an image, a video, or a sound, for its state now. */
  mediaUrl: (token: string, name: string) => Promise<string>
  /**
   * What only a window of the local engine does with such a file. Without
   * it, a tab only reads the file, and opens with no question.
   */
  local?: LocalLooseFiles
}

/** The question before an open, and the changes of a file, with its token. */
export interface LocalLooseFiles {
  /** The full path of the file of a token, for the question before the open. */
  resolve: (token: string) => Promise<string>
  /** Writes the file of a token that a tab keeps, as {@link FileSource.write}. */
  write: (token: string, text: string, expected: string) => Promise<WriteAnswer>
  /**
   * Makes a new file with the text at a full path outside `worktrees`, which
   * the user chose in the save dialog of the system, never over a file that
   * is there, and keeps its token for a tab, as {@link LooseFileSource.open}
   * does.
   */
  create?: (
    path: string,
    text: string,
    worktrees: readonly string[],
  ) => Promise<{ token: string; name: string; version: string }>
}

/**
 * The one file of a tab, as its viewers read and write it: a file of an open
 * worktree, or a file outside them by the token of its tab.
 */
export interface TabFile {
  /** Names the file in the query cache, after `file`, `head` or `media` ({@link fileIds}). */
  key: readonly string[]
  /** The key of its document: the panes of one key show one text. */
  document: string
  read: () => Promise<FileRead>
  readRange?: ReadRange
  /** Writes the file; none for a file that the tab only reads. */
  write?: (text: string, expected: string) => Promise<WriteAnswer>
  /**
   * Watches the changes of the file before each read; none for a file that
   * no watch reaches, which reads again when its tab shows.
   */
  watch?: () => Promise<void>
  /** Reads the text in `HEAD`, for the diff, as {@link FileSource.head}. */
  head?: () => Promise<FileText | null>
  /** Makes the URL of an image, a video, or a sound, for its state now. */
  mediaUrl?: () => Promise<string>
}

/**
 * The text of the disk of the file of a tab. Each read watches its worktree
 * first, so that no change is lost. The text goes from the cache when the
 * last view of the file closes, so that a closed tab, such as a preview tab
 * that the next one replaced, keeps no text (`docs/architecture/limits.md`).
 */
export function fileQuery(
  engine: string,
  file: Pick<TabFile, 'key' | 'read' | 'readRange' | 'watch'>,
) {
  return queryOptions({
    queryKey: engineKeys.file(engine, file.key),
    queryFn: async ({ client, queryKey }): Promise<FileRead> => {
      await file.watch?.()
      const previous = client.getQueryData<FileRead>(queryKey)
      // Do not re-read the first 4 MiB on every append to a large log.
      if (previous && 'tooLarge' in previous && file.readRange) {
        const { size, revision } = await file.readRange({
          offset: 0,
          length: 0,
        })
        if (size > editLimit) return { tooLarge: previous.tooLarge, revision }
      }
      const result = await file.read()
      if ('tooLarge' in result) {
        if (!file.readRange) throw new Error(result.tooLarge)
        // A failed refresh must keep the editor and its changes.
        if (previous && 'text' in previous)
          throw new Error(
            `${result.tooLarge} The editor still shows the previous version.`,
          )
      }
      return result
    },
    gcTime: 0,
  })
}

/**
 * The text in `HEAD` of the file of a tab, for its diff, after the watch of
 * its worktree. It goes from the cache with the last view of the file, as
 * {@link fileQuery}.
 */
export function headQuery(
  engine: string,
  file: Pick<TabFile, 'key' | 'head' | 'watch'>,
) {
  return queryOptions({
    queryKey: engineKeys.head(engine, file.key),
    queryFn: async () => {
      await file.watch?.()
      return file.head!()
    },
    gcTime: 0,
  })
}

/** The URL of an image, a video, or a sound of a tab, for its state now. */
export function mediaQuery(
  engine: string,
  file: Pick<TabFile, 'key' | 'mediaUrl'>,
) {
  return queryOptions({
    queryKey: engineKeys.media(engine, file.key),
    queryFn: () => file.mediaUrl!(),
    enabled: file.mediaUrl !== undefined,
  })
}

/**
 * The bytes of a document of a worktree for its preview, such as a PDF,
 * after the watch of the worktree.
 */
export function documentQuery(
  engine: string,
  source: Pick<FileSource, 'id' | 'document'>,
  changes: ChangeSource | undefined,
  worktree: string,
  path: string,
) {
  return queryOptions({
    queryKey: engineKeys.document(engine, source.id, worktree, path),
    queryFn: async () => {
      if (!source.document)
        throw new Error('Document previews are unavailable.')
      await changes?.watch(worktree)
      return source.document(worktree, path)
    },
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  })
}

/**
 * A file of an open worktree. Its query keys are those that a change of the
 * worktree reads again (`query-keys.ts`).
 */
export function worktreeFile(
  source: FileSource,
  worktree: string,
  path: string,
  changes?: ChangeSource,
): TabFile {
  const { head, mediaUrl, readRange } = source
  return {
    key: fileIds.worktree(source.id, worktree, path),
    document: documentKey(worktree, path),
    read: () => source.read(worktree, path),
    readRange: readRange && ((range) => readRange(worktree, path, range)),
    write: (text, expected) => source.write(worktree, path, text, expected),
    watch: changes && (() => changes.watch(worktree)),
    head: head && (() => head(worktree, path)),
    mediaUrl: mediaUrl && (() => mediaUrl(worktree, path)),
  }
}

/**
 * A file outside the open worktrees by the token that its tab keeps: no
 * watch reaches it, and it has no text in `HEAD`.
 */
export function looseFile(
  source: LooseFileSource,
  token: string,
  name: string,
): TabFile {
  const { local, readRange } = source
  return {
    key: fileIds.loose(token),
    document: `loose\0${token}`,
    read: () => source.read(token),
    readRange: readRange && ((range) => readRange(token, range)),
    write: local && ((text, expected) => local.write(token, text, expected)),
    mediaUrl: () => source.mediaUrl(token, name),
  }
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
  file: TabFile,
  /** Whether the file shows as a diff with its text in `HEAD`. */
  diff = false,
) {
  const queryClient = useQueryClient()
  const engine = useActiveEngine()
  const opened = fileQuery(engine, file)
  const query = useQuery(opened)
  const committed = useQuery({
    ...headQuery(engine, file),
    enabled: diff && file.head !== undefined,
  })
  /** The text of a save that found another version on the disk. */
  const [conflict, setConflict] = useState<string>()
  /** The error of the last save. */
  const [problem, setProblem] = useState<string>()
  const last = useRef<Promise<Saved> | undefined>(undefined)

  async function write(text: string, expected: string): Promise<Saved> {
    if (!file.write) return { ok: false }
    setProblem(undefined)
    try {
      const answer = await file.write(text, expected)
      if ('conflict' in answer) {
        setConflict(text)
        return { ok: false }
      }
      const saved: FileText = { text, version: answer.version }
      queryClient.setQueryData(opened.queryKey, saved)
      return { ok: true, version: answer.version }
    } catch (thrown) {
      setProblem(errorText(thrown))
      return { ok: false }
    }
  }

  const disk = query.data && 'text' in query.data ? query.data : undefined
  const large = query.data && 'tooLarge' in query.data ? query.data : undefined
  return {
    disk,
    large: large ? file.readRange : undefined,
    refreshError: large ? query.error?.message : undefined,
    revision: large?.revision,
    /** The text in `HEAD` for a diff: empty for a file that is not in it. */
    original: diff
      ? committed.data === null
        ? ''
        : committed.data?.text
      : undefined,
    /** Why the file did not open; for a diff, also why `HEAD` did not read. */
    failure:
      (disk ? undefined : (large?.tooLarge ?? query.error?.message)) ??
      (diff && committed.data === undefined
        ? committed.error?.message
        : undefined),
    /** The error of the last save, or of a later read, while the text stays. */
    problem: problem ?? (disk ? query.error?.message : undefined),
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
      if (!read.isSuccess || !('text' in read.data)) return false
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
      return read.isSuccess && 'text' in read.data ? read.data : undefined
    },
    cancelConflict() {
      setConflict(undefined)
    },
  }
}
