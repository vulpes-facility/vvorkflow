import type { Location } from '@/shared/api'
import { absoluteName, displayPath, relativeParent } from '@/shared/lib'
import type {
  FileSource,
  FileText,
  LocalLooseFiles,
  LooseFileSource,
  WriteAnswer,
} from './files'
import { placeOf } from './terminal-files'

/**
 * The name of an untitled tab (`docs/architecture/workbench.md`, "Untitled
 * files"): `Untitled-` and a number from 1.
 */
export const UNTITLED_NAME = /^Untitled-[1-9][0-9]*$/

/**
 * The version of the empty text that an untitled tab starts from: each other
 * text is an unsaved edit, which the workspace keeps as a draft, and the
 * empty text closes with no question.
 */
export const UNTITLED_VERSION = 'untitled'

/**
 * @returns The lowest name `Untitled-N` that no name of `taken` has, as the
 *   untitled tabs of the window name them.
 */
export function untitledName(taken: Iterable<string>): string {
  const used = new Set(taken)
  let number = 1
  while (used.has(`Untitled-${number}`)) number++
  return `Untitled-${number}`
}

/** The file name that a save of an untitled tab suggests. */
export const suggestedName = (name: string) => `${name}.txt`

/**
 * A folder of a worktree, with its path relative to the worktree and `''`
 * for the worktree itself: the folder that a save of an untitled tab
 * suggests.
 */
export interface SaveFolder {
  worktree: string
  path: string
}

/**
 * The folder of the Explorer row that the user selected: the folder itself,
 * or the folder of a file. A worktree or a repository row is the root of its
 * worktree.
 */
export function folderOfRow(
  worktree: string,
  path: string | undefined,
  kind: 'repository' | 'worktree' | 'folder' | 'file',
): SaveFolder {
  if (path === undefined || kind === 'repository' || kind === 'worktree')
    return { worktree, path: '' }
  if (kind === 'folder') return { worktree, path }
  return { worktree, path: relativeParent(path) }
}

/**
 * Where the save of an untitled tab goes:
 *
 * - `chosen`: an absolute path on the engine computer that the user chose
 *   in the save dialog of the system, which asked before it replaced a file
 *   that is there. Only a window of the local engine has that dialog.
 * - A path relative to a worktree, which the user typed in the name dialog
 *   of the app: always a new file, never one that is there.
 */
export type SaveTarget = { chosen: string } | { worktree: string; path: string }

/** The file of a saved untitled tab, which a file tab then shows. */
export type SavedFile =
  | { worktree: string; path: string }
  /** A file outside the worktrees, by the token of its tab, and its full path. */
  | { loose: string; path: string }

/** What a save of an untitled tab writes with. */
export interface UntitledWrites {
  /** The worktrees of the window, as the engine opened them. */
  worktrees: readonly string[]
  files: Pick<FileSource, 'read' | 'write'> &
    Required<Pick<FileSource, 'create'>>
  /** The files outside the worktrees; only a window of the local engine. */
  loose?: Pick<LooseFileSource, 'open' | 'close' | 'read'> & {
    local?: Pick<LocalLooseFiles, 'write' | 'create'>
  }
  /** Finds where an absolute path is, as for a terminal link. */
  locate?: (path: string, worktrees: readonly string[]) => Promise<Location>
  /** The token of the tab of a file outside the worktrees that is open. */
  keptToken?: (path: string) => string | undefined
}

/** Writes over the file that is there, at the version of a new read. */
async function writeOver(
  read: () => Promise<FileText>,
  write: (text: string, expected: string) => Promise<WriteAnswer>,
  text: string,
  shown: string,
) {
  const { version } = await read()
  const answer = await write(text, version)
  if ('conflict' in answer)
    throw new Error(`${shown} changed during the save. Save it again.`)
}

/**
 * Saves the text of an untitled tab at `target`
 * (`docs/architecture/workbench.md`, "Untitled files").
 *
 * - A path of the name dialog makes a new file of its worktree, and fails
 *   when a file is there.
 * - A path of the save dialog of the system writes over a file that is
 *   there, at the version of a new read, because the dialog asked: a file of
 *   an open worktree with a normal write, and a file outside them through a
 *   token, as a terminal link opens it. A new file of a worktree is a normal
 *   new file, and a new file outside them takes the one request that makes
 *   it (`file.createLoose`).
 *
 * @returns The saved file, for its file tab. Rejects with the reason when
 *   the save did not go through.
 */
export async function saveUntitled(
  text: string,
  target: SaveTarget,
  writes: UntitledWrites,
): Promise<SavedFile> {
  const { files, loose, worktrees } = writes
  if (!('chosen' in target)) {
    await files.create(target.worktree, target.path, text)
    return target
  }
  const shown = displayPath(target.chosen)
  const name = absoluteName(shown)
  const local = loose?.local
  const kept = local && writes.keptToken?.(shown)
  if (local && kept) {
    const write = (next: string, expected: string) =>
      local.write(kept, next, expected)
    await writeOver(() => loose.read(kept), write, text, name)
    return { loose: kept, path: shown }
  }
  const located = await writes.locate?.(target.chosen, worktrees)
  if (located?.kind === 'worktree') {
    if (located.entry !== 'file') throw new Error(`${shown} is a folder.`)
    const { worktree, path } = located
    const write = (next: string, expected: string) =>
      files.write(worktree, path, next, expected)
    await writeOver(() => files.read(worktree, path), write, text, name)
    return { worktree, path }
  }
  if (located?.kind === 'loose' && local) {
    const { token } = located
    await loose.open(token)
    try {
      const write = (next: string, expected: string) =>
        local.write(token, next, expected)
      await writeOver(() => loose.read(token), write, text, name)
    } catch (error) {
      void loose.close(token).catch(() => {})
      throw error
    }
    return { loose: token, path: shown }
  }
  const place = placeOf(target.chosen, '', worktrees)
  if (!place) throw new Error(`${shown} is not a full path.`)
  if ('worktree' in place) {
    await files.create(place.worktree, place.path, text)
    return place
  }
  if (!local?.create)
    throw new Error(`Save ${name} in an open folder of the workspace.`)
  const made = await local.create(place.outside, text, worktrees)
  return { loose: made.token, path: shown }
}
