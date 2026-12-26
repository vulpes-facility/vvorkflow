import { useEffect, useRef } from 'react'
import {
  DockviewReact,
  type DockviewApi,
  type DockviewGroupPanel,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
} from 'dockview-react'
import { EditorTab } from './editor-tab'
import { endLostPresses } from './lost-presses'

const theme: DockviewTheme = {
  name: 'vvorkflow',
  className: 'dockview-theme-vv',
}

interface EditorAreaProps {
  /** The content of each panel kind, by name. */
  components: Record<string, React.FunctionComponent<IDockviewPanelProps>>
  /** Opens the first panels, after the editor area is ready. */
  onReady: (event: DockviewReadyEvent) => void
  /**
   * Opens a new untitled tab in a group, on a double-click on the empty part
   * of its tab strip (`docs/architecture/workbench.md`, "Untitled files").
   */
  onNewTab?: (group: DockviewGroupPanel) => void
}

/**
 * The editor area: groups of tabs that the user can split and dock. Code,
 * terminals, and the Welcome page are all tabs here.
 */
export function EditorArea({ components, onReady, onNewTab }: EditorAreaProps) {
  const api = useRef<DockviewApi | undefined>(undefined)
  const area = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!area.current) return
    const listeners = new AbortController()
    endLostPresses(area.current, listeners.signal)
    return () => listeners.abort()
  }, [])
  return (
    <main
      ref={area}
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
      onPointerDownCapture={(event) => {
        // The empty part of a tab strip starts no drag of its group, as in
        // VS Code: each press there ends with its click, and a group moves
        // by its tabs. The press reaches no listener of dockview there, so
        // the group becomes active here.
        const strip =
          event.target instanceof Element &&
          event.target.closest('.dv-void-container')
        if (!strip) return
        event.stopPropagation()
        api.current?.groups
          .find((candidate) => candidate.element.contains(strip))
          ?.api.setActive()
      }}
      onDoubleClick={(event) => {
        // Dockview has no event for the empty part of a tab strip, after the
        // last tab: its void container.
        const strip =
          event.button === 0 &&
          event.target instanceof Element &&
          event.target.closest('.dv-void-container')
        if (!strip || !onNewTab) return
        const group = api.current?.groups.find((candidate) =>
          candidate.element.contains(strip),
        )
        if (group) onNewTab(group)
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
        onReady={(event) => {
          api.current = event.api
          onReady(event)
        }}
      />
    </main>
  )
}
