import type { DockviewPanelApi } from 'dockview-react'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import type { Platform } from '@/shared/lib'
import type { CloseGuard, UnsavedPanel } from '../../model/close-guard'
import { UNTITLED_VERSION } from '../../model/untitled'
import { JournalContext } from '../../model/workspace-journal'
import type { EditorSnapshot } from '../../model/workspace-tabs'
import { CodeEditor, type EditorHandle } from '../editor/code-editor'

interface UntitledViewProps {
  /** The name of the tab, as `Untitled-1`. */
  name: string
  /** The state of the editor that the workspace kept, with the draft. */
  initial?: EditorSnapshot
  platform: Platform
  /** The panel of the tab in the editor area. */
  panel: DockviewPanelApi
  guard: CloseGuard
  /**
   * Saves the text in a file that the user chooses. `closing` is true for
   * the answer Save of the question before a close.
   *
   * @returns Whether the file has the text.
   */
  onSave?: (text: string, closing: boolean) => Promise<boolean>
}

/**
 * An untitled tab (`docs/architecture/workbench.md`, "Untitled files"): the
 * code editor on an empty plain text with no file. Each text but the empty
 * one is an unsaved edit, which the workspace keeps as a draft; mod+S and
 * Save ask where to save it.
 */
export function UntitledView({
  name,
  initial,
  platform,
  panel,
  guard,
  onSave,
}: UntitledViewProps) {
  const journal = useContext(JournalContext)
  const editor = useRef<EditorHandle>(null)
  const latestSave = useRef(onSave)
  useLayoutEffect(() => {
    latestSave.current = onSave
  })
  const [unsaved] = useState<UnsavedPanel>(() => ({
    title: name,
    documentKey: panel.id,
    save: (closing = false) => {
      // The text of the editor, or the draft before the editor shows it.
      const handle = editor.current
      const text = handle ? handle.take()?.text : initial?.draft?.text
      const save = latestSave.current
      return text !== undefined && save
        ? save(text, closing)
        : Promise.resolve(false)
    },
  }))
  // A tab with a draft can close before its editor tells the edits.
  useLayoutEffect(() => {
    if (initial?.draft?.text) guard.mark(panel.id, unsaved)
    return () => guard.mark(panel.id, undefined)
  }, [guard, panel, unsaved, initial?.draft])

  return (
    <div className="h-full min-h-0 bg-editor">
      <CodeEditor
        ref={editor}
        path={name}
        documentKey={panel.id}
        memory={journal && { id: panel.id, journal, initial }}
        text=""
        version={UNTITLED_VERSION}
        platform={platform}
        onDirtyChange={(dirty) => {
          journal?.changed()
          guard.mark(panel.id, dirty ? unsaved : undefined)
        }}
        onSave={(text) => void latestSave.current?.(text, false)}
      />
    </div>
  )
}
