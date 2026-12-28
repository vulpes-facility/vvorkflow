import { useQueryClient } from '@tanstack/react-query'
import type { DockviewApi, IDockviewPanel } from 'dockview-react'
import { useState, type RefObject } from 'react'
import type { Location } from '@/shared/api'
import {
  absoluteName,
  childPath,
  displayPath,
  useActiveEngine,
} from '@/shared/lib'
import type { CloseGuard } from '../../model/close-guard'
import type { FileSource, LooseFileSource } from '../../model/files'
import { engineKeys, fileIds } from '../../model/query-keys'
import {
  saveUntitled,
  suggestedName,
  type SaveFolder,
  type SavedFile,
  type SaveTarget,
} from '../../model/untitled'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import { looseTabOf } from '../../model/workspace-tabs'
import { NameDialog } from '../name-dialog/name-dialog'
import type { EditorTabParams } from './editor-tab'
import { replaceUntitled } from './tabs'

/** What the saves of the untitled tabs of a window use. */
export interface UntitledSaveHost {
  editor: RefObject<DockviewApi | undefined>
  guard: CloseGuard
  journal?: WorkspaceJournal
  files?: FileSource
  /** The files outside the worktrees; only a window of the local engine. */
  loose?: LooseFileSource
  locate?: (path: string, worktrees: readonly string[]) => Promise<Location>
  worktrees: readonly string[]
  /**
   * The save dialog of the system, which asks before it replaces a file;
   * only a window of the local engine has it.
   *
   * @returns The full path, or none when the user cancels.
   */
  chooseSavePath?: (defaultPath: string) => Promise<string | undefined>
  /** The folder that a save suggests, or none with no open folder. */
  folder?: SaveFolder
  /** Shows the error of a save that did not go through. */
  failed: (error: unknown) => void
}

/** A save that waits for the name dialog. */
interface Asked {
  panel: IDockviewPanel
  name: string
  folder: SaveFolder
  text: string
  closing: boolean
  resolve: (saved: boolean) => void
}

const nameOfFolder = (path: string) => absoluteName(displayPath(path))

/**
 * The saves of the untitled tabs (`docs/architecture/workbench.md`,
 * "Untitled files"): the save dialog of the system in a window of the local
 * engine, and else the name dialog of the app, with a path in a worktree.
 * The saved file then shows in a file tab in the place of the untitled tab,
 * or the tab closes after the answer Save of a question before a close.
 *
 * @returns The save of a tab, and the name dialog to render.
 */
export function useUntitledSaves(host: UntitledSaveHost) {
  const queryClient = useQueryClient()
  const engine = useActiveEngine()
  const [asked, setAsked] = useState<Asked>()
  const { files, loose, guard } = host

  const keptToken = (path: string) =>
    host.editor.current?.panels
      .map((panel) => looseTabOf(panel.params))
      .find((tab) => tab?.path === path)?.loose

  function write(text: string, target: SaveTarget) {
    if (!files?.create) throw new Error('This window cannot save files.')
    return saveUntitled(text, target, {
      worktrees: host.worktrees,
      files: { read: files.read, write: files.write, create: files.create },
      loose,
      locate: host.locate,
      keptToken,
    })
  }

  function finish(panel: IDockviewPanel, saved: SavedFile, closing: boolean) {
    const key =
      'loose' in saved
        ? fileIds.loose(saved.loose)
        : fileIds.worktree(files?.id ?? '', saved.worktree, saved.path)
    void queryClient.invalidateQueries({
      queryKey: engineKeys.file(engine, key),
    })
    const api = host.editor.current
    if (closing || !api) {
      // The guard closes the tab: no tab keeps a new token.
      const tabs = api?.panels.map((other) => looseTabOf(other.params)) ?? []
      if ('loose' in saved && !tabs.some((tab) => tab?.loose === saved.loose))
        void loose?.close(saved.loose).catch(() => {})
      return
    }
    replaceUntitled(api, panel, saved, guard, host.journal?.editor(panel.id))
  }

  async function save(
    id: string,
    text: string,
    closing: boolean,
  ): Promise<boolean> {
    const panel = host.editor.current?.getPanel(id)
    const name = (panel?.params as EditorTabParams | undefined)?.name
    if (!panel || !name) return false
    const { folder, chooseSavePath } = host
    const fileName = suggestedName(name)
    if (chooseSavePath) {
      const chosen = await chooseSavePath(
        folder
          ? displayPath(
              childPath(
                folder.worktree,
                folder.path ? `${folder.path}/${fileName}` : fileName,
              ),
            )
          : fileName,
      )
      if (!chosen) return false
      try {
        finish(panel, await write(text, { chosen }), closing)
        return true
      } catch (error) {
        host.failed(error)
        return false
      }
    }
    if (!folder) {
      host.failed(new Error(`Open a folder to save ${name} in it.`))
      return false
    }
    return new Promise((resolve) =>
      setAsked({ panel, name, folder, text, closing, resolve }),
    )
  }

  const dialog = (
    <NameDialog
      open={asked !== undefined}
      onOpenChange={(open) => {
        if (open) return
        asked?.resolve(false)
        setAsked(undefined)
      }}
      title={
        asked
          ? `Save ${asked.name} in ${nameOfFolder(asked.folder.worktree)}`
          : 'Save'
      }
      action="Save"
      initialName={
        asked &&
        (asked.folder.path
          ? `${asked.folder.path}/${suggestedName(asked.name)}`
          : suggestedName(asked.name))
      }
      onSubmit={async (path, signal) => {
        const current = asked
        if (!current) return
        const target = { worktree: current.folder.worktree, path }
        const saved = await write(current.text, target)
        if (signal.aborted) return
        current.resolve(true)
        finish(current.panel, saved, current.closing)
      }}
    />
  )

  return { save, dialog }
}
