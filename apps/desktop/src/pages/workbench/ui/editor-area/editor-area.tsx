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
import { focusContent } from './focus-tab'
import { endLostPresses } from './lost-presses'

const theme: DockviewTheme = {
  name: 'vvorkflow',
  className: 'dockview-theme-vv',
}

/** The parts of a group header that are no empty part of it. */
const controls = [
  '.dv-tab',
  '.dv-tab-group-chip',
  '.dv-pre-actions-container',
  '.dv-left-actions-container',
  '.dv-right-actions-container',
  '.dv-tabs-overflow-container',
  '.dv-tabs-overflow-dropdown-default',
  '.dv-scrollbar',
  'button',
].join(', ')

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
  const area = useRef<HTMLElement>(null)
  /**
   * The group whose header has `target` in its empty part: not on a tab, a
   * tab action, a header action or the scroll bar of the tabs. Dockview has
   * no event for that part, which can be more than its void container.
   */
  const groupOfEmptyHeader = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return
    const header = target.closest('.dv-tabs-and-actions-container')
    if (!header || target.closest(controls)) return
    return api.current?.groups.find((group) => group.element.contains(header))
  }
  useEffect(() => {
    if (!area.current) return
    const listeners = new AbortController()
    endLostPresses(area.current, listeners.signal)
    return () => listeners.abort()
  }, [])
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- It takes the keys of the tabs before Dockview, in the capture phase.
    <main
      ref={area}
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
      onPointerDownCapture={(event) => {
        // The empty part of a group header starts no drag of its group, as
        // in VS Code: each press there ends with its click, and a group
        // moves by its tabs. The press reaches no listener of dockview
        // there, so the group becomes active here.
        const group = groupOfEmptyHeader(event.target)
        if (!group) return
        event.stopPropagation()
        group.api.setActive()
      }}
      onMouseDownCapture={(event) => {
        // The press gives the keyboard focus to the content of the active
        // tab of the group, as a press on a tab does, and not to the element
        // of the group: a composition of the IME in the input that has the
        // focus stays there, and the keys after the press go through the
        // IME (`focusContentOnPress`).
        const group = groupOfEmptyHeader(event.target)
        if (!group) return
        event.preventDefault()
        if (group.activePanel) focusContent(group.activePanel)
      }}
      onDoubleClick={(event) => {
        if (event.button !== 0 || !(event.target instanceof Element)) return
        const divider = event.target.closest('.dv-sash')
        if (divider && api.current) {
          resetGroupSizes(api.current, divider)
          return
        }
        if (!onNewTab) return
        const group = groupOfEmptyHeader(event.target)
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
