import type {
  DockviewApi,
  DockviewGroupPanel,
  DockviewReadyEvent,
  IDockviewPanel,
} from 'dockview-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { TerminalSession } from '@/shared/api'
import type { CloseGuard } from '../../model/close-guard'
import type { LooseFileSource } from '../../model/files'
import type { SettingsRequest } from '../../model/settings'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import {
  looseTabOf,
  parseTabs,
  tabOf,
  type WorkspaceView,
} from '../../model/workspace-tabs'
import { focusTab } from './focus-tab'
import {
  closeWorkspaceTabs,
  keepTab,
  openBrowser,
  openDraft,
  openSettings,
  openTerminals,
  openUntitled,
  openWelcome,
  placeTab,
  restoreTabs,
  showTab,
  terminalPanelId,
  workspaceState,
} from './tabs'

/**
 * The active tab, with its parameters as they were when it became active or
 * when its view or language changed.
 */
export interface ActivePanel {
  panel: IDockviewPanel
  dock: DockviewApi
  kind?: string
  params?: IDockviewPanel['params']
}

/** What the editor dock reads from the page. */
export interface EditorDockInputs {
  guard: CloseGuard
  journal: WorkspaceJournal
  /** The terminal sessions of the workspace. */
  terminals: TerminalSession[] | undefined
  /** The workspace that the window shows. */
  workspace: WorkspaceView | undefined
  worktrees: readonly string[]
  /** The files outside the worktrees, on the local engine only. */
  looseFiles: LooseFileSource | undefined
  /** The session whose tab takes the focus, such as a new terminal. */
  requestedTerminal: string | undefined
  /** The active tab changed, to `panel` or to none. */
  onActivate: (panel: IDockviewPanel | undefined) => void
  /** The tab `id` closed. */
  onPanelRemoved: (id: string) => void
  /** The dock shows the tabs of another workspace. */
  onWorkspaceShown: () => void
}

/** The tabs that a command of the window opens in an effect of the dock. */
export interface DockRequests {
  settings: (request: SettingsRequest) => void
  browser: () => void
  untitled: () => void
  terminal: (session: TerminalSession) => void
  /** Brings the tab `panel` to the front, as Show of a notice of an agent. */
  tab: (panel: string) => void
}

/**
 * The editor area of the workbench: its dockview, the active tab, the groups
 * and the ids of the tabs. The tabs of the current workspace come back from
 * its state when it becomes current, and each change of them goes to the
 * engine through the journal, at most once a second (docs/architecture.md,
 * "Workspaces", "Tabs"). Each new session has a tab, once: a session whose
 * tab the user closed does not open again by itself.
 */
