import type { SessionShell } from '@/shared/api'
import { isWindowsPath, type Platform, relativeName } from '@/shared/lib'
import { pastePaths } from './paste-paths'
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
  | { type: 'transfer'; token: string; x: number; y: number }
  | { type: 'leave' }

/** What the app core does with a drop of the system. */
export interface FileDropSource {
  /**
   * Calls `listener` with each drag of files over the window.
   *
   * @returns The end of the calls.
   */
  watch(listener: (drag: FileDrag) => void, remote?: boolean): () => void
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
  /** A terminal, and the shell that the engine tells for its session. */
  | { kind: 'terminal'; shell?: SessionShell }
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
  /** A remote window with a writable engine can receive a native drop. */
  upload?: boolean
  /** The real paths of the open worktrees. */
  worktrees: readonly string[]
  /** Whether the window shows a workspace. */
  workspace: boolean
  /** The system of the app, whose standard terminal sets a paste for an agent. */
  platform: Platform
}

/**
 * The event that gives a terminal the text of a drop, a `CustomEvent` with
 * the text as its detail, on the element of its drop zone.
 */
export const pastePathsEvent = 'vvorkflow:paste-paths'

export const remoteDropMessage =
  'To upload, drop files on a worktree, folder or file row in the Explorer.'

/**
 * The event of each drag of the system over the window, on `window`. A drag
 * of entries of the Explorer ends at once with no change, so that only one
 * drag shows and drops.
 */
export const systemDragEvent = 'vvorkflow:system-drag'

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
  return relativeName(folder.path) || worktreeName(folder.worktree)
}

/** The highlight knows only the zone. The system can omit paths until the drop. */
export function dropHint(zone: DropZone, context: DropContext) {
  if (!context.local) {
    if (context.upload && zone.kind === 'explorer' && zone.folder)
      return `Upload into ${folderName(zone.folder)}`
    return
  }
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
      return pastePaths(
        zone.shell,
        context.platform,
        items.map((item) => item.path),
      )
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
