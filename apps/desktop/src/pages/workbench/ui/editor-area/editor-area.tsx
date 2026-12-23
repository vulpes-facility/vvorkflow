import {
  DockviewReact,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
} from 'dockview-react'
import { EditorTab } from './editor-tab'

const theme: DockviewTheme = {
  name: 'vvorkflow',
  className: 'dockview-theme-vv',
}

interface EditorAreaProps {
  /** The content of each panel kind, by name. */
  components: Record<string, React.FunctionComponent<IDockviewPanelProps>>
  /** Opens the first panels, after the editor area is ready. */
  onReady: (event: DockviewReadyEvent) => void
}

/**
 * The editor area: groups of tabs that the user can split and dock. Code,
 * terminals, and the Welcome page are all tabs here.
 */
export function EditorArea({ components, onReady }: EditorAreaProps) {
  return (
    <main
      aria-label="Editor"
      data-drop-zone="editor"
      className="h-full min-h-0 min-w-0"
      onKeyDownCapture={(event) => {
        // Dockview closes a focused tab directly on these keys, bypassing
        // the unsaved-edit and terminal guards. Leave content keys alone.
        if (
          (event.key === 'Backspace' || event.key === 'Delete') &&
          event.target instanceof Element &&
          event.target.matches('.dv-tab[role="tab"]')
        ) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <DockviewReact
        className="h-full"
        // A press on a tab gives the focus to its content in the event of
        // the press (`focusContentOnPress`), and a webview starts no HTML5
        // drag after a focus that moves in that event. A drag of pointer
        // events also needs no drop handler of the system.
        dndStrategy="pointer"
        theme={theme}
        components={components}
        defaultTabComponent={EditorTab}
        onReady={onReady}
      />
    </main>
  )
}
