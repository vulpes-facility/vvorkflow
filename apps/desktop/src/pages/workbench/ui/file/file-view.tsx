import type { DockviewPanelApi } from 'dockview-react'
import { FileX } from 'lucide-react'
import type { EditorSnapshot } from '../../model/workspace-tabs'
import { JournalContext } from '../../model/workspace-journal'
import { PanelNoticesContext, type Notice } from '../../model/notices'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Platform } from '@/shared/lib'
import { Button, EmptyState } from '@/shared/ui'
import type { CloseGuard } from '../../model/close-guard'
import { useOpenFile, type TabFile } from '../../model/files'
import {
  CodeEditor,
  type CodeEditorProps,
  type EditorHandle,
} from '../editor/code-editor'
import { UNAVAILABLE_VERSION } from '../editor/text-session'
import { DiffEditor } from '../editor/diff-editor'
import { ConflictDialog } from './conflict-dialog'
import { LargeTextReader } from './large-text-reader'
import type { Reveal } from '../editor/reveal'
import { absoluteName } from '@/shared/lib'

interface FileViewProps {
  git?: import('../../model/source-control').GitSource
  language?: string
  initial?: EditorSnapshot
  /** The reads and the saves of the file. */
  file: TabFile
  /**
   * The path of the worktree, as the engine opened it; none for a file
   * outside the worktrees, which has no blame, no place in the navigation
   * and no settings of a worktree.
   */
  worktree?: string
  /** The path of the file, relative to the worktree, or the full path. */
  path: string
  /**
   * Edits that no workspace backup keeps, as of a file outside the
   * worktrees: a switch of the workspace asks about them.
   */
  unkept?: boolean
  platform: Platform
  /** The panel of the file in the editor area. */
  panel: DockviewPanelApi
  guard: CloseGuard
  /** Shows the file as a diff with its text in the commit `HEAD`. */
  diff?: boolean
  /** A match to select when the text shows, such as a match of the search. */
  reveal?: Reveal
}

/**
 * An open text file in a panel of the editor area: the code editor on the
 * text of the disk, or the diff with its text in `HEAD`, the saves with
 * mod+S, and the question after a save that found another version. The file reads again when the window gets the focus
 * and when its tab shows (`docs/architecture.md`, "Files", "Changes",
 * rule 8).
 */
export function FileView({
  git,
  language,
  file: tabFile,
  worktree,
  path,
  unkept,
  platform,
  panel,
  guard,
  initial,
  diff = false,
  reveal,
}: FileViewProps) {
  const journal = useContext(JournalContext)
  const file = useOpenFile(tabFile, diff)
  const { reread, save } = file
  const editor = useRef<EditorHandle>(null)
  const name = absoluteName(path)
  // The panes of the file, and its diff, show one text.
  const key = tabFile.document
  const [changed, setChanged] = useState(false)

  const [visible, setVisible] = useState(() => panel.isVisible)
  useEffect(() => {
    const visibility = panel.onDidVisibilityChange(({ isVisible }) => {
      setVisible(isVisible)
      if (isVisible) void reread()
    })
    return () => visibility.dispose()
  }, [panel, reread])

  // A restored tab can close before the first file read completes.
  useLayoutEffect(() => {
    if (initial?.draft)
      guard.mark(panel.id, {
        title: name,
        documentKey: key,
        unkept,
        save: async () => {
          panel.setActive()
          return false
        },
      })
    return () => guard.mark(panel.id, undefined)
  }, [guard, panel, name, key, unkept, initial?.draft])

  // A match shows once the editor has the text and its tab shows, so that a
  // line that an agent opens in a background tab shows when the user opens
  // it; the same match again shows again, with a new `at`.
  const shown = useRef<number | undefined>(undefined)
  const ready = file.disk !== undefined
  useEffect(() => {
    if (!reveal || !ready || !visible || shown.current === reveal.at) return
    shown.current = reveal.at
    editor.current?.reveal(reveal)
  }, [reveal, ready, visible])

  // The user drops the edits: the editor takes the text of a new read.
  const takeDisk = () => {
    void file.takeDisk().then((disk) => {
      if (disk) editor.current?.revert(disk)
    })
  }

  const recovering = initial?.draft !== undefined && file.failure !== undefined
  // The notices of the file go to the status bar while its tab is the active
  // one, so they never move the editor (`docs/conventions/design.md`,
  // "Shell", item 8).
  const notices = useContext(PanelNoticesContext)
  const latestTakeDisk = useRef(takeDisk)
  useLayoutEffect(() => {
    latestTakeDisk.current = takeDisk
  })
  const problem = file.problem ?? (recovering ? file.failure : undefined)
  useEffect(() => {
    const list: Notice[] = []
    // A failed save or read keeps the edits only in the editor.
    if (problem)
      list.push({ source: 'Files', message: problem, level: 'edits' })
    if (changed)
      list.push({
        source: 'Files',
        message: `${name} changed on the disk. A save asks before it overwrites it.`,
        tone: 'info',
        level: 'state',
        // The editor takes the disk text as one step of its undo history.
        action: {
          label: 'Use disk version',
          run: () => latestTakeDisk.current(),
        },
      })
    notices.set(panel.id, list)
  }, [notices, panel.id, problem, changed, name])
  useEffect(() => () => notices.set(panel.id, []), [notices, panel.id])

  if (file.failure !== undefined && !recovering && file.large)
    return (
      <LargeTextReader
        key={key}
        message={file.failure}
        read={file.large}
        revision={file.revision}
        refreshError={file.refreshError}
        diff={diff}
        line={reveal?.line}
      />
    )
  if (file.failure !== undefined && !recovering)
    return (
      <div className="flex h-full items-center justify-center bg-editor">
        <EmptyState icon={FileX} title={file.failure}>
          <Button variant="outline" onClick={() => void reread()}>
            Try again
          </Button>
        </EmptyState>
      </div>
    )
  if (!recovering && (!file.disk || (diff && file.original === undefined)))
    return <div className="h-full bg-editor" />
  const editorProps: CodeEditorProps = {
    ref: editor,
    blame: git && worktree !== undefined ? { git, worktree, panel } : undefined,
    path,
    documentKey: key,
    location: worktree === undefined ? undefined : { worktree, panel },
    language,
    memory: journal && {
      id: panel.id,
      journal,
      initial,
      keepDraft:
        worktree !== undefined && initial?.draft
          ? () => journal.keepDraft(worktree, path, initial)
          : undefined,
    },
    text: file.disk?.text ?? '',
    version: file.disk?.version ?? UNAVAILABLE_VERSION,
    platform,
    readOnly: !tabFile.write,
    onDirtyChange: (dirty) => {
      journal?.changed()
      guard.mark(
        panel.id,
        dirty
          ? {
              title: name,
              documentKey: key,
              unkept,
              save: () => {
                const content = editor.current?.take()
                return content
                  ? save(content.text, content.expected)
                  : Promise.resolve(false)
              },
            }
          : undefined,
      )
    },
    onConflictChange: setChanged,
    onSave: (text, expected) => void save(text, expected),
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="min-h-0 flex-1">
        {diff ? (
          <DiffEditor {...editorProps} original={file.original ?? ''} />
        ) : (
          <CodeEditor {...editorProps} />
        )}
      </div>
      <ConflictDialog
        open={file.conflict !== undefined}
        name={name}
        onOverwrite={file.overwrite}
        onUseDisk={takeDisk}
        onCancel={file.cancelConflict}
      />
    </div>
  )
}
