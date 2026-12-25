import type {
  DroppedItem,
  FileDrag,
  FileDropSource,
} from '../src/pages/workbench/model/os-drop'

declare global {
  interface Window {
    /** Gives the stories a drag of files from the system, as the app core does. */
    dragFiles?: (drag: FileDrag) => void
    /** Each list of paths that the page asked the app core to read. */
    inspectedDrops?: { paths: string[]; forCopy: boolean }[]
    cancelledDrops?: string[][]
    /** The copies of dropped paths into the worktrees. */
    droppedCopies?: { sources: string[]; worktree: string; folder: string }[]
    /** The folders that the stories added to the workspace. */
    addedFolders?: string[]
    /** The folders and workspace files that the stories opened. */
    openedPaths?: string[]
  }
}

const listeners = new Set<(drag: FileDrag) => void>()

/**
 * The drops of the system in the stories: `window.dragFiles` sends a drag,
 * a path with a dot in its last part is a file, and a copy only records its
 * paths.
 */
export const sampleFileDrops: FileDropSource = {
  watch(listener) {
    window.dragFiles = (drag) => {
      for (const each of listeners) each(drag)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  inspect: async (paths, forCopy) => {
    ;(window.inspectedDrops ??= []).push({ paths, forCopy })
    return paths.map((path): DroppedItem => ({
      path,
      real: path,
      kind: /\.[^/\\]+$/.test(path) ? 'file' : 'folder',
    }))
  },
  finishCopy: async (sources, destination) => {
    if (!destination) {
      ;(window.cancelledDrops ??= []).push(sources)
      return
    }
    const { worktree, path: folder } = destination
    ;(window.droppedCopies ??= []).push({ sources, worktree, folder })
  },
}

/** Adds a folder to the workspace: the stories only record it. */
export async function addFolder(folder: string) {
  ;(window.addedFolders ??= []).push(folder)
}

/** Opens a path in the window: the stories only record it. */
export function openPath(path: string) {
  ;(window.openedPaths ??= []).push(path)
}
