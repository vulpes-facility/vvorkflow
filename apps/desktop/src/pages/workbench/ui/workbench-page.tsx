import { usePluginNotices } from './settings/use-plugin-notices'
import { Navigation } from '../model/navigation'
import { childPath, displayPath } from '../model/display-path'
import type { DockviewApi, IDockviewPanelProps } from 'dockview-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ListX, Settings } from 'lucide-react'
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
  type ContextType,
} from 'react'
import { enginesQuery, type PickedFolder } from '@/shared/api'
import {
  ActiveEngine,
  engineId,
  readPixelToken,
  useActiveEngine,
} from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'
import {
  focusBeforePopups,
  IconButton,
  TooltipProvider,
  usePanelRef,
} from '@/shared/ui'
import { ActivityAction, ActivityBar } from './activity-bar/activity-bar'
import { EditMenu } from './edit-menu'
import { EditorArea } from './editor-area/editor-area'
import { FileDrop } from './file-drop/file-drop'
import {
  BrowserPanel,
  FilePanel,
  SettingsPanel,
  TerminalPanel,
  UntitledPanel,
  WelcomePanel,
} from './editor-area/panels'
import { useUntitledSaves } from './editor-area/use-untitled-saves'
import { useDraftRecovery } from './workspaces/draft-recovery'
import { useEditorDock } from './editor-area/use-editor-dock'
import { tabOpener } from './editor-area/tab-opener'
import { ExplorerSection } from './explorer/explorer-section'
import { WorkspacesSection } from './workspaces/workspaces-section'
import { PagerSection } from './mail/pager-section'
import { AgentsSection } from './agents/agents-section'
import { SourceControlSection } from './source-control/source-control-section'
import { SearchSection } from './search/search-section'
import { RemoveProjectDialog } from './explorer/remove-project-dialog'
import { useProjectRemoval } from './explorer/use-project-removal'
import { paletteSource } from '../model/palette-source'
import { statusItems } from '../model/status-items'
import { withStatusIcon } from './status-bar/status-icons'
import { WorkbenchLayout } from './workbench-layout'
import { WorkbenchProviders } from './workbench-providers'
import { usePageActions } from './page-actions'
import { useFileLinks } from './file/use-file-links'
import { activeTabCommands } from './editor-area/active-tab-commands'
import { tabContent } from '../model/tab-content'
import { useCommandTable } from '../model/use-command-table'
import { NewWorkspaceDialog } from './workspaces/new-workspace-dialog'
import type { SaveFolder } from '../model/untitled'
import {
  openUntitled,
  openFile,
  openForAgent,
  openReview,
  showPreview,
  keepTab,
  openPager,
  moveEntry,
  terminalPanelId,
  orderedGroups,
  reopenTab,
} from './editor-area/tabs'
import { ClosedTabHistory, closedTab } from '../model/closed-tabs'
import { documentKey, EditorDocumentHub } from '../model/editor-documents'
import type { DocumentEdit } from './editor/shared-document'
import { PageActions, PanelState, type WorkbenchPorts } from './ports'

import { SideBar } from './side-bar/side-bar'
import { NameDialog } from './name-dialog/name-dialog'
import { AboutDialog } from './about/about-dialog'
import { KeyboardShortcuts } from './keyboard-shortcuts/keyboard-shortcuts'
import { aboutQuery } from '../model/about'
import { engineKeys, inExplorer } from '../model/query-keys'
import { DEFAULT_SETTINGS } from '../model/settings'
import { AgentsRefresh } from './agents/agents'
import { PagerPanel } from './mail/pager-panel'
import { usePager, PagerContext } from './mail/use-pager'
import type { SearchRequest } from './search/search-view'
import { focusTab } from './editor-area/focus-tab'
import { CommandPalette } from './command-palette/command-palette'
import { recentMenu } from '../model/recent-menu'
import type { CommandContext } from '../model/command-table'
import { selectedText } from './editor/main-editor'
import { currentEngineName, pairedDevicesNotice } from '../model/engines'
import {
  choiceId,
  workspacesFocus,
  type FolderSource,
  type WorkspaceGroup,
  type WorkspaceList,
  type WorkspacesReveal,
  type WorkspacesTarget,
} from '../model/workspace-list'
import { FolderPicker } from './workspaces/folder-picker'
import { CloseDialog } from './editor-area/close-dialog'
import { TransferStatus } from './status-bar/transfer-status'
import {
  transferAccess,
  transferResult,
  type RemoteTransfers,
} from '../model/remote-transfers'
import {
  firstNotice,
  PanelNotices,
  stateNotices,
  type Notice,
} from '../model/notices'
import { MenuBar } from './title-bar/menu-bar'
import { TitleBar } from './title-bar/title-bar'
import { useLayout, pendingFocusRequest } from '../model/layout'
import { CloseGuard, type CloseRequest } from '../model/close-guard'
import { localKey, hasModal, isTextField } from '../model/command-input'
import { LiveDocuments } from '../model/tab-actions'
import type { ExplorerRepository } from '../model/explorer'
import { terminalWorktree, worktreeOf } from '../model/terminal-owner'
import { agentActionMessage } from '../model/ide-actions'
import { useReadAfterChanges, useWorktreeWatches } from '../model/changes'
import { useWorkbenchNotices } from '../model/use-workbench-notices'
import { useWindowSettings } from '../model/use-window-settings'
import { useExplorerLayout } from '../model/use-explorer-layout'
import { useFontTokens } from '../model/use-font-tokens'
import { useEngineStatus } from '../model/use-engine-status'
import { useAppUpdate } from '../model/use-app-update'
import { useFocusRescue } from '../model/use-focus-rescue'
import { useNarrowWindow } from '../model/use-narrow-window'
import { useRegionShortcuts } from '../model/use-region-shortcuts'
import { useTabMenuKeys } from '../model/use-tab-menu-keys'
import { commandName, shortcutOf } from '../model/shortcuts'
import { views } from '../model/views'
import { WorkspaceJournal } from '../model/workspace-journal'
import { parseTabs } from '../model/workspace-tabs'
import { OutsideFileDialog } from './file/outside-file-dialog'
import type { TerminalZoom } from './terminal/terminal-view'
import { zoomEvent } from '../model/zoom'
const sideBarId = 'workbench-side-bar'

/** The content of each panel kind of the editor area. */
const panelComponents: Record<
  string,
  React.FunctionComponent<IDockviewPanelProps>
> = {
  welcome: WelcomePanel,
  settings: SettingsPanel,
  pager: PagerPanel,
  browser: BrowserPanel,
  terminal: TerminalPanel,
  file: FilePanel,
  diff: FilePanel,
  review: FilePanel,
  preview: FilePanel,
  untitled: UntitledPanel,
}

