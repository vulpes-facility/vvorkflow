import { displayPath, isWindowsPath } from '@/shared/lib'
import { worktreeName } from './display-path'

/**
 * Files and folders that the user drops from the system into a window
 * (`docs/architecture/workbench.md`, "Drops from the system"): the rules,
 * with no access to the system.
 */

/** A dropped path as the system gave it, its real path, and its kind. */
export interface DroppedItem {
  path: string
  /** The real path, in the form of the paths of the worktrees. */
  real: string
  kind: 'file' | 'folder'
}

/** A drag of files from the system, in CSS pixels of the page. */
export type FileDrag =
  | { type: 'enter'; paths: string[]; x: number; y: number }
  | { type: 'over'; x: number; y: number }
  | { type: 'drop'; paths: string[]; x: number; y: number }
  | { type: 'leave' }

/** What the app core does with a drop of the system. */
export interface FileDropSource {
  /**
   * Calls `listener` with each drag of files over the window.
   *
   * @returns The end of the calls.
   */
  watch(listener: (drag: FileDrag) => void): () => void
  /** The real path and the kind of each path, only after a drop. */
  inspect(paths: string[], forCopy: boolean): Promise<DroppedItem[]>
  /** Copies the paths into an open worktree, or releases them on Cancel. */
  finishCopy(
    sources: string[],
    destination: { worktree: string; path: string } | null,
  ): Promise<void>
}

/** The part of the window under the pointer. */
export type DropZone =
  | { kind: 'terminal' }
  /** The Explorer, and the folder of the row under the pointer, if any. */
  | { kind: 'explorer'; folder?: { worktree: string; path: string } }
  | { kind: 'editor' }

/** What a drop does in a zone after the app core reads its paths. */
export type DropPlan =
  | { kind: 'paste'; text: string }
  | {
      kind: 'copy'
      sources: string[]
      worktree: string
      folder: string
      /** The name of the folder, for the question before the copy. */
      name: string
    }
  | { kind: 'add-folders'; folders: string[] }
  | { kind: 'open-folder'; folder: string }
  | {
      kind: 'open-files'
      files: { worktree: string; path: string }[]
      /** The files that are in no open worktree. */
      outside: string[]
    }
  | { kind: 'refuse'; message: string }

/** What the plan of a drop knows of the window. */
export interface DropContext {
  /** Whether the engine of the window runs on this computer. */
  local: boolean
  /** The real paths of the open worktrees. */
  worktrees: readonly string[]
  /** Whether the window shows a workspace. */
  workspace: boolean
  /** Whether the shells of the terminals are shells of Windows. */
  windows: boolean
}

/**
 * The event that gives a terminal the text of a drop, a `CustomEvent` with
 * the text as its detail, on the element of its drop zone.
 */
export const pastePathsEvent = 'vvorkflow:paste-paths'

export const remoteDropMessage =
  'Local files cannot be dropped into a remote engine.'

/**
 * The paths for a shell, each one quoted as the terminals of the system
 * quote a dropped file: in double quotes on Windows, in single quotes
 * elsewhere, only when the path has a character that the shell reads. The
 * text ends with a space, so that the next word stays apart.
 */
export function formatDroppedPaths(paths: string[], windows: boolean): string {
  const quoted = paths.map((dropped) => {
    const path = displayPath(dropped)
    if (/^[\w@%+=:,./\\-]+$/.test(path)) return path
    return windows ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`
  })
  return `${quoted.join(' ')} `
}

/**
 * The folder of a path of this computer: `/` and `C:\` for an entry at the
 * root of a drive.
 */
export function parentFolder(path: string): string {
  const trimmed = path.replace(/(?<=.)[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0) return trimmed
  const folder = trimmed.slice(0, cut)
  if (/^[a-z]:$/i.test(folder)) return `${folder}\\`
  return folder || trimmed.slice(0, 1)
}

/**
 * The worktree of a real path and the path in it, with `/`: the deepest
 * open worktree that holds it.
 */
export function inWorktree(
  real: string,
  worktrees: readonly string[],
): { worktree: string; path: string } | undefined {
  const worktree = worktrees
    .filter((tree) => {
      const separator = isWindowsPath(tree) ? '\\' : '/'
      return real.startsWith(tree.endsWith(separator) ? tree : tree + separator)
    })
    .sort((a, b) => b.length - a.length)[0]
  if (worktree === undefined) return
  const path = real.slice(worktree.length).replace(/^[/\\]/, '')
  return { worktree, path: path.replaceAll('\\', '/') }
}

function folderName(folder: { path: string; worktree: string }): string {
  return folder.path.split('/').at(-1) || worktreeName(folder.worktree)
}

/** The highlight knows only the zone. The system can omit paths until the drop. */
export function dropHint(zone: DropZone, context: DropContext) {
  if (!context.local) return
  switch (zone.kind) {
    case 'terminal':
      return 'Paste paths'
    case 'editor':
      return 'Open files or a folder'
    case 'explorer':
      if (zone.folder) return `Copy into ${folderName(zone.folder)}`
      return context.workspace ? 'Add folders to workspace' : 'Open folder'
  }
}

/** The plan of a drop of `items` in `zone`, or none when it does nothing there. */
export function planDrop(
  zone: DropZone,
  items: readonly DroppedItem[],
  context: DropContext,
): DropPlan | undefined {
  if (!items.length) return
  if (!context.local) return { kind: 'refuse', message: remoteDropMessage }
  const folders = items.filter((item) => item.kind === 'folder')
  switch (zone.kind) {
    case 'terminal':
      return {
        kind: 'paste',
        text: formatDroppedPaths(
          items.map((item) => item.path),
          context.windows,
        ),
      }
    case 'explorer': {
      const { folder } = zone
      if (folder) {
        return {
          kind: 'copy',
          sources: items.map((item) => item.path),
          worktree: folder.worktree,
          folder: folder.path,
          name: folderName(folder),
        }
      }
      if (!folders.length) return
      return {
        kind: 'add-folders',
        // A window with no workspace opens one folder.
        folders: (context.workspace ? folders : folders.slice(0, 1)).map(
          (item) => item.path,
        ),
      }
    }
    case 'editor': {
      if (folders[0])
        return {
          kind: 'open-folder',
          folder: folders[0].path,
        }
      const files = items.map((item) => ({
        item,
        place: inWorktree(item.real, context.worktrees),
      }))
      return {
        kind: 'open-files',
        files: files.flatMap(({ place }) => (place ? [place] : [])),
        outside: files.flatMap(({ item, place }) => (place ? [] : [item.path])),
      }
    }
  }
}