export function useEditorDock({
  guard,
  journal,
  terminals,
  workspace,
  worktrees,
  looseFiles,
  requestedTerminal,
  onActivate,
  onPanelRemoved,
  onWorkspaceShown,
}: EditorDockInputs) {
  const editor = useRef<DockviewApi | undefined>(undefined)
  // The editor area for the memos of the page: a ref that a hook returns is
  // a plain value to the React Compiler, so a memo that reads its `current`
  // keeps the page from being compiled; a call of this getter does not.
  const getEditor = useCallback(() => editor.current, [])
  const [active, setActive] = useState<ActivePanel>()
  const [split, setSplit] = useState(false)
  const [{ tabIds, tabTrees }, setTabs] = useState<{
    tabIds: ReadonlySet<string>
    tabTrees: string[]
  }>({ tabIds: new Set(), tabTrees: [] })
  // The listeners of dockview stay from its start, so they read the latest
  // inputs of the page.
  const events = useRef({ onActivate, onPanelRemoved, onWorkspaceShown })
  const latestLooseFiles = useRef(looseFiles)
  useLayoutEffect(() => {
    events.current = { onActivate, onPanelRemoved, onWorkspaceShown }
    latestLooseFiles.current = looseFiles
  })
  // Changing the view of a panel leaves the active panel itself unchanged.
  const activePanel = active?.panel
  useLayoutEffect(() => {
    if (!activePanel) return
    const subscription = activePanel.api.onDidParametersChange((change) => {
      if (!('kind' in change || 'language' in change)) return
      setActive((current) =>
        current?.panel === activePanel
          ? {
              ...current,
              kind: activePanel.params?.kind,
              params: activePanel.params,
            }
          : current,
      )
    })
    return () => subscription.dispose()
  }, [activePanel])

  // A request opens the tab in an effect, which reaches the editor area.
  const [settingsRequest, setSettingsRequest] = useState<SettingsRequest>()
  const [browserAsked, setBrowserAsked] = useState(0)
  const [untitledAsked, setUntitledAsked] = useState(0)
  const [terminalAsked, setTerminalAsked] = useState<{
    session: TerminalSession
  }>()
  const [tabAsked, setTabAsked] = useState<{ panel: string }>()
  const requests = useMemo(
    (): DockRequests => ({
      settings: setSettingsRequest,
      browser: () => setBrowserAsked((count) => count + 1),
      untitled: () => setUntitledAsked((count) => count + 1),
      terminal: (session) => setTerminalAsked({ session }),
      tab: (panel) => setTabAsked({ panel }),
    }),
    [],
  )
  useEffect(() => {
    if (settingsRequest && editor.current) openSettings(editor.current)
  }, [settingsRequest])
  useEffect(() => {
    if (browserAsked > 0 && editor.current) openBrowser(editor.current)
  }, [browserAsked])
  useEffect(() => {
    if (untitledAsked > 0 && editor.current) openUntitled(editor.current)
  }, [untitledAsked])
  useEffect(() => {
    if (!terminalAsked || !editor.current) return
    openTerminals(editor.current, [terminalAsked.session], { shown: true })
    const panel = editor.current.getPanel(
      terminalPanelId(terminalAsked.session.id),
    )
    if (panel) focusTab(panel)
  }, [terminalAsked])
  // Show brings the tab of the last action of an agent to the front.
  useEffect(() => {
    const panel = tabAsked && editor.current?.getPanel(tabAsked.panel)
    if (panel) showTab(panel)
  }, [tabAsked])
  useEffect(() => {
    if (!requestedTerminal) return
    const panel = editor.current?.getPanel(terminalPanelId(requestedTerminal))
    if (panel) focusTab(panel)
  }, [requestedTerminal])

  const latestTerminals = useRef(terminals)
  const latestWorkspace = useRef(workspace)
  const shownKey = useRef<string | undefined>(undefined)
  // The sessions that had a tab in the current workspace: a session whose
  // tab the user closed does not open again by itself.
  const shownTerminals = useRef(new Set<string>())

  const openNewTerminals = useCallback(
    (api: DockviewApi) => {
      const live = new Set(
        latestTerminals.current?.map((session) => session.id),
      )
      for (const id of shownTerminals.current) {
        if (!live.has(id)) {
          shownTerminals.current.delete(id)
          guard.release(api.getPanel(terminalPanelId(id)), 'session-ended')
        }
      }
      const fresh = (latestTerminals.current ?? []).filter(
        (session) => !shownTerminals.current.has(session.id),
      )
      for (const session of fresh) shownTerminals.current.add(session.id)
      openTerminals(api, fresh)
    },
    [guard],
  )
  // Opening a recent workspace first selects Welcome. Remember the workspace
  // tab that was active in that group before Welcome, Settings or Pager took focus.
  const [lastTabs] = useState(() => new WeakMap<DockviewGroupPanel, string>())
  const showWorkspace = useCallback(
    (api: DockviewApi) => {
      const next = latestWorkspace.current
      const last = shownKey.current
      if (last === next?.key) return
      const state = parseTabs(next?.state)
      journal.activate(
        next,
        () => workspaceState(api, (id) => journal.editor(id), lastTabs),
        state,
      )
      shownKey.current = next?.key
      events.current.onWorkspaceShown()
      if (next?.continues) {
        journal.changed()
      } else {
        // A tab that opened with no workspace belongs to none: it closes too,
        // and its session shows on the Welcome tab.
        closeWorkspaceTabs(api, guard)
        shownTerminals.current = new Set()
        restoreTabs(
          api,
          state,
          latestTerminals.current ?? [],
          shownTerminals.current,
        )
      }
      openNewTerminals(api)
    },
    [guard, journal, openNewTerminals, lastTabs],
  )
  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      editor.current = event.api
      const { api } = event
      // Each new tab, also of a restored workspace, and each moved tab take
      // their side of the pinned tabs.
      api.onDidAddPanel(placeTab)
      api.onDidMovePanel(({ panel }) => placeTab(panel))
      openWelcome(event)
      showWorkspace(api)
      openNewTerminals(api)
      const panels = () =>
        setTabs({
          tabIds: new Set(api.panels.map(({ id }) => id)),
          tabTrees: api.panels.flatMap(({ params }) =>
            typeof params?.worktree === 'string' ? [params.worktree] : [],
          ),
        })
      panels()
      // The same dock can gain or lose a group without changing its active tab.
      const groups = () => setSplit(api.groups.length > 1)
      groups()
      api.onDidLayoutChange(groups)
      const activate = () => {
        const panel = api.activePanel
        events.current.onActivate(panel)
        if (panel && tabOf(panel.params)) {
          lastTabs.set(panel.group, panel.id)
          journal.changed()
        }
        setActive(
          panel && {
            panel,
            dock: api,
            kind: (panel.params as { kind?: string } | undefined)?.kind,
            params: panel.params,
          },
        )
      }
      activate()
      api.onDidActivePanelChange(activate)
      api.onDidAddPanel(panels)
      api.onDidRemovePanel(panels)
      api.onDidRemovePanel(({ id }) => events.current.onPanelRemoved(id))
      api.onDidLayoutChange(journal.changed)
      api.onDidRemovePanel(journal.changed)
      // The last pane of a file outside the worktrees ends the token of its
      // tab; a move of a pane fires no removal.
      api.onDidRemovePanel((panel) => {
        const token = looseTabOf(panel.params)?.loose
        if (!token || api.panels.some((other) => other.params?.loose === token))
          return
        void latestLooseFiles.current?.close(token).catch(() => {})
      })
      // A drag or a move of a tab keeps it open, as a normal tab.
      api.onDidMovePanel(({ panel }) => keepTab(panel))
    },
    [showWorkspace, openNewTerminals, journal, lastTabs],
  )
  useLayoutEffect(() => {
    latestTerminals.current = terminals
    latestWorkspace.current = workspace
    const api = editor.current
    if (!api) return
    showWorkspace(api)
    openNewTerminals(api)
  }, [terminals, workspace, showWorkspace, openNewTerminals])

  // The worktrees of a continued workspace can arrive after the workspace.
  // The live journal, including terminals and unrelated panels, stays in place.
  useLayoutEffect(() => {
    const api = editor.current
    if (!api || !workspace?.continues || !worktrees.length) return
    journal.restoreMissing(workspace.key, worktrees, (tab) =>
      openDraft(api, tab),
    )
  }, [journal, workspace, worktrees])

  return {
    editor,
    getEditor,
    active,
    split,
    tabIds,
    tabTrees,
    onReady,
    requests,
    /** The Settings request that the Settings tab reads, such as its category. */
    settingsRequest,
  }
}