/**
 * The window of vvorkflow: the activity bar and the side bar at full height,
 * and the title bar, the editor area, and the status bar at their right.
 * The window reads the content of its workspace from its active engine, the
 * current engine of the catalog.
 */
export function WorkbenchPage(ports: WorkbenchPorts) {
  const engines = ports.engines.source
  const catalog = useQuery({
    ...enginesQuery(() => engines!.list()),
    enabled: engines !== undefined,
  })
  return (
    <ActiveEngine value={engineId(catalog.data?.current)}>
      <Page {...ports} />
    </ActiveEngine>
  )
}

function Page(ports: WorkbenchPorts) {
  const { platform, windowControls, context, status } = ports.app
  const { repositories } = ports.files
  const { sessions: terminals } = ports.terminals
  const { current: workspace } = ports.workspaces
  // macOS hides the window buttons in full screen, so nothing leaves room for them.
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(
    () => windowControls?.watchFullscreen(setFullscreen),
    [windowControls],
  )
  const windowButtons = platform === 'macos' && !!windowControls && !fullscreen
  // An explicit tab close asks about its edits. Leaving the workspace
  // instead waits for the backup of every open editor.
  const [closeRequest, setCloseRequest] = useState<CloseRequest>()
  const [guard] = useState(() => new CloseGuard(setCloseRequest))
  const [ownJournal] = useState(() => new WorkspaceJournal())
  const journal = ports.workspaces.journal ?? ownJournal
  const {
    history,
    backupError,
    actionError,
    reportError,
    dropNotice,
    reportDrop,
    agentNotice,
    setAgentNotice,
  } = useWorkbenchNotices(journal)
  const [panelNotices] = useState(() => new PanelNotices(history))
  useLayoutEffect(() => {
    guard.configure(workspace ? journal.flush : undefined, (error) =>
      reportError('Workspace', error),
    )
  }, [journal, guard, workspace, reportError])
  // The ids of the panels of the editor area.
  const onOpenFolder =
    ports.workspaces.openFolder &&
    afterConfirm(guard, ports.workspaces.openFolder)
  const onOpenWorkspace =
    ports.workspaces.openWorkspace &&
    afterConfirm(guard, ports.workspaces.openWorkspace)
  // A dropped folder opens as Open folder does, and with no workspace an
  // added folder opens too: each one after the question for the edits.
  const onOpenPath =
    ports.workspaces.openPath && afterConfirm(guard, ports.workspaces.openPath)
  const addFolder = ports.workspaces.addFolder
  const onAddFolder =
    addFolder &&
    (workspace
      ? addFolder
      : async (folder: string) => {
          if (await guard.confirmAll()) await addFolder(folder)
        })
  // The Welcome tab reads these two, so they keep their identity from one
  // render of the page to the next.
  const onOpenProject = useMemo(
    () =>
      ports.workspaces.openProject &&
      afterConfirm(guard, ports.workspaces.openProject),
    [guard, ports.workspaces.openProject],
  )
  const onCreateProject =
    ports.workspaces.createProject &&
    (async (name: string, signal: AbortSignal) => {
      if (await guard.confirmAll())
        await ports.workspaces.createProject?.(name, signal)
    })
  const settingsSource = ports.settings.source
  const { settings, patchSettings, zoomWindows } = useWindowSettings(
    settingsSource,
    reportError,
  )
  useFontTokens(settings.data)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  // Keyboard shortcuts and About, each with the element that gets the focus
  // back after it closes. Each one forgets its element when it closed and
  // gave the focus back, so that a closed editor does not stay in memory
  // through it.
  const [shortcuts, setShortcuts] = useState<{
    open: boolean
    origin?: HTMLElement
  }>({ open: false })
  const [aboutOpen, setAboutOpen] = useState<{
    open: boolean
    origin?: HTMLElement
  }>({ open: false })
  const engines = ports.engines.source
  const queryCache = useQueryClient()
  // The facts come before the dialog opens, so that it opens whole. A menu
  // item or the palette opens it, so the focus goes back to the element
  // before them.
  const { about } = ports.app
  const openAbout =
    about &&
    (() => {
      const origin = focusBeforePopups()
      void queryCache
        .fetchQuery(aboutQuery(about))
        .catch(() => undefined)
        .finally(() => setAboutOpen({ open: true, origin }))
    })
  const { engineList, local, remote, serverUpdate, nameOfEngine } =
    useEngineStatus(engines, {
      release: ports.engines.release,
      about,
      reconnecting: ports.connection.reconnecting,
    })
  // A window of a remote engine only reads a file outside the worktrees
  // (docs/architecture/files.md, "Files outside the worktrees").
  const looseFiles = local
    ? ports.files.loose
    : remote
      ? ports.files.remoteLoose
      : undefined
  const engine = useActiveEngine()
  const refreshExplorer = (worktree: string) =>
    void queryCache.invalidateQueries({
      predicate: ({ queryKey }) => inExplorer(engine, worktree, queryKey),
    })
  const transferSource = remote ? ports.files.transfers : undefined
  const transferFailure = (reason: unknown) => reportError('Files', reason)
  const transfers: RemoteTransfers | undefined = transferSource && {
    ...transferAccess(ports.engines.protocol, ports.engines.permissions),
    run(request) {
      void transferSource.start(request).then((report) => {
        if (!report) return
        if (request.kind !== 'download')
          refreshExplorer(request.destination.worktree)
        reportDrop({
          ...transferResult(request, report),
          dismiss: () => reportDrop(),
        })
      }, transferFailure)
    },
  }
  const pluginStatus = usePluginNotices(
    engine,
    local ? ports.agents.home : undefined,
    ports.agents.mail,
    workspace?.key,
  )
  // A new greeting can revoke a remote terminal grant while a previous
  // program list and its reports are still in the query cache.
  const agentUsage =
    !local &&
    ports.engines.permissions &&
    !ports.engines.permissions.includes('terminal')
      ? undefined
      : ports.agents.usage
  // Closed views become stale without IPC. The next open reads the engine cache.
  useEffect(
    () =>
      agentUsage?.subscribe((agent) => {
        void queryCache.invalidateQueries({
          queryKey: engineKeys.agentUsageOf(engine, agent),
          refetchType: 'active',
        })
      }),
    [agentUsage, engine, queryCache],
  )
  const openExternalTerminal = local ? ports.terminals.openExternal : undefined
  // A switch to another workspace writes the backup of this one first, or
  // asks about the edits of a window with no workspace, as the Welcome tab
  // does before it opens a workspace. The focus of another window changes
  // nothing here, so no backup error keeps it.
  const shownList = ports.workspaces.list
  const workspaceList: WorkspaceList | undefined = useMemo(
    () =>
      shownList && {
        ...shownList,
        switchTo: (group, entry) =>
          shownList.switchTo(group, entry, () => guard.confirmAll()),
      },
    [shownList, guard],
  )
  const onOpenRecentWorkspace = useMemo(() => {
    if (ports.workspaces.openRecent)
      return afterConfirm(guard, ports.workspaces.openRecent)
    if (!workspaceList) return undefined
    return ({ id }: { id: string }) => {
      for (const group of workspaceList.groups) {
        const row = group.entries.find((entry) => choiceId(group, entry) === id)
        if (!row) continue
        workspaceList.requestRow?.(group.engine)
        void workspaceList
          .switchTo(group, row)
          .catch((error: unknown) => reportError('Workspace', error))
        return
      }
    }
  }, [guard, ports.workspaces.openRecent, workspaceList, reportError])
  const onNewProject = onCreateProject
    ? () => setNewProjectOpen(true)
    : undefined
  const view = useLayout((state) => state.view)
  const sideBarOpen = useLayout((state) => state.sideBarOpen)
  const showView = useLayout((state) => state.showView)
  const focusView = useLayout((state) => state.focusView)
  // The status items show the Workspaces view with the focus on their
  // target, which the view takes (`docs/architecture/workbench.md`,
  // "Workspaces view", rule 11).
  // The last reveal keeps its number after the view takes it, so that the
  // next one has a new number.
  const [workspacesReveal, setWorkspacesReveal] = useState<{
    reveal: WorkspacesReveal
    taken: boolean
  }>()
  const revealWorkspaces = (target: WorkspacesTarget) => {
    if (!workspaceList || !workspacesFocus(workspaceList.groups, target))
      return focusView('workspaces')
    setWorkspacesReveal((last) => ({
      reveal: { target, request: (last?.reveal.request ?? 0) + 1 },
      taken: false,
    }))
    showView('workspaces')
  }
  const focusRequest = useLayout(pendingFocusRequest)
  const takeFocus = useLayout((state) => state.takeFocus)
  const selectView = useLayout((state) => state.selectView)
  const setSideBarOpen = useLayout((state) => state.setSideBarOpen)
  const toggleSideBar = useLayout((state) => state.toggleSideBar)
  const narrow = useNarrowWindow(setSideBarOpen)
  // Wait for the workspace backup before an update restarts the app.
  const update = useAppUpdate(ports.app.updates, () => guard.confirmAll())
  const [documents] = useState(() => new LiveDocuments())
  // The editors of each file, whose panes show one text.
  const [editorDocuments] = useState(
    () => new EditorDocumentHub<DocumentEdit>(),
  )
  const [palette, setPalette] = useState<
    'commands' | 'files' | 'language' | 'workspaces'
  >()
  const [newWorkspace, setNewWorkspace] = useState<{
    group: WorkspaceGroup
    open: boolean
  }>()
  const [folderPicker, setFolderPicker] = useState<{
    group: WorkspaceGroup
    source: FolderSource
  }>()
  // A folder that another window shows gives the focus to that window,
  // with no question and no backup, as a row of the Workspaces view does.
  const showFolder = useCallback(
    async (group: WorkspaceGroup, path: string, picked?: PickedFolder) => {
      if (!workspaceList?.openFolder) return false
      if (await workspaceList.focusFolder?.(group, path)) return true
      if (!(await guard.confirmAll())) return false
      await workspaceList.openFolder(group, path, picked)
      return true
    },
    [workspaceList, guard],
  )
  const openFolderOf = useCallback(
    async (group: WorkspaceGroup) => {
      if (!workspaceList?.openFolder) return
      if (group.engine === null) {
        const path = await workspaceList.chooseFolder?.()
        if (path) await showFolder(group, path)
        return
      }
      const source = workspaceList.folderSource?.(group.engine, group.current)
      if (source) setFolderPicker({ group, source })
    },
    [workspaceList, showFolder, setFolderPicker],
  )
  const pickFolderOf = useCallback(
    (group: WorkspaceGroup) =>
      void openFolderOf(group).catch((error: unknown) =>
        reportError('Workspace', error),
      ),
    [openFolderOf, reportError],
  )
  const remoteGroup = local
    ? undefined
    : workspaceList?.groups.find((group) => group.current)
  const remoteFolders = !!remoteGroup && !!workspaceList?.folderSource
  // Keep original roots for tabs, backups, transfers, terminal links and saves.
  const worktrees = worktreePaths(repositories)
  const recovery = useDraftRecovery({
    journal,
    workspace,
    worktrees,
    loose: looseFiles,
    chooseSavePath: local ? ports.files.chooseSavePath : undefined,
  })
  const layout = useExplorerLayout(
    // Wait for this window's preferences before the first Explorer read.
    settingsSource?.editExplorer && settings.isPending
      ? []
      : (repositories ?? []),
    settingsSource,
    settings.data,
    engine,
    workspace?.key,
    (error) => reportError('Files', error),
  )
  const visibleTrees = worktreePaths(layout.visible)
  // The visible scope releases its old search readers on a change.
  // Remove the five-minute hold for checkouts that just became hidden.
  const hiddenTrees = layout.ordered
    .flatMap((repo) =>
      repo.worktrees.filter((tree) => tree.hidden).map((tree) => tree.path),
    )
    .join('\0')
  const changes = ports.files.changes
  useEffect(() => {
    if (hiddenTrees) changes?.dropSearch?.(hiddenTrees.split('\0'))
  }, [changes, hiddenTrees])
  const listFiles =
    ports.files.source && visibleTrees.length
      ? ports.files.explorer?.searchFiles
      : undefined
  // The place of the last tab or Explorer row that the user chose: New
  // terminal and the external terminal start in its worktree.
  const [chosen, setChosen] = useState<{
    worktree?: string
    session?: string
  }>()
  const {
    editor,
    getEditor,
    active,
    split,
    tabIds,
    tabTrees,
    onReady: onEditorReady,
    requests,
    settingsRequest,
  } = useEditorDock({
    guard,
    journal,
    terminals,
    workspace,
    worktrees,
    looseFiles,
    requestedTerminal: ports.terminals.requested,
    onActivate: (panel) => {
      setPalette((current) => (current === 'language' ? undefined : current))
      // The user sees the tab of the last action of an agent.
      setAgentNotice((notice) =>
        notice && notice.panel === panel?.id ? undefined : notice,
      )
      const { worktree, sessionId } = (panel?.params ?? {}) as {
        worktree?: string
        sessionId?: string
      }
      if (worktree || sessionId) setChosen({ worktree, session: sessionId })
    },
    onPanelRemoved: (id) =>
      setAgentNotice((notice) => (notice?.panel === id ? undefined : notice)),
    onWorkspaceShown: () => setAgentNotice(undefined),
  })
  // The Settings tab, when the page has the settings; else the open handler
  // of the settings ports.
  const onOpenSettings =
    ports.settings.open ??
    (ports.settings.source ? () => requests.settings({}) : undefined)
  // The folder of the Explorer row that the user selected last, which a
  // save of an untitled tab suggests.
  const [explorerFolder, setExplorerFolder] = useState<SaveFolder>()
  // A memo keeps the worktree a value that nothing changes later, so that the
  // actions of the page that read it keep their identity.
  const viewed = useMemo(
    () =>
      worktreeOf(
        chosen?.worktree ??
          terminals?.find(({ id }) => id === chosen?.session)?.folder,
        worktreePaths(repositories),
      ),
    [chosen, terminals, repositories],
  )

  const hotkeys = settings.data?.hotkeys
  const [terminalFocused, setTerminalFocused] = useState(false)
  const windowZoom = settings.data?.windowZoom ?? 0
  const zoom = useCallback(
    (step: ZoomStep) => {
      const terminal = document.activeElement?.closest('[data-terminal]')
      if (terminal)
        terminal.dispatchEvent(new CustomEvent(zoomEvent, { detail: step }))
      else zoomWindows(step)
    },
    [zoomWindows],
  )
  // The zoom of the terminal of each tab that is not at the font size of the
  // settings, for the status bar.
  const [terminalZooms, setTerminalZooms] = useState<
    Readonly<Record<string, TerminalZoom>>
  >({})
  const onTerminalZoom = useCallback(
    (tab: string, zoom: TerminalZoom | undefined) =>
      setTerminalZooms((zooms) => {
        if (!zoom && !(tab in zooms)) return zooms
        const next = { ...zooms }
        if (zoom) next[tab] = zoom
        else delete next[tab]
        return next
      }),
    [],
  )
  const activePanel = active?.panel
  // The tabs that the user closed in the workspace of the window, for Reopen
  // closed tab; a switch to another workspace starts a new list.
  const [closedTabs] = useState(() => new ClosedTabHistory())
  const workspaceKey = workspace?.key
  useEffect(() => closedTabs.use(workspaceKey), [closedTabs, workspaceKey])
  const closedCount = useSyncExternalStore(
    closedTabs.subscribe,
    closedTabs.size,
  )
  useEffect(() => {
    guard.recordClosesWith((panel) => {
      const api = editor.current
      const entry =
        api &&
        closedTab(
          panel.params,
          journal.editor(panel.id),
          orderedGroups(api).indexOf(panel.group),
          panel.group.panels.indexOf(panel),
        )
      if (entry) closedTabs.push(entry)
    })
    return () => guard.recordClosesWith(undefined)
  }, [guard, journal, closedTabs, editor])
  const activeId = activePanel?.id
  // The session of the active tab, when it is a terminal.
  const activeTerminal = terminals?.find(
    (session) => terminalPanelId(session.id) === activeId,
  )
  const activeUnsaved = useSyncExternalStore(guard.subscribe, () =>
    activeId === undefined ? false : guard.has(activeId),
  )
  // One notice at a time in the status bar, by the rule of `firstNotice`:
  // the notices of a panel show only while it is the active one.
  const activeNotices = useSyncExternalStore(panelNotices.subscribe, () =>
    panelNotices.get(activeId),
  )
  const offline = workspaceList?.groups.find(
    (group) => group.retained && group.error,
  )
  const states = stateNotices(
    ports.connection,
    offline?.error && view === 'workspaces' && sideBarOpen
      ? {
          source: 'Workspace',
          message: nameOfEngine(offline.engine) + ' · ' + offline.error,
          level: 'state',
          retry: workspaceList?.refresh,
        }
      : undefined,
    pairedDevicesNotice(engineList.data),
  )
  const previousStates = useRef<Notice[]>([])
  useLayoutEffect(() => {
    history.changes(previousStates.current, states)
    previousStates.current = states
  })
  // A switch of the workspace that runs is the result of the last action
  // until it ends. As the wait of a chord, it has no entry in the
  // notifications.
  const switchNotice: Notice | undefined = ports.connection.switching && {
    source: 'Workspace',
    message: `Opening ${ports.connection.switching.name}…`,
    tone: 'info',
    level: 'action',
    busy: true,
  }
  const notice = firstNotice([
    backupError,
    switchNotice,
    ...activeNotices,
    recovery.notice,
    actionError,
    dropNotice,
    agentNotice,
    ...states,
  ])
  const content = tabContent(active?.params)
  const { code } = content
  const associations = settings.data?.associations
  // Preview tabs (docs/architecture/workbench.md, "Tabs"), a setting that is
  // on by default. A preview tab with unsaved edits is a normal tab, and with
  // the setting off each one is, also each one that a workspace brings back.
  const previewTabs = settings.data?.previewTabs ?? DEFAULT_SETTINGS.previewTabs
  useEffect(() => {
    const keep = () => {
      for (const panel of editor.current?.panels ?? [])
        if (!previewTabs || guard.has(panel.id)) keepTab(panel)
    }
    keep()
    const stop = guard.subscribe(keep)
    return () => void stop()
  }, [guard, previewTabs, tabIds, editor])
  const navigation = useMemo(
    () => new Navigation(workspace?.key),
    [workspace?.key],
  )
  const canDiff = ports.files.source?.head !== undefined
  // A folder or a file to show in the Explorer, from a file link of a
  // terminal or from a tab.
  const [revealed, setRevealed] = useState<{
    worktree: string
    path: string
    kind?: 'file'
    at: number
  }>()
  const openExternalEntry = local ? ports.files.openExternal : undefined
  const copyPath = useCallback(
    (worktree: string | undefined, path: string, relative: boolean) => {
      const text = relative
        ? path
        : displayPath(worktree === undefined ? path : childPath(worktree, path))
      const refuse = (error: unknown) => reportError('Files', error)
      // The write starts in the event of the press, which WebKit asks for.
      // A webview without a clipboard can throw before it gives a promise.
      try {
        navigator.clipboard.writeText(text).catch(refuse)
      } catch (error) {
        refuse(error)
      }
    },
    [reportError],
  )
  const revealInExplorer = useCallback(
    (worktree: string, path: string) => {
      setChosen({ worktree })
      showView('explorer')
      setRevealed({ worktree, path, kind: 'file', at: Date.now() })
    },
    [showView],
  )
  const revealInOs = useMemo(
    () =>
      openExternalEntry &&
      ((worktree: string, path: string) =>
        void openExternalEntry({ worktree, path }, 'reveal').catch(
          (error: unknown) => reportError('Files', error),
        )),
    [openExternalEntry, reportError],
  )
  const tabActions = useMemo(
    () => ({
      review: (tree: string, path: string, comparison: string) => {
        const api = getEditor()
        if (api) openReview(api, tree, path, comparison)
      },
      copyPath,
      revealInExplorer,
      revealInOs,
      openChanges: canDiff
        ? (worktree: string, path: string) => {
            const api = getEditor()
            if (api) openFile(api, worktree, path, { kind: 'diff' })
          }
        : undefined,
      documents,
      navigation,
      openPreview: (worktree: string, path: string, split?: boolean) => {
        const api = getEditor()
        if (api) showPreview(api, worktree, path, split)
      },
    }),
    [
      canDiff,
      documents,
      navigation,
      copyPath,
      revealInExplorer,
      revealInOs,
      getEditor,
    ],
  )
  // Reopen closed tab asks; `reopenClosedTab` opens the tab.
  const [reopenAsked, setReopenAsked] = useState(0)
  const explorer = ports.files.explorer
  const hasTree = Boolean(explorer) && (repositories?.length ?? 0) > 0
  // Untitled tabs (docs/architecture/workbench.md, "Untitled files"): a save
  // suggests the folder of the Explorer row that the user selected, or else
  // the root of the worktree where a new terminal starts.
  const saveRoot = terminalWorktree(repositories ?? [], viewed)
  const untitled = useUntitledSaves({
    editor,
    guard,
    journal: workspace ? journal : undefined,
    files: ports.files.source,
    loose: looseFiles,
    locate: explorer?.locateLinks,
    worktrees,
    chooseSavePath: local ? ports.files.chooseSavePath : undefined,
    folder:
      explorerFolder && worktrees.includes(explorerFolder.worktree)
        ? explorerFolder
        : saveRoot === undefined
          ? undefined
          : { worktree: saveRoot, path: '' },
    failed: (error) => reportError('Files', error),
  })
  const searchText = visibleTrees.length ? explorer?.searchText : undefined
  // A command shows Search with the selection of the editor as the query
  // (docs/architecture/tools.md, "Search"), unless the focus is in Search.
  const [searchRequest, setSearchRequest] = useState<SearchRequest>()
  const showSearch = (ask: Omit<SearchRequest, 'at' | 'selection'>) => {
    const inSearch = document.activeElement?.closest('[data-search-view]')
    const selection =
      inSearch || ask.clear
        ? undefined
        : selectedText(activePanel?.view.content.element)
    focusView('search')
    setSearchRequest((last) => ({
      ...ask,
      at: (last?.at ?? 0) + 1,
      selection,
    }))
  }
  const recent = recentMenu(workspaceList?.groups ?? [], nameOfEngine)
  const { tab, groups } = activeTabCommands(active, {
    content,
    unsaved: activeUnsaved,
    split,
    guard,
    journal,
    navigation,
    worktrees,
    clearTerminal: activeTerminal?.clear,
    readOnly: !!content.loose && !looseFiles?.local,
  })
  const commandContext: CommandContext = {
    platform,
    hotkeys,
    recent: recent.choices,
    openRecent: ({ group, entry }) => {
      workspaceList?.requestRow?.(group.engine)
      void workspaceList
        ?.switchTo(group, entry)
        .catch((error: unknown) => reportError('Workspace', error))
    },
    window: {
      newWindow:
        windowControls &&
        (() => {
          void windowControls
            .newWindow()
            .catch((error: unknown) => reportError('Window', error))
        }),
      closeWindow: windowControls?.close,
      quit: windowControls?.quit,
      about: openAbout,
      settings: onOpenSettings,
      engineSettings:
        engines &&
        ports.settings.source &&
        (() => requests.settings({ category: 'engine' })),
      checkForUpdates: update.check,
      newBrowserTab: ports.app.browser && requests.browser,
      newTextFile: requests.untitled,
      keyboardShortcuts: () =>
        setShortcuts({ open: true, origin: focusBeforePopups() }),
      palette: setPalette,
      showView: focusView,
      toggleSideBar,
      zoom,
    },
    workspaces: {
      local,
      remote: remoteGroup && {
        pickFolder:
          workspaceList?.folderSource && (() => pickFolderOf(remoteGroup)),
      },
      newProject: onNewProject,
      openFolder: onOpenFolder,
      openWorkspace: onOpenWorkspace,
      switchWorkspace:
        workspaceList &&
        (() => {
          workspaceList.refresh()
          setPalette('workspaces')
        }),
      addProject: ports.workspaces.addProject,
      revealWorkspace: workspaceList && (() => revealWorkspaces('workspace')),
      revealEngine: engines && (() => revealWorkspaces('engine')),
    },
    terminals: {
      profiles: ports.terminals.profiles ?? [],
      hidden: (terminals ?? []).filter(
        (session) => !tabIds.has(terminalPanelId(session.id)),
      ),
      open: ports.terminals.open && (() => ports.terminals.open?.(viewed)),
      openWith:
        ports.terminals.openWith &&
        ((profile) => ports.terminals.openWith?.(profile, viewed)),
      show: requests.terminal,
      openExternal:
        openExternalTerminal && (() => openExternalTerminal(viewed)),
    },
    search: {
      text: !!searchText,
      replace: !!explorer?.replaceMatches,
      listFiles: !!listFiles,
      show: showSearch,
    },
    paths: {
      copyPath: ({ worktree, path }, relative) =>
        copyPath(worktree, path, relative),
      revealInExplorer,
      revealInOs,
    },
    tab,
    groups,
    closedTabs: closedCount,
    reopenClosedTab: () => setReopenAsked((count) => count + 1),
  }

  const removal = useProjectRemoval({
    dock: getEditor,
    terminals,
    guard,
    journal,
    removeProject: ports.workspaces.removeProject,
    kill: ports.terminals.kill,
    reportError,
  })
  const removing = removal.removing
  const [editorFocused, setEditorFocused] = useState(false)
  const [recording, setRecording] = useState(false)
  const [textField, setTextField] = useState(false)
  const { table, commands, runCommand, action, menus, chordNotice } =
    useCommandTable({
      context: commandContext,
      blocked: removing || update.installing,
      panel: activePanel,
      workspace: workspace?.key,
      recent: recent.items,
      focus: {
        recording,
        textField,
        terminal: terminalFocused,
        editor: editorFocused,
      },
      menuBar: ports.app.menuBar,
    })

  // In a wide window the side bar is a panel next to the editor area. In a
  // narrow window it is a drawer over the editor area, which is then inert.
  const docked = sideBarOpen && !narrow
  const drawer = sideBarOpen && narrow

  // The panel follows the layout state; a drag to the collapsed size updates the state.
  const sideBarPanel = usePanelRef()
  useEffect(() => {
    const panel = sideBarPanel.current
    if (!panel) return
    if (docked && panel.isCollapsed()) panel.expand()
    if (!docked && !panel.isCollapsed()) panel.collapse()
  }, [docked, sideBarPanel])

  // Escape closes the drawer and gives the focus back to the activity bar.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!drawer) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !localKey(event) || hasModal()) return
      setSideBarOpen(false)
      root.current
        ?.querySelector<HTMLElement>('nav [role="tab"][tabindex="0"]')
        ?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawer, setSideBarOpen])

  // An agent opens a file or a terminal in a tab behind the active one, with
  // a notice in the status bar: the active tab, the keyboard focus and the
  // window stay (docs/architecture/workbench.md, "IDE actions of agents").
  const agentActions = ports.agents.actions
  useEffect(
    () =>
      agentActions?.subscribe((event) => {
        const api = editor.current
        const message = agentActionMessage(event)
        if (!api || !message) return
        const panel =
          event.event === 'ide.open'
            ? openForAgent(api, event.params).id
            : terminalPanelId(event.params.id)
        setAgentNotice(
          history.add({
            source: 'Agent',
            message,
            panel,
            tone: 'info',
            level: 'action',
            action: { label: 'Show', run: () => requests.tab(panel) },
            dismiss: () => setAgentNotice(undefined),
          }),
        )
      }),
    [agentActions, history, setAgentNotice, editor, requests],
  )
  const terminalZoom = activePanel && terminalZooms[activePanel.id]
  const statusBar = statusItems(
    {
      engine: engines && {
        name: currentEngineName(engineList.data),
        version: ports.engines.version,
        terminalVersion: activeTerminal?.engineVersion,
        remote: !!remote,
        serverUpdate,
        reveal: () => runCommand('reveal-engine'),
      },
      workspace: workspaceList && {
        project: ports.app.context?.project,
        reveal: () => runCommand('reveal-workspace'),
      },
      language: code && {
        path: code.path,
        override: code.language,
        associations,
        choose: action('language-mode'),
      },
      windowZoom,
      resetWindowZoom: () => zoomWindows(0),
      terminalZoom,
      update: update.version
        ? {
            version: update.version,
            problem: update.problem,
            install: update.install,
          }
        : undefined,
    },
    status,
  )
  // Keep inactive tabs, their drafts and the file links of live terminals
  // current even when the Explorer is closed.
  useWorktreeWatches(ports.files.changes, [
    ...tabTrees.filter((tree) => worktrees.includes(tree)),
    ...(terminals ?? []).flatMap(
      ({ folder }) => worktreeOf(folder, worktrees) ?? [],
    ),
  ])
  useReadAfterChanges(ports.files.changes, engine)
  const onKillTerminal = ports.terminals.kill
  useEffect(
    () => guard.endTerminalsWith(onKillTerminal),
    [guard, onKillTerminal],
  )
  // The window does not close over unsaved edits with no question.
  useEffect(
    () => windowControls?.guardClose(() => guard.confirmAll()),
    [windowControls, guard],
  )
  useTabMenuKeys()
  useRegionShortcuts(root, getEditor, platform)
  const pager = usePager(
    ports.agents,
    nameOfEngine,
    workspace?.key,
    sideBarOpen && view === 'mail',
    tabIds.has('pager'),
  )

  const scope = JSON.stringify([workspace?.key, ...visibleTrees])
  const initialState = useMemo(
    () => parseTabs(workspace?.state),
    [workspace?.state],
  )
  const readKeptState = () => journal.side(workspace?.key) ?? initialState
  const activeView =
    views.find((candidate) => candidate.id === view) ?? views[0]
  const gitTrees = layout.visible.flatMap((repo) =>
    repo.git ? repo.worktrees : [],
  )
  // A tree and the search take the focus themselves, so their scroll area is
  // not a second tab stop.
  const contentFocusable = !(
    (view === 'explorer' && hasTree) ||
    (view === 'workspaces' &&
      workspaceList?.groups.some((group) => group.entries.length)) ||
    (view === 'source-control' && gitTrees.length && ports.files.git) ||
    (view === 'search' && searchText)
  )
  useFocusRescue(root, { sideBarOpen, drawer, view, contentFocusable })
  const projectErrors = ports.workspaces.errors ?? []
  /**
   * Opens a tab from the side bar or the palette. The drawer of a narrow
   * window closes first, so that the tab shows and takes the focus.
   */
  function openTab(open: (api: DockviewApi) => void) {
    if (!editor.current) return
    if (drawer) setSideBarOpen(false)
    open(editor.current)
  }
  // The last closed tab of an open worktree, or of a page, opens again.
  const reopenClosedTab = useEffectEvent(() => {
    const entry = closedTabs.pop(
      ({ tab }) =>
        tab.kind === 'browser' ||
        ('worktree' in tab && worktrees.includes(tab.worktree)),
    )
    if (entry) openTab((api) => reopenTab(api, entry))
  })
  useEffect(() => {
    if (reopenAsked > 0) reopenClosedTab()
  }, [reopenAsked])
  // Opens a file as the user asked: in the preview tab of the active group
  // for a single click, a match of the search or Quick Open (`preview`),
  // while the setting is on, and else in a normal tab.
  const opener = tabOpener(openTab, getEditor, previewTabs, guard)
  const [findInFolder, setFindInFolder] = useState<{
    root: string
    folder: string
    at: number
  }>()
  const fileLinks = useFileLinks({
    files: ports.files,
    worktrees,
    local,
    looseFiles,
    defaultAppExtensions: settings.data?.terminalDefaultAppExtensions,
    platform,
    opener,
    showFolder: (worktree, path) => {
      setChosen({ worktree })
      showView('explorer')
      setRevealed({ worktree, path, at: Date.now() })
    },
    reportError,
  })
  // The Agents view needs the settings and, with engines, the current engine.
  const agentsReady =
    !!ports.settings.source &&
    !!settings.data &&
    (!engines || !!engineList.data)
  const filesOpener = ports.files.source ? opener : undefined
  const sideBarContent = (
    <>
      {view === 'explorer' && (
        <ExplorerSection
          errors={projectErrors}
          remoteTransfers={transfers}
          explorer={explorer}
          repositories={layout.ordered}
          onWorktree={layout.change}
          onMoveProject={
            ports.workspaces.moveProject &&
            ((move) =>
              void ports.workspaces
                .moveProject?.(move)
                .catch((error: unknown) => reportError('Workspace', error)))
          }
          kept={{ key: workspace?.key, read: readKeptState }}
          platform={platform}
          externalEntryApps={local ? ports.files.externalApps : undefined}
          onOpenExternalEntry={local ? ports.files.openExternal : undefined}
          expandedPaths={ports.files.expandedPaths}
          reveal={revealed}
          onRevealed={() => setRevealed(undefined)}
          onFindInFolder={
            searchText &&
            ((root, folder) => {
              setFindInFolder({ root, folder, at: Date.now() })
              showView('search')
            })
          }
          onMove={async (tree, from, to) => {
            const api = editor.current
            if (!api || !explorer?.renameEntry)
              throw new Error('The workspace closed.')
            await moveEntry(api, guard, tree, from, to, explorer.renameEntry)
            navigation.move(tree, from, to)
            closedTabs.move(tree, from, to)
          }}
          onRemoveRepository={
            ports.workspaces.removeProject &&
            ((repository) => void removal.remove(repository))
          }
          onOpenInTerminal={openExternalTerminal}
          onSelect={(worktree, folder) => {
            setChosen({ worktree })
            if (folder) setExplorerFolder(folder)
          }}
          opener={filesOpener}
          onOpened={ports.files.opened}
          onNotice={reportDrop}
          onOpenFolder={onOpenFolder && action('open-folder')}
        />
      )}
      {view === 'workspaces' && (
        <WorkspacesSection
          list={workspaceList}
          engineName={nameOfEngine}
          onError={(message) => reportError('Workspace', message)}
          onNewWorkspace={(group) => setNewWorkspace({ group, open: true })}
          onOpenFolder={pickFolderOf}
          onEngineSettings={
            ports.settings.source ? () => runCommand('engines') : undefined
          }
          reveal={
            workspacesReveal?.taken ? undefined : workspacesReveal?.reveal
          }
          onRevealed={() =>
            setWorkspacesReveal((last) => last && { ...last, taken: true })
          }
          serverUpdate={serverUpdate}
        />
      )}
      {view === 'mail' && (
        <PagerSection
          workspace={!!workspace}
          available={!!(ports.agents.pager || ports.agents.mail)}
          pager={pager}
          grouping={
            settings.data?.pagerAgentGrouping ??
            DEFAULT_SETTINGS.pagerAgentGrouping
          }
          onGroup={
            settingsSource && settings.data
              ? (pagerAgentGrouping) => patchSettings({ pagerAgentGrouping })
              : undefined
          }
          onOpen={(target) =>
            openTab((api) => {
              pager.select(target)
              openPager(api)
            })
          }
        />
      )}
      {view === 'agents' && sideBarOpen && (
        <AgentsSection
          ready={agentsReady}
          engine={engine}
          name={currentEngineName(engineList.data)}
          list={ports.agents.list}
          usage={agentUsage}
          home={local ? ports.agents.home : undefined}
          openInstruction={(path) => opener.file(undefined, path)}
          settings={settings.data}
          workspace={
            explorer && ports.files.source
              ? {
                  source: explorer,
                  repositories: repositories ?? [],
                  active: code?.worktree,
                  open: (tree, path) => opener.file(tree, path),
                }
              : undefined
          }
        />
      )}
      {view === 'source-control' && (
        <SourceControlSection
          source={ports.files.git}
          scope={scope}
          trees={gitTrees}
          active={code?.worktree}
          dirty={(tree, path) =>
            !!editor.current?.panels.some(
              (panel) =>
                panel.params?.worktree === tree &&
                panel.params.path === path &&
                guard.has(panel.id),
            )
          }
          opener={opener}
        />
      )}
      {view === 'search' && (
        <SearchSection
          search={searchText}
          replace={explorer?.replaceMatches}
          repositories={layout.visible}
          kept={{ key: scope, read: readKeptState }}
          findInFolder={findInFolder}
          onScopeApplied={() => setFindInFolder(undefined)}
          request={searchRequest}
          onRequestApplied={() => setSearchRequest(undefined)}
          dirty={(tree, path) => guard.hasDocument(documentKey(tree, path))}
          opener={filesOpener}
        />
      )}
    </>
  )
  const shownPalette = paletteSource({
    kind: palette,
    commands,
    platform,
    files: explorer &&
      listFiles && {
        source: explorer.id,
        worktrees: visibleTrees,
        list: listFiles,
        open: (worktree, path) => opener.file(worktree, path, 'preview'),
      },
    workspaces: workspaceList && {
      groups: workspaceList.groups,
      engineName: nameOfEngine,
      switchTo: (group, entry) =>
        void workspaceList
          .switchTo(group, entry)
          .catch((error: unknown) => reportError('Workspace', error)),
    },
    language: code &&
      activePanel && {
        path: code.path,
        language: code.language,
        associations,
        choose: (language) => {
          activePanel.api.updateParameters({ language })
          journal.changed()
          focusTab(activePanel)
        },
      },
  })
  const menuBar = !ports.app.menuBar && platform !== 'macos' && (
    <MenuBar
      menus={menus}
      platform={platform}
      onCommand={runCommand}
      onFileOpen={workspaceList?.refresh}
    />
  )
  const sideBarActions =
    view === 'agents'
      ? ports.agents.list &&
        agentsReady && (
          <AgentsRefresh engine={engine} local={local} usage={agentUsage} />
        )
      : view === 'search' &&
        searchText && (
          <IconButton
            icon={ListX}
            label={commandName('clear-search-results')}
            onClick={() => showSearch({ clear: true })}
          />
        )
  const sideBar = (
    <SideBar
      besideWindowButtons={windowButtons}
      menuBar={docked ? menuBar : undefined}
      focusRequest={focusRequest}
      onFocusTaken={takeFocus}
      open={sideBarOpen}
      id={sideBarId}
      title={activeView.label}
      actions={sideBarActions}
      contentFocusable={contentFocusable}
      dropZone={view === 'explorer' ? 'explorer' : undefined}
      onWidth={(width) =>
        sideBarPanel.current?.resize(
          {
            narrow: readPixelToken('--vv-sidebar-min-w', 240),
            default: readPixelToken('--vv-sidebar-w', 300),
            wide: readPixelToken('--vv-sidebar-wide-w', 420),
          }[width],
        )
      }
    >
      {sideBarContent}
    </SideBar>
  )

  const sideBarDrawer = drawer && (
    <SideBar
      focusRequest={focusRequest}
      onFocusTaken={takeFocus}
      open
      withTopStrip={false}
      id={sideBarId}
      title={activeView.label}
      actions={sideBarActions}
      contentFocusable={contentFocusable}
      dropZone={view === 'explorer' ? 'explorer' : undefined}
    >
      {sideBarContent}
    </SideBar>
  )

  // The panels open the home of the agents only on the local engine. The
  // React Compiler keeps each value while its inputs stay.
  const panelFiles = { ...ports.files, loose: looseFiles }
  const panelAgents = {
    ...ports.agents,
    usage: agentUsage,
    home: local ? ports.agents.home : undefined,
  }
  const panelState: ContextType<typeof PanelState> = {
    serverUpdate,
    appearance: settings.data,
    associations,
    hotkeys,
    terminalScreenReader: settings.data?.terminalScreenReader ?? false,
    fileLinks: fileLinks.host,
    onTerminalZoom,
    onSaveUntitled: untitled.save,
  }

  const actionsOfPage = usePageActions({
    workspaces: {
      ...ports.workspaces,
      openProject: onOpenProject,
      openRecent: onOpenRecentWorkspace,
    },
    terminals: ports.terminals,
    agents: ports.agents,
    local,
    remoteFolders,
    action,
    settingsRequest,
    pluginNotices: pluginStatus.notices,
    engine: {
      id: engine,
      name: currentEngineName(engineList.data),
      known: !engines || !!engineList.data,
    },
    viewed,
  })
  return (
    <WorkbenchProviders
      ports={{ ...ports, files: panelFiles, agents: panelAgents }}
      panelState={panelState}
      journal={workspace ? journal : undefined}
      guard={guard}
      panelNotices={panelNotices}
      tabActions={tabActions}
      editorDocuments={editorDocuments}
    >
      <TooltipProvider delay={600}>
        <EditMenu platform={platform} />
        <WorkbenchLayout
          root={root}
          platform={platform}
          inert={removing || update.installing}
          onFocus={(event) => {
            setRecording(!!event.target.closest('[data-record-key]'))
            setTextField(isTextField(event.target))
            setTerminalFocused(event.target.closest('[data-terminal]') !== null)
            setEditorFocused(event.target.closest('.cm-editor') !== null)
          }}
          onBlur={(event) => {
            setRecording(false)
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setTerminalFocused(false)
              setEditorFocused(false)
              setTextField(false)
            }
          }}
          activityBar={
            <ActivityBar
              platform={platform}
              showLogo={!windowButtons}
              activities={views.map((activity) => ({
                ...activity,
                shortcut: shortcutOf('show-' + activity.id, platform, hotkeys),
              }))}
              activeId={view}
              open={sideBarOpen}
              onSelect={(id) => selectView(id as typeof view)}
              onNavigate={(id) => showView(id as typeof view)}
              panelId={sideBarId}
              footer={
                onOpenSettings && (
                  <ActivityAction
                    platform={platform}
                    label="Settings"
                    notice={pluginStatus.summary}
                    icon={Settings}
                    shortcut={hotkeys?.settings ?? 'mod+,'}
                    onClick={action('settings')}
                  />
                )
              }
            />
          }
          drawer={sideBarDrawer}
          narrow={narrow}
          sideBarPanel={sideBarPanel}
          onSideBarOpen={setSideBarOpen}
          sideBar={sideBar}
          titleBar={
            <TitleBar
              platform={platform}
              context={context}
              windowControls={windowControls}
              besideWindowButtons={windowButtons && !docked}
              menuBar={docked ? undefined : menuBar}
            />
          }
          editorArea={
            <PagerContext value={pager}>
              <PageActions.Provider value={actionsOfPage}>
                <EditorArea
                  busy={!!ports.connection.switching}
                  components={panelComponents}
                  onReady={onEditorReady}
                  onNewTab={(group) => {
                    if (editor.current) openUntitled(editor.current, group)
                  }}
                />
              </PageActions.Provider>
            </PagerContext>
          }
          statusBar={
            <TransferStatus
              source={transferSource}
              onFailure={transferFailure}
              history={history}
              notice={notice}
              chord={chordNotice}
              start={statusBar.start.map(withStatusIcon)}
              end={statusBar.end.map(withStatusIcon)}
            />
          }
        />
        <KeyboardShortcuts
          open={shortcuts.open}
          origin={shortcuts.origin}
          onClose={() =>
            setShortcuts({
              ...shortcuts,
              open: false,
            })
          }
          onClosed={() =>
            setShortcuts((state) => (state.open ? state : { open: false }))
          }
          commands={table}
          platform={platform}
        />
        {about && (
          <AboutDialog
            open={aboutOpen.open}
            origin={aboutOpen.origin}
            onClose={() =>
              setAboutOpen({
                ...aboutOpen,
                open: false,
              })
            }
            onClosed={() =>
              setAboutOpen((state) => (state.open ? state : { open: false }))
            }
            read={about}
            notices={ports.app.notices}
            onOpenLink={ports.app.openLink}
            engine={
              ports.engines.protocol === undefined
                ? undefined
                : {
                    version: ports.engines.version,
                    protocol: ports.engines.protocol,
                  }
            }
          />
        )}
        {untitled.dialog}
        {recovery.dialog}
        {onCreateProject && (
          <NameDialog
            open={newProjectOpen}
            onOpenChange={setNewProjectOpen}
            title="New project"
            action="Create"
            onSubmit={onCreateProject}
          />
        )}
        {folderPicker && (
          <FolderPicker
            engine={nameOfEngine(folderPicker.group.engine)}
            source={folderPicker.source}
            offline={
              folderPicker.group.current && ports.connection.reconnecting
            }
            platform={platform}
            onClose={() => setFolderPicker(undefined)}
            onOpen={(path, picked) =>
              showFolder(folderPicker.group, path, picked)
            }
            onCreate={
              workspaceList?.create
                ? () => {
                    setFolderPicker(undefined)
                    setNewWorkspace({
                      group: folderPicker.group,
                      open: true,
                    })
                  }
                : undefined
            }
            onError={(error) => reportError('Workspace', error)}
          />
        )}
        <NewWorkspaceDialog
          list={workspaceList}
          request={newWorkspace}
          onOpenChange={(open) =>
            setNewWorkspace((last) => last && { ...last, open })
          }
          engineName={nameOfEngine}
          confirm={() => guard.confirmAll()}
        />
        <CommandPalette
          key={workspace?.key}
          source={shownPalette}
          onClose={() => setPalette(undefined)}
        />
      </TooltipProvider>
      <RemoveProjectDialog
        repository={removal.asked}
        onCancel={removal.cancel}
        onChoose={(repository, choice) =>
          void removal.remove(repository, choice)
        }
      />
      <CloseDialog
        request={closeRequest}
        onDone={() => setCloseRequest(undefined)}
      />
      <OutsideFileDialog
        path={fileLinks.outside.path}
        onOpen={fileLinks.outside.open}
        onCancel={fileLinks.outside.cancel}
      />
      {ports.files.drops && (
        <FileDrop
          source={ports.files.drops}
          transfers={transfers}
          context={{
            local,
            upload: !!transfers && !transfers.uploadReason,
            worktrees,
            workspace: workspace !== undefined,
            platform,
          }}
          onOpenFiles={(files, at) =>
            openTab((api) => {
              // The files open in the group under the drop.
              api.groups
                .find((group) => group.element.contains(at))
                ?.api.setActive()
              for (const { worktree, path } of files)
                openFile(api, worktree, path)
            })
          }
          onOpenFolder={onOpenPath}
          onAddFolder={onAddFolder}
          onCopied={refreshExplorer}
          onNotice={reportDrop}
        />
      )}
    </WorkbenchProviders>
  )
}

/** The paths of the worktrees of the open repositories, each one once. */
function worktreePaths(repositories?: ExplorerRepository[]) {
  return [
    ...new Set(
      repositories?.flatMap((repo) => repo.worktrees.map((tree) => tree.path)),
    ),
  ]
}

/** Runs `run` after the close guard confirms the edits of each tab. */
function afterConfirm<T extends unknown[]>(
  guard: CloseGuard,
  run: (...args: T) => void,
) {
  return (...args: T) =>
    void guard.confirmAll().then((yes) => {
      if (yes) run(...args)
    })
}
