import { useEffect, useRef } from 'react'
import {
  DockviewReact,
  type DockviewApi,
  type DockviewGroupPanel,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelProps,
} from 'dockview-react'
import { keepActiveTabsInView } from './active-tab-in-view'
import { EditorTab } from './editor-tab'
import { resetGroupSizes } from './editor-group-sizes'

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
  /** A switch of the workspace runs, which changes the tabs (`aria-busy`). */
  busy?: boolean
}

/**
 * The editor area: groups of tabs that the user can split and dock. Code,
 * terminals, and the Welcome page are all tabs here.
 */
export function EditorArea({
  components,
  onReady,
  onNewTab,
  busy,
}: EditorAreaProps) {
  // The watch of the rows of tabs ends with the editor area.
  const stopWatch = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stopWatch.current?.(), [])
  const api = useRef<DockviewApi | undefined>(undefined)
  return (
    <main
      aria-label="Editor"
      aria-busy={busy || undefined}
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
      onDoubleClick={(event) => {
        if (event.button !== 0 || !(event.target instanceof Element)) return
        const divider = event.target.closest('.dv-sash')
        if (divider && api.current) {
          resetGroupSizes(api.current, divider)
          return
        }
        // Dockview has no event for the empty part of a tab strip, after the
        // last tab: its void container.
        const strip = event.target.closest('.dv-void-container')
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
          stopWatch.current?.()
          stopWatch.current = keepActiveTabsInView(event.api)
          // Dockview reduces hidden groups to zero size. Keep their controls
          // out of the tab order and the accessibility tree until restored.
          const syncGroups = () => {
            const groups = event.api.groups
            const maximized = event.api.hasMaximizedGroup()
              ? groups.find((group) => group.api.isMaximized())
              : undefined
            for (const group of groups) {
              const hidden = !!maximized && group !== maximized
              const { element } = group
              if (element.inert !== hidden) element.inert = hidden
              const ariaHidden = hidden ? 'true' : null
              if (element.ariaHidden !== ariaHidden)
                element.ariaHidden = ariaHidden
            }
          }
          // Closing the last tab of a maximized group can remove the group.
          // The surviving controls must follow the current layout too.
          event.api.onDidMaximizedGroupChange(syncGroups)
          event.api.onDidLayoutChange(syncGroups)
          onReady(event)
        }}
      />
    </main>
  )
}
