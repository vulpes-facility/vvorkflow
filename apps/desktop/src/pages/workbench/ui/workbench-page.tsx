import { isMarkdown } from '@/shared/markdown'
import { usePluginNotices } from './settings/use-plugin-notices'
import { gotoLine, openSearchPanel } from '@codemirror/search'
import { openReplacePanel } from './editor/search-panel'
import { EditorView } from '@codemirror/view'
import { Navigation, type Location as Place } from '../model/navigation'
import { childPath, displayPath, worktreeName } from '../model/display-path'
import type {
  DockviewApi,
  DockviewReadyEvent,
  DockviewGroupPanel,
  IDockviewPanel,
  IDockviewPanelProps,
} from 'dockview-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CircleArrowUp,
  Download,
  FolderOpen,
  GitBranch,
  Laptop,
  Layers,
  ListX,
  Search,
  Server,
  Settings,
} from 'lucide-react'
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
  type ReactNode,
} from 'react'
import {
  enginesKey,
  enginesQuery,
  settingsKey,
  settingsQuery,
  type Menu,
  type PickedFolder,
  type TerminalSession,
} from '@/shared/api'
import {
  absoluteName,
  ActiveEngine,
  engineId,
  errorText,
  formatShortcut,
  readPixelToken,
  useActiveEngine,
} from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogHeader,
  EmptyState,
  ErrorMark,
  focusBeforePopups,
  IconButton,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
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
import { folderOfRow, type SaveFolder } from '../model/untitled'
import {
  closeWorkspaceTabs,
  openUntitled,
  openBrowser,
  openFile,
  openForAgent,
  openReview,
  openDropped,
  openFilesTogether,
  type OpenWay,
  showPreview,
  toggleMarkdown,
  showTab,
  stepTab,
  moveTab,
  keepTab,
  openSettings,
  openPager,
  openTerminals,
  openWelcome,
  restoreTabs,
  moveEntry,
  terminalPanelId,
  workspaceState,
  closeTabs,
  orderedGroups,
  placeTab,
  reopenTab,
  togglePin,
  canSplit,
  splitTab,
  focusGroupAt,
  stepGroup,
} from './editor-area/tabs'
import {
  resetGroupSizes,
  toggleGroupSize,
} from './editor-area/editor-group-sizes'
import { ClosedTabHistory, closedTab } from '../model/closed-tabs'
import { documentKey, EditorDocumentHub } from '../model/editor-documents'
import { EditorDocuments, type DocumentEdit } from './editor/shared-document'
import {
  AgentPorts,
  AppPorts,
  EnginePorts,
  FilePorts,
  PageActions,
  PanelState,
  SettingsPorts,
  TerminalPorts,
  WorkspacePorts,
  type WorkbenchPorts,
} from './ports'

import { ExplorerView } from './explorer/explorer-view'
import { SideBar } from './side-bar/side-bar'
import { NameDialog } from './name-dialog/name-dialog'
import { AboutDialog } from './about/about-dialog'
import { KeyboardShortcuts } from './keyboard-shortcuts/keyboard-shortcuts'
import { serverUpdateAvailable } from '../model/server-update'
import { aboutQuery } from '../model/about'
import { updateQuery } from '../model/updates'
import { baseKeys, engineKeys, inExplorer } from '../model/query-keys'
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  settingsPatch,
  type Settings as AppSettings,
  type SettingsPatch,
  type SettingsRequest,
} from '../model/settings'
import { Agents, AgentsRefresh } from './agents/agents'
import { PagerPanel } from './mail/pager-panel'
import { usePager, PagerContext } from './mail/use-pager'
import { MailView } from './mail/mail-view'
import { SourceControl } from './source-control/source-control'
import { SearchView, type SearchRequest } from './search/search-view'
import { focusContent, focusTab } from './editor-area/focus-tab'
import {
  CommandPalette,
  type PaletteSource,
} from './command-palette/command-palette'
import { recentMenu } from '../model/recent-menu'
import { menusFor, type CommandEntry } from '../model/menus'
import { mainEditor, selectedText } from './editor/main-editor'
import { showLineHistory } from './editor/line-blame'
import {
  currentEngineName,
  engineName,
  engineStatus,
  pairedDevicesNotice,
} from '../model/engines'
import {
  choiceId,
  workspaceChoices,
  workspacesFocus,
  type FolderSource,
  type WorkspaceGroup,
  type WorkspaceList,
  type WorkspacesReveal,
  type WorkspacesTarget,
} from '../model/workspace-list'
import { FolderPicker } from './workspaces/folder-picker'
import { WorkspacesView } from './workspaces/workspaces-view'
import { CloseDialog } from './editor-area/close-dialog'
import { StatusBar, type StatusItem } from './status-bar/status-bar'
import {
  firstNotice,
  NoticeHistory,
  PanelNotices,
  PanelNoticesContext,
  type Notice,
  type NoticeSource,
} from '../model/notices'
import { MenuBar } from './title-bar/menu-bar'
import { TitleBar } from './title-bar/title-bar'
import { useLayout, pendingFocusRequest } from '../model/layout'
import {
  CloseGuard,
  CloseGuardContext,
  type CloseRequest,
} from '../model/close-guard'
import { languageChoices, languageOf } from '../model/languages'
import { isTextFile } from '../model/documents'
import { localKey, hasModal } from '../model/command-input'
import { LiveDocuments, TabActions, tabFile } from '../model/tab-actions'
import type { RowOpen } from '../model/row-open'
import {
  directoryQuery,
  entryOfNodeId,
  worktreeOfNode,
  type ExplorerRepository,
} from '../model/explorer'
import type { TerminalFileHost } from '../model/terminal-files'
import {
  endTerminals,
  terminalWorktree,
  worktreeOf,
} from '../model/terminal-owner'
import { agentActionMessage } from '../model/ide-actions'
import { ChangesContext, useReadAfterChanges } from '../model/changes'
import { useWorkbenchCommands } from '../model/use-workbench-commands'
import { useFocusRescue } from '../model/use-focus-rescue'
import { useNarrowWindow } from '../model/use-narrow-window'
import { useRegionShortcuts } from '../model/use-region-shortcuts'
import { useTabMenuKeys } from '../model/use-tab-menu-keys'
import {
  bindings,
  commandName,
  shortcutOf,
  type CommandId,
} from '../model/shortcuts'
import { views } from '../model/views'
import { JournalContext, WorkspaceJournal } from '../model/workspace-journal'
import {
  looseTabOf,
  parseTabs,
  tabOf,
  type WorkspaceTabs,
} from '../model/workspace-tabs'
import { OutsideFileDialog } from './file/outside-file-dialog'
import type { Reveal } from './editor/reveal'
import type { TerminalZoom } from './terminal/terminal-view'
import { windowZoomLabel, zoomEvent, zoomWindow } from '../model/zoom'
import { terminalFindEvent } from '../model/terminal-find'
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
  const [history] = useState(() => new NoticeHistory())
  const [backupError, setBackupError] = useState<Notice>()
  const [actionError, setActionError] = useState<Notice>()
  const reportError = useCallback(
    (source: NoticeSource, reason: unknown) => {
      setActionError(
        history.add({
          source,
          message: errorText(reason),
          level: 'action',
          dismiss: () => setActionError(undefined),
        }),
      )
    },
    [history],
  )
  // The result of the last drop of files from the system.
  const [dropNotice, setDropNotice] = useState<Notice>()
  const reportDrop = useCallback(
    (notice?: Notice) => {
      setDropNotice(notice && history.add(notice))
    },
    [history],
  )
  // The last action of an agent, until the user shows or dismisses its tab.
  const [agentNotice, setAgentNotice] = useState<Notice & { panel: string }>()
  const [tabAsked, setTabAsked] = useState<{ panel: string }>()
  const [panelNotices] = useState(() => new PanelNotices(history))
  useLayoutEffect(() => {
    journal.onFailure((problem) => {
      if (problem === undefined) return setBackupError(undefined)
      setBackupError(
        history.add({
          source: 'Workspace',
          message: `Workspace backup failed. ${problem}`,
          level: 'edits',
          retry: () => void journal.flush(),
          dismiss: () => setBackupError(undefined),
        }),
      )
    })
    guard.configure(workspace ? journal.flush : undefined, (error) =>
      reportError('Workspace', error),
    )
  }, [journal, guard, workspace, history, reportError])
  // The ids of the panels of the editor area.
  const [tabIds, setTabIds] = useState<ReadonlySet<string>>(new Set())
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
  // The Settings tab, when the page has the settings; else the open handler
  // of the settings ports.
  const settings = useQuery({
    ...settingsQuery(() => ports.settings.source!.read()),
    enabled: ports.settings.source !== undefined,
  })
  // A request opens the tab in an effect, which reaches the editor area.
  const {
    editorFontFamily,
    editorFontSize,
    editorLineHeight,
    terminalFontFamily,
    terminalFontSize,
    terminalLineHeight,
  } = settings.data ?? {}
  useLayoutEffect(() => {
    const style = document.documentElement.style
    const values = {
      '--vv-editor-font-family':
        editorFontFamily && editorFontFamily + ', var(--vv-font-mono)',
      '--vv-terminal-font-family':
        terminalFontFamily && terminalFontFamily + ', var(--vv-font-mono)',
      '--vv-editor-font-size': editorFontSize && editorFontSize + 'px',
      '--vv-terminal-font-size': terminalFontSize && terminalFontSize + 'px',
      '--vv-editor-line-height': editorLineHeight,
      '--vv-terminal-line-height': terminalLineHeight,
    }
    for (const [token, value] of Object.entries(values)) {
      if (value != null && value !== '') style.setProperty(token, String(value))
    }
    return () => {
      for (const token of Object.keys(values)) style.removeProperty(token)
    }
  }, [
    editorFontFamily,
    editorFontSize,
    editorLineHeight,
    terminalFontFamily,
    terminalFontSize,
    terminalLineHeight,
  ])
  const [settingsAsked, setSettingsAsked] = useState<SettingsRequest>()
  const [browserAsked, setBrowserAsked] = useState(0)
  const [untitledAsked, setUntitledAsked] = useState(0)
  const [terminalAsked, setTerminalAsked] = useState<{
    session: TerminalSession
  }>()
  const onOpenSettings =
    ports.settings.open ??
    (ports.settings.source ? () => setSettingsAsked({}) : undefined)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [shortcuts, setShortcuts] = useState<{
    open: boolean
    origin?: HTMLElement
  }>({ open: false })
  // The About dialog, and the element that gets the focus back after it
  // closes, which it keeps until its next opening.
  const [aboutOpen, setAboutOpen] = useState<{
    open: boolean
    origin?: HTMLElement
  }>({ open: false })
  const engines = ports.engines.source
  const queryCache = useQueryClient()
  useEffect(
    () =>
      ports.settings.source?.subscribe?.(
        () => void queryCache.invalidateQueries({ queryKey: settingsKey }),
      ),
    [ports.settings.source, queryCache],
  )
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
  useEffect(
    () =>
      engines?.access?.subscribe?.(() => {
        void queryCache.invalidateQueries({ queryKey: enginesKey })
        void queryCache.invalidateQueries({ queryKey: baseKeys.localAccess })
      }),
    [engines, queryCache],
  )
  const engineList = useQuery({
    ...enginesQuery(() => engines!.list()),
    enabled: engines !== undefined,
  })
  // Wait for the engine list before offering actions on this computer.
  const local = !engines || engineList.data?.current === null
  // Only a window of the local engine opens a file outside the worktrees in
  // a tab (docs/architecture/files.md, "Files outside the worktrees").
  const looseFiles = local ? ports.files.loose : undefined
  const latestLooseFiles = useRef(looseFiles)
  useLayoutEffect(() => {
    latestLooseFiles.current = looseFiles
  })
  const engine = useActiveEngine()
  const pluginStatus = usePluginNotices(
    engine,
    local ? ports.agents.home : undefined,
    ports.agents.mail,
    workspace?.key,
  )
  const agentUsage = ports.agents.usage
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
  const remote = engineList.data?.current
  const app = useQuery({
    ...aboutQuery(about),
    enabled: !!remote && !!about && !!ports.engines.release,
  })
  const serverUpdate =
    !ports.connection.reconnecting &&
    !engineList.isError &&
    serverUpdateAvailable(remote, ports.engines.release, app.data?.version)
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
  const nameOfEngine = useCallback(
    (id: string | null) => engineName(engineList.data, id),
    [engineList.data],
  )
  const workspaceItem: StatusItem[] = workspaceList
    ? [
        {
          id: 'workspace',
          label: ports.app.context?.project ?? 'No workspace',
          icon: Layers,
          description: commandName('reveal-workspace'),
          onClick: () => runCommand('reveal-workspace'),
        },
      ]
    : []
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
  const { updates } = ports.app
  const update = useQuery(updateQuery(updates))
  const [installing, setInstalling] = useState(false)
  const [updateProblem, setUpdateProblem] = useState<string>()
  const editor = useRef<DockviewApi | undefined>(undefined)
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
  const worktrees = worktreePaths(repositories)
  const listFiles =
    ports.files.source && worktrees.length
      ? ports.files.explorer?.searchFiles
      : undefined
  // The parameters of the active tab, as they were when it became active or
  // when its view or language changed.
  const [active, setActive] = useState<{
    panel: IDockviewPanel
    dock: DockviewApi
    kind?: string
    params?: IDockviewPanel['params']
  }>()
  // The place of the last tab or Explorer row that the user chose: New
  // terminal and the external terminal start in its worktree.
  const [chosen, setChosen] = useState<{
    worktree?: string
    session?: string
  }>()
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
  const settingsSource = ports.settings.source
  // The window sends only what it changes, which the app core applies to
  // the settings of now (docs/architecture/workbench.md, "Settings", rule 2).
  const patchSettings = useCallback(
    (patch: SettingsPatch) => {
      const current = queryCache.getQueryData<AppSettings>(settingsKey)
      if (!settingsSource || !current) return
      const next = applySettingsPatch(current, patch)
      const change = settingsPatch(current, next)
      if (Object.keys(change).length === 0) return
      queryCache.setQueryData(settingsKey, next)
      // The settings source keeps the order of the writes of the window.
      void settingsSource.write(change).catch((error: unknown) => {
        reportError('Window', error)
        void queryCache.invalidateQueries({ queryKey: settingsKey })
      })
    },
    [queryCache, reportError, settingsSource],
  )
  const zoomWindows = useCallback(
    (step: ZoomStep) => {
      const current = queryCache.getQueryData<AppSettings>(settingsKey)
      if (current)
        patchSettings({
          windowZoom: zoomWindow(current.windowZoom ?? 0, step) || null,
        })
    },
    [patchSettings, queryCache],
  )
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
  // The commands of the window, with the names and the shortcuts that the
  // menus and the palette show; the palette lists those with a handler.
  // The name and the key of each command come from the one table of the
  // commands; a command of a profile or of a terminal has a name of its own.
  const entry = (
    id: string,
    name: string,
    run: (() => void) | undefined,
  ): CommandEntry[] => [
    { id, name, run, shortcut: shortcutOf(id, platform, hotkeys) },
  ]
  const command = (id: CommandId, run: (() => void) | undefined) =>
    entry(id, commandName(id), run)
  const activePanel = active?.panel
  const dock = active?.dock
  const [split, setSplit] = useState(false)
  const activeFile = tabFile(active?.params)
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
  }, [guard, journal, closedTabs])
  // Changing the view of a panel leaves the active panel itself unchanged.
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
  const activeId = activePanel?.id
  // The session of the active tab, when it is a terminal.
  const activeTerminal = terminals?.find(
    (session) => terminalPanelId(session.id) === activeId,
  )
  // The engine item names the release of the engine that runs the terminal
  // of the active tab, when an earlier engine runs it
  // (docs/architecture/workbench.md, "Workspaces view", rule 11).
  const engineItem: StatusItem[] = engines
    ? [
        {
          id: 'engine',
          ...engineStatus(
            currentEngineName(engineList.data),
            ports.engines.version,
            activeTerminal?.engineVersion,
            serverUpdate,
          ),
          icon: serverUpdate ? CircleArrowUp : remote ? Server : Laptop,
          onClick: () => runCommand('reveal-engine'),
        },
      ]
    : []
  const activeUnsaved = useSyncExternalStore(guard.subscribe, () =>
    activeId === undefined ? false : guard.has(activeId),
  )
  // One notice at a time in the status bar, by the rule of `firstNotice`:
  // the notices of a panel show only while it is the active one.
  const activeNotices = useSyncExternalStore(panelNotices.subscribe, () =>
    panelNotices.get(activeId),
  )
  const states: Notice[] = []
  if (ports.connection.baseProblem)
    states.push({
      source: 'Engine',
      message: ports.connection.baseProblem,
      level: 'state',
    })
  if (ports.connection.reconnecting)
    states.push({
      source: 'Engine',
      message: 'Reconnecting…',
      tone: 'info',
      level: 'state',
    })
  // A refused connection gets no more probes: the notice tells why, and
  // Retry probes again.
  if (ports.connection.refused)
    states.push({
      source: 'Engine',
      message: ports.connection.refused.message,
      level: 'state',
      retry: ports.connection.refused.retry,
    })
  const offline = workspaceList?.groups.find(
    (group) => group.retained && group.error,
  )
  if (offline?.error && view === 'workspaces' && sideBarOpen)
    states.push({
      source: 'Workspace',
      message: nameOfEngine(offline.engine) + ' · ' + offline.error,
      level: 'state',
      retry: workspaceList?.refresh,
    })
  const pairedNotice = pairedDevicesNotice(engineList.data)
  if (pairedNotice) states.push(pairedNotice)
  if (ports.connection.syncProblem)
    states.push({
      source: 'Workspace',
      ...ports.connection.syncProblem,
      level: 'state',
    })
  if (ports.connection.terminalProblem)
    states.push({
      source: 'Terminal',
      message: ports.connection.terminalProblem,
      level: 'state',
    })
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
    actionError,
    dropNotice,
    agentNotice,
    ...states,
  ])
  const closeWindow = windowControls?.close
  const file = tabOf(active?.params)
  // A tab of a file outside the worktrees, which no workspace keeps, takes
  // the commands of the editor as a file of a worktree does.
  const looseTab = looseTabOf(active?.params)
  const shownFile =
    file && (file.kind === 'file' || file.kind === 'preview') ? file : looseTab
  const markdown =
    shownFile && isMarkdown(shownFile.path) ? shownFile : undefined
  const togglePreview =
    markdown && active
      ? () => toggleMarkdown(active.dock, active.panel, guard)
      : undefined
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
  }, [guard, previewTabs, tabIds])
  const code =
    file &&
    (file.kind === 'diff' || (file.kind === 'file' && isTextFile(file.path)))
      ? file
      : looseTab?.kind === 'file' && isTextFile(looseTab.path)
        ? looseTab
        : undefined
  const chooseMode = code ? () => setPalette('language') : undefined
  const navigation = useMemo(
    () => new Navigation(workspace?.key),
    [workspace?.key],
  )
  const instruction = active?.kind === 'file' && !file && !looseTab
  const textFile =
    (code?.kind === 'file' || instruction || active?.kind === 'untitled') &&
    activePanel
  // An editor command acts on the main editor of the active tab, as its key
  // in that editor does: in a diff, on the editable side.
  const inEditor = (run: (view: EditorView) => unknown) => () => {
    const view = activePanel && mainEditor(activePanel.view.content.element)
    if (view) run(view)
  }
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
        if (editor.current) openReview(editor.current, tree, path, comparison)
      },
      copyPath,
      revealInExplorer,
      revealInOs,
      openChanges: canDiff
        ? (worktree: string, path: string) => {
            if (editor.current)
              openFile(editor.current, worktree, path, { kind: 'diff' })
          }
        : undefined,
      documents,
      navigation,
      openPreview: (worktree: string, path: string, split?: boolean) => {
        if (editor.current) showPreview(editor.current, worktree, path, split)
      },
    }),
    [canDiff, documents, navigation, copyPath, revealInExplorer, revealInOs],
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
    locate: explorer?.locateEntry,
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
  const searchText = hasTree ? explorer?.searchText : undefined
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
  const table: CommandEntry[] = [
    ...recent.choices.map(({ id, name, group, entry }) => ({
      id,
      name,
      menuOnly: true,
      run:
        entry.window === 'this'
          ? undefined
          : () => {
              workspaceList?.requestRow?.(group.engine)
              void workspaceList
                ?.switchTo(group, entry)
                .catch((error: unknown) => reportError('Workspace', error))
            },
    })),
    ...command('go-to-line', textFile ? inEditor(gotoLine) : undefined),
    ...command(
      'go-back',
      active
        ? () =>
            navigateTo(
              active.dock,
              navigation.back(
                worktrees,
                file?.kind === 'file' ? file : undefined,
              ),
            )
        : undefined,
    ),
    ...command(
      'go-forward',
      active
        ? () => navigateTo(active.dock, navigation.forward(worktrees))
        : undefined,
    ),
    ...command(
      'line-history',
      textFile ? inEditor(showLineHistory) : undefined,
    ),
    ...command('language-mode', chooseMode),
    ...command('markdown-preview', togglePreview),
    ...command(
      'markdown-split',
      markdown?.kind === 'file'
        ? () => {
            if (active?.dock)
              showPreview(
                active?.dock,
                markdown.worktree,
                markdown.path,
                true,
                looseTab?.loose,
              )
          }
        : undefined,
    ),
    ...command('quick-open', listFiles && (() => setPalette('files'))),
    ...command(
      'new-window',
      windowControls
        ? () => {
            void windowControls
              .newWindow()
              .catch((error: unknown) => reportError('Window', error))
          }
        : undefined,
    ),
    ...command('new-project', onNewProject),
    ...command('new-text-file', () => setUntitledAsked((count) => count + 1)),
    ...command(
      'open-folder',
      remoteGroup
        ? workspaceList?.folderSource && (() => pickFolderOf(remoteGroup))
        : local
          ? onOpenFolder
          : undefined,
    ),
    // A workspace file is a file of this computer, of the local engine.
    ...command('open-workspace', local ? onOpenWorkspace : undefined),
    ...command(
      'switch-workspace',
      workspaceList &&
        (() => {
          workspaceList.refresh()
          setPalette('workspaces')
        }),
    ),
    ...command('add-project', ports.workspaces.addProject),
    ...command(
      'new-terminal',
      ports.terminals.open && (() => ports.terminals.open?.(viewed)),
    ),
    ...((ports.terminals.profiles?.length ?? 0) > 1
      ? (ports.terminals.profiles ?? []).flatMap((profile) =>
          entry(
            `new-terminal-${profile}`,
            `New terminal: ${profile}`,
            ports.terminals.openWith &&
              (() => ports.terminals.openWith?.(profile, viewed)),
          ),
        )
      : []),
    ...(terminals ?? [])
      .filter((session) => !tabIds.has(terminalPanelId(session.id)))
      .flatMap((session) =>
        entry(
          `show-terminal-${session.id}`,
          `Show terminal: ${session.title}`,
          () => setTerminalAsked({ session }),
        ),
      ),
    ...views.flatMap(({ id }) =>
      command(`show-${id}`, () =>
        id === 'search' ? showSearch({}) : focusView(id),
      ),
    ),
    ...command(
      'reveal-workspace',
      workspaceList && (() => revealWorkspaces('workspace')),
    ),
    ...command('reveal-engine', engines && (() => revealWorkspaces('engine'))),
    ...command(
      'replace-in-files',
      searchText && explorer?.replaceMatches
        ? () => showSearch({ replace: true })
        : undefined,
    ),
    ...command(
      'clear-search-results',
      searchText ? () => showSearch({ clear: true }) : undefined,
    ),
    ...command('toggle-side-bar', toggleSideBar),
    ...command(
      'engines',
      engines &&
        ports.settings.source &&
        (() => setSettingsAsked({ category: 'engine' })),
    ),
    ...command(
      'new-browser-tab',
      ports.app.browser && (() => setBrowserAsked((count) => count + 1)),
    ),
    ...command(
      'open-external-terminal',
      openExternalTerminal && (() => openExternalTerminal(viewed)),
    ),
    ...command('settings', onOpenSettings),
    ...command('keyboard-shortcuts', () =>
      setShortcuts({ open: true, origin: focusBeforePopups() }),
    ),
    ...command('check-for-updates', updates && (() => void update.refetch())),
    // On macOS the app menu keeps the About panel of the system; the
    // command adds the engine and Copy.
    ...command('about', openAbout),
    ...command(
      'save',
      activeUnsaved && activeId !== undefined
        ? () => void guard.save(activeId)
        : undefined,
    ),
    ...command('close-tab', activePanel && (() => guard.close([activePanel]))),
    ...command('next-tab', activePanel && (() => stepTab(activePanel, 1))),
    ...command('previous-tab', activePanel && (() => stepTab(activePanel, -1))),
    ...command(
      'keep-tab-open',
      activePanel?.params?.preview ? () => keepTab(activePanel) : undefined,
    ),
    ...command('toggle-pin-tab', activePanel && (() => togglePin(activePanel))),
    ...command(
      'close-other-tabs',
      activePanel && (() => closeTabs('others', activePanel, guard)),
    ),
    ...command(
      'close-tabs-to-right',
      activePanel && (() => closeTabs('right', activePanel, guard)),
    ),
    ...command(
      'close-saved-tabs',
      activePanel && (() => closeTabs('saved', activePanel, guard)),
    ),
    ...command(
      'close-all-tabs',
      activePanel && (() => closeTabs('all', activePanel, guard)),
    ),
    ...command(
      'reopen-closed-tab',
      closedCount ? () => setReopenAsked((count) => count + 1) : undefined,
    ),
    ...command(
      'copy-path',
      activeFile &&
        (() => copyPath(activeFile.worktree, activeFile.path, false)),
    ),
    ...command(
      'copy-relative-path',
      activeFile?.worktree !== undefined
        ? () => copyPath(activeFile.worktree, activeFile.path, true)
        : undefined,
    ),
    ...command(
      'reveal-in-explorer',
      activeFile?.worktree !== undefined
        ? () => revealInExplorer(activeFile.worktree!, activeFile.path)
        : undefined,
    ),
    ...command(
      'reveal-in-os',
      activeFile?.worktree !== undefined && revealInOs
        ? () => revealInOs?.(activeFile.worktree!, activeFile.path)
        : undefined,
    ),
    ...command(
      'move-tab-left',
      activePanel && (() => moveTab(activePanel, -1)),
    ),
    ...command(
      'move-tab-right',
      activePanel && (() => moveTab(activePanel, 1)),
    ),
    ...(['right', 'down', 'left', 'up'] as const).flatMap((side) =>
      command(
        `split-editor-${side}`,
        dock && activePanel && canSplit(activePanel)
          ? () => {
              splitTab(dock, activePanel, side, journal.editor(activePanel.id))
              // A moved tab gives its content the focus in the event of the
              // key, as Move tab does; a new pane has it already.
              focusContent(activePanel)
            }
          : undefined,
      ),
    ),
    ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).flatMap((number) =>
      command(
        `focus-group-${number}`,
        dock && (() => focusGroupAt(dock, number)),
      ),
    ),
    ...command('focus-next-group', dock && (() => stepGroup(dock, 1))),
    ...command('focus-previous-group', dock && (() => stepGroup(dock, -1))),
    ...command(
      'reset-editor-group-sizes',
      dock && split ? () => resetGroupSizes(dock) : undefined,
    ),
    ...command(
      'toggle-editor-group-size',
      dock && activePanel && split
        ? () => toggleGroupSize(dock, activePanel.group)
        : undefined,
    ),
    ...(platform === 'macos'
      ? command('close-window', closeWindow)
      : command('exit', windowControls?.quit)),
    // Find in a terminal tab opens the find of its terminal
    // (docs/architecture/terminals.md, "Find").
    ...command(
      'find',
      code || instruction
        ? inEditor(openSearchPanel)
        : active?.kind === 'terminal' && activePanel
          ? () => findInTerminal(activePanel)
          : undefined,
    ),
    ...command('terminal-clear', activeTerminal?.clear),
    ...command('replace', code ? inEditor(openReplacePanel) : undefined),
    ...command(
      'toggle-word-wrap',
      (code || instruction || file?.kind === 'review') && activePanel
        ? inEditor((view) =>
            activePanel.api.updateParameters({ wordWrap: !view.lineWrapping }),
          )
        : undefined,
    ),
    ...command('command-palette', () => setPalette('commands')),
    // A zoom command zooms the terminal with the focus when it runs, and
    // else the windows (docs/architecture/workbench.md, "Zoom").
    ...command('zoom-in', () => zoom(1)),
    ...command('zoom-out', () => zoom(-1)),
    ...command('zoom-reset', () => zoom(0)),
  ]

  const [removing, setRemoving] = useState(false)
  const [editorFocused, setEditorFocused] = useState(false)
  const [recording, setRecording] = useState(false)
  const { commands, runCommand, runMenuCommand, action, waiting } =
    useWorkbenchCommands(
      platform,
      table,
      removing || installing,
      activePanel,
      workspace?.key,
      hotkeys,
    )
  // macOS processes menu accelerators before the web view gets the key, so
  // a key of the editor is an accelerator only while a code editor has the
  // focus: elsewhere Option+Z makes text.
  const menus = menusFor(
    platform,
    platform !== 'macos'
      ? table
      : table.map((entry) =>
          recording ||
          // A menu of the system shows no chord.
          entry.shortcut?.includes(' ') ||
          (terminalFocused && entry.shortcut?.startsWith('ctrl+')) ||
          (!terminalFocused && bindings[entry.id]?.terminal) ||
          (!editorFocused && bindings[entry.id]?.editor)
            ? { ...entry, shortcut: undefined }
            : entry,
        ),
    { 'open-recent': recent.items },
  )
  // The menus change only when their text does, so each focus of the window
  // shows the same menus again with no new parse.
  const menusKey = JSON.stringify(menus)
  const menuBarSource = ports.app.menuBar
  useEffect(() => {
    if (!menuBarSource) return
    const shownMenus = JSON.parse(menusKey) as Menu[]
    const update = () => menuBarSource.set(shownMenus)
    update()
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [menuBarSource, menusKey])
  useEffect(
    () => menuBarSource?.subscribe(runMenuCommand),
    [menuBarSource, runMenuCommand],
  )
  // The first press of a chord waits for the second one, as in VS Code.
  const chordNotice: Notice | undefined =
    waiting === undefined
      ? undefined
      : {
          source: 'Window',
          message: `${formatShortcut(waiting, platform)} was pressed. Press the second key of the shortcut, or Escape.`,
          tone: 'info',
          level: 'action',
        }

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

  useEffect(() => {
    if (settingsAsked && editor.current) openSettings(editor.current)
  }, [settingsAsked])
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
            action: { label: 'Show', run: () => setTabAsked({ panel }) },
            dismiss: () => setAgentNotice(undefined),
          }),
        )
      }),
    [agentActions, history],
  )
  useEffect(() => {
    if (!ports.terminals.requested) return
    const panel = editor.current?.getPanel(
      terminalPanelId(ports.terminals.requested),
    )
    if (panel) focusTab(panel)
  }, [ports.terminals.requested])
  const getEditor = useCallback(() => editor.current, [])
  const terminalZoom = activePanel && terminalZooms[activePanel.id]
  const zoomItems: StatusItem[] = [
    ...(windowZoom
      ? [
          {
            id: 'window-zoom',
            label: windowZoomLabel(windowZoom),
            description: `Window zoom. ${commandName('zoom-reset')}`,
            onClick: () => zoomWindows(0),
          },
        ]
      : []),
    ...(terminalZoom
      ? [
          {
            id: 'terminal-zoom',
            label: `${terminalZoom.fontSize}px`,
            description: `Terminal font size. ${commandName('zoom-reset')}`,
            onClick: terminalZoom.reset,
          },
        ]
      : []),
  ]
  const updateItem: StatusItem[] = update.data
    ? [
        {
          id: 'update',
          label: updateProblem ? 'Update failed' : `Update to ${update.data}`,
          icon: Download,
          description: updateProblem ?? 'Install it, and start the app again',
          onClick: () => {
            setUpdateProblem(undefined)
            setInstalling(true)
            void guard
              .confirmAll()
              .then((confirmed) => (confirmed ? updates?.install() : undefined))
              .finally(() => setInstalling(false))
              .catch((thrown: unknown) => setUpdateProblem(errorText(thrown)))
          },
        },
      ]
    : []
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
  // The tabs of the current workspace: they come back from its state when
  // it becomes current, and each change of them goes to the engine, at most
  // once a second (docs/architecture.md, "Workspaces", "Tabs").
  const pager = usePager(
    ports.agents.mail,
    engine,
    currentEngineName(engineList.data),
    workspace?.key,
    sideBarOpen && view === 'mail',
    tabIds.has('pager'),
  )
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
      setAgentNotice(undefined)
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
  const onEditorReady = useCallback(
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
      const panels = () => setTabIds(new Set(api.panels.map(({ id }) => id)))
      panels()
      // The same dock can gain or lose a group without changing its active tab.
      const groups = () => setSplit(api.groups.length > 1)
      groups()
      api.onDidLayoutChange(groups)
      const activate = () => {
        const panel = api.activePanel
        setPalette((current) => (current === 'language' ? undefined : current))
        // The user sees the tab of the last action of an agent.
        setAgentNotice((notice) =>
          notice && notice.panel === panel?.id ? undefined : notice,
        )
        if (panel && tabOf(panel.params)) {
          lastTabs.set(panel.group, panel.id)
          journal.changed()
        }
        const { worktree, sessionId } = (panel?.params ?? {}) as {
          worktree?: string
          sessionId?: string
        }
        if (worktree || sessionId) setChosen({ worktree, session: sessionId })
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
      api.onDidRemovePanel(({ id }) =>
        setAgentNotice((notice) => (notice?.panel === id ? undefined : notice)),
      )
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
    [showWorkspace, openNewTerminals, journal, lastTabs, setPalette],
  )
  useLayoutEffect(() => {
    latestTerminals.current = terminals
    latestWorkspace.current = workspace
    const api = editor.current
    if (!api) return
    showWorkspace(api)
    openNewTerminals(api)
  }, [terminals, workspace, showWorkspace, openNewTerminals])

  const scope = JSON.stringify([
    workspace?.key,
    ...(repositories ?? []).flatMap((repo) =>
      repo.worktrees.map((tree) => tree.path),
    ),
  ])
  const initialState = useMemo(
    () => parseTabs(workspace?.state),
    [workspace?.state],
  )
  const readKeptState = () => journal.side(workspace?.key) ?? initialState
  const [removal, setRemoval] = useState<ExplorerRepository>()
  async function remove(
    repository: ExplorerRepository,
    choice?: 'keep' | 'end',
  ) {
    const api = editor.current
    if (!api) return
    const paths = new Set(repository.worktrees.map((tree) => tree.path))
    const related = (terminals ?? []).filter(
      (t) => t.folder && paths.has(t.folder),
    )
    if (related.length && !choice) {
      setRemoval(repository)
      return
    }
    setRemoval(undefined)
    const files = api.panels.filter((panel) =>
      paths.has(panel.params?.worktree),
    )
    if (!(await guard.confirmEdits(new Set(files.map((panel) => panel.id)))))
      return
    const detach = async () => {
      const detached = new Set(journal.detached)
      for (const session of related) detached.add(session.id)
      if (
        (await ports.workspaces.removeProject?.(repository, [...detached])) ===
        false
      )
        return
      journal.detach(detached)
      if (journal.expanded)
        journal.expand(
          journal.expanded.filter((id) => !paths.has(id.split('\0')[1] ?? '')),
        )
      for (const panel of files) guard.release(panel, 'project-removed')
      for (const session of related)
        guard.release(
          api.getPanel(terminalPanelId(session.id)),
          'project-removed',
        )
      await journal.flush()
      if (choice === 'end' && ports.terminals.kill)
        await endTerminals(
          related.map((session) => session.id),
          ports.terminals.kill,
        )
    }
    setRemoving(true)
    await detach()
      .catch((error: unknown) => reportError('Workspace', error))
      .finally(() => setRemoving(false))
  }
  const activeView =
    views.find((candidate) => candidate.id === view) ?? views[0]
  const gitTrees = (repositories ?? []).flatMap((repo) =>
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
  // A file outside the open worktrees that a terminal link names: its tab
  // shows when it is open, and else the question asks with the full path of
  // the file. Nothing keeps the answer, so each new file asks again.
  const [outside, setOutside] = useState<{
    token: string
    path: string
    reveal?: Reveal
  }>()
  const openOutside = (token: string, line?: number, column?: number) => {
    if (!looseFiles) return
    void looseFiles
      .resolve(token)
      .then((resolved) => {
        const path = displayPath(resolved)
        const reveal: Reveal | undefined =
          line === undefined
            ? undefined
            : {
                line,
                column: Math.max((column ?? 1) - 1, 0),
                length: 0,
                at: Date.now(),
              }
        const kept = editor.current?.panels
          .map((panel) => looseTabOf(panel.params))
          .find((tab) => tab?.path === path)
        if (kept)
          openTab((api) =>
            openFile(api, undefined, path, { loose: kept.loose, reveal }),
          )
        else setOutside({ token, path, reveal })
      })
      .catch((error: unknown) => reportError('Files', error))
  }
  const openAsked = () => {
    const asked = outside
    setOutside(undefined)
    if (!asked || !looseFiles) return
    void looseFiles
      .open(asked.token)
      .then(() =>
        openTab((api) =>
          openFile(api, undefined, asked.path, {
            loose: asked.token,
            reveal: asked.reveal,
          }),
        ),
      )
      .catch((error: unknown) => reportError('Files', error))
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
  function openAgentFile(tree: string | undefined, path: string) {
    openTab((api) => openFile(api, tree, path))
  }
  /**
   * Opens a file as the user asked: in the preview tab of the active group
   * for a single click, a match of the search or Quick Open (`preview`),
   * while the setting is on, and else in a normal tab.
   */
  /** The way of an open of a row of a side bar view, after the setting. */
  function wayOf(open: RowOpen): OpenWay {
    if (open === 'side') return { side: true }
    return open === 'preview' && previewTabs ? { preview: true, guard } : {}
  }
  function openFileTab(
    api: DockviewApi,
    worktree: string,
    path: string,
    { open, reveal }: { open: RowOpen; reveal?: Reveal },
  ) {
    openFile(api, worktree, path, { reveal, ...wayOf(open) })
  }
  // The files that the programs of the terminals name, on the engine of the
  // workspace (docs/architecture/terminals.md, "Links").
  const [findInFolder, setFindInFolder] = useState<{
    root: string
    folder: string
    at: number
  }>()
  const terminalFiles: TerminalFileHost | undefined =
    explorer && ports.files.source
      ? {
          worktrees,
          locate: explorer.locateEntry,
          // The Explorer's reads of the folders, which a change reads again.
          listDirectory: (worktree, path) =>
            queryCache.fetchQuery({
              ...directoryQuery(
                engine,
                explorer,
                ports.files.changes,
                worktree,
                path,
              ),
              staleTime: Infinity,
            }),
          openFile: (worktree, path, line, column) =>
            openTab((api) =>
              openFile(api, worktree, path, {
                reveal:
                  line === undefined
                    ? undefined
                    : {
                        line,
                        column: Math.max((column ?? 1) - 1, 0),
                        length: 0,
                        at: Date.now(),
                      },
              }),
            ),
          showFolder: (worktree, path) => {
            setChosen({ worktree })
            showView('explorer')
            setRevealed({ worktree, path, at: Date.now() })
          },
          refuse: (message) => reportError('Terminal', message),
          defaultAppExtensions: settings.data?.terminalDefaultAppExtensions,
          apps: ports.files.externalApps,
          // A link of another computer opens a checked copy of its file.
          external:
            ports.files.openExternal &&
            ((target, action) =>
              void ports.files
                .openExternal?.(target, action)
                .catch((error: unknown) => reportError('Files', error))),
          remote: !local,
          classify: ports.files.remoteClass,
          openLoose: looseFiles && openOutside,
          platform,
        }
      : undefined
  // The Agents view needs the settings and, with engines, the current engine.
  const agentsReady =
    !!ports.settings.source &&
    !!settings.data &&
    (!engines || !!engineList.data)
  const sideBarContent = (
    <>
      {view === 'explorer' && projectErrors.length > 0 && (
        <ul aria-label="Projects that did not open" className="py-1">
          {projectErrors.map(({ project, message }) => {
            const name = absoluteName(project)
            return (
              <li
                key={project}
                className="flex min-h-6 items-center gap-1 px-3 text-ui text-muted-foreground"
              >
                <span className="min-w-0 truncate" title={displayPath(project)}>
                  {name}
                </span>
                <ErrorMark label={`${name} did not open`} message={message} />
              </li>
            )
          })}
        </ul>
      )}
      {view === 'explorer' &&
        (explorer && hasTree ? (
          <KeptSideState key={workspace?.key} read={readKeptState}>
            {(kept) => (
              <ExplorerView
                label="Explorer"
                platform={platform}
                externalEntryApps={local ? ports.files.externalApps : undefined}
                onOpenExternalEntry={
                  local ? ports.files.openExternal : undefined
                }
                repositories={repositories ?? []}
                source={explorer}
                onFindInFolder={
                  searchText &&
                  ((root, folder) => {
                    setFindInFolder({ root, folder, at: Date.now() })
                    showView('search')
                  })
                }
                onMove={async (tree, from, to) => {
                  const api = editor.current
                  if (!api || !explorer.renameEntry)
                    throw new Error('The workspace closed.')
                  await moveEntry(
                    api,
                    guard,
                    tree,
                    from,
                    to,
                    explorer.renameEntry,
                  )
                  navigation.move(tree, from, to)
                  closedTabs.move(tree, from, to)
                }}
                defaultExpanded={ports.files.expandedPaths ?? kept?.expanded}
                onRemoveRepository={
                  ports.workspaces.removeProject &&
                  ((repository) => void remove(repository))
                }
                onOpenInTerminal={openExternalTerminal}
                reveal={revealed}
                onRevealed={() => setRevealed(undefined)}
                onSelect={(id, kind) => {
                  const worktree = worktreeOfNode(id, repositories ?? [])
                  setChosen({ worktree })
                  if (worktree)
                    setExplorerFolder(
                      folderOfRow(worktree, entryOfNodeId(id)?.path, kind),
                    )
                }}
                onOpenFiles={
                  ports.files.source &&
                  ((files, at, zone) =>
                    openTab((api) => openDropped(api, files, at, zone)))
                }
                onDropRefused={(message) =>
                  reportDrop({
                    source: 'Files',
                    message,
                    level: 'action',
                    dismiss: () => reportDrop(undefined),
                  })
                }
                // Open to the side shows wherever Open shows: both open tabs
                // only with the files of the engine, and both tell each open.
                onOpenToSide={(ids) => {
                  const files = ids.flatMap((id) => entryOfNodeId(id) ?? [])
                  if (ports.files.source)
                    openTab((api) =>
                      openFilesTogether(api, files, { side: true }),
                    )
                  for (const id of ids) ports.files.opened?.(id)
                }}
                onOpenFile={(id, open) => {
                  const entry = entryOfNodeId(id)
                  if (ports.files.source && entry)
                    openTab((api) =>
                      openFileTab(api, entry.worktree, entry.path, { open }),
                    )
                  ports.files.opened?.(id)
                }}
              />
            )}
          </KeptSideState>
        ) : (
          <EmptyState icon={FolderOpen} title="No project open">
            {onOpenFolder && (
              <Button size="sm" onClick={action('open-folder')}>
                {commandName('open-folder')}
              </Button>
            )}
          </EmptyState>
        ))}
      {view === 'workspaces' &&
        (workspaceList ? (
          <WorkspacesView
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
        ) : (
          <EmptyState icon={Layers} title="Workspaces unavailable" />
        ))}
      {view === 'mail' &&
        (workspace && ports.agents.mail ? (
          <MailView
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
        ) : (
          <EmptyState
            icon={FolderOpen}
            title={
              workspace ? 'Pager unavailable' : 'Open a workspace to see Pager'
            }
          />
        ))}
      {view === 'agents' &&
        sideBarOpen &&
        (ports.agents.list && settings.data && agentsReady ? (
          <Agents
            key={engine}
            engine={engine}
            name={currentEngineName(engineList.data)}
            list={ports.agents.list}
            usage={ports.agents.usage}
            home={local ? ports.agents.home : undefined}
            openInstruction={(path) => openAgentFile(undefined, path)}
            settings={settings.data}
            workspace={
              explorer && ports.files.source
                ? {
                    source: explorer,
                    repositories: repositories ?? [],
                    active: code?.worktree,
                    open: openAgentFile,
                  }
                : undefined
            }
          />
        ) : (
          <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
            Agent settings unavailable
          </p>
        ))}
      {view === 'source-control' &&
        (ports.files.git && gitTrees.length > 0 ? (
          <SourceControl
            key={scope}
            source={ports.files.git}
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
            open={(tree, path, way, comparison) =>
              openTab((api) => {
                if (comparison)
                  openReview(api, tree, path, comparison, wayOf(way))
                else openFile(api, tree, path, wayOf(way))
              })
            }
          />
        ) : (
          <EmptyState icon={GitBranch} title="No Git repository open" />
        ))}
      {view === 'search' &&
        (searchText ? (
          <KeptSideState key={scope} read={readKeptState}>
            {(kept) => (
              <SearchView
                initial={kept?.search}
                findInFolder={findInFolder}
                onScopeApplied={() => setFindInFolder(undefined)}
                request={searchRequest}
                onRequestApplied={() => setSearchRequest(undefined)}
                worktrees={(repositories ?? []).flatMap(({ worktrees }) =>
                  worktrees.map(({ path }) => ({
                    path,
                    name: worktreeName(path),
                  })),
                )}
                search={searchText}
                replace={explorer?.replaceMatches}
                dirty={(tree, path) =>
                  guard.hasDocument(documentKey(tree, path))
                }
                onOpen={(worktree, path, open, match) => {
                  if (ports.files.source)
                    openTab((api) =>
                      openFileTab(api, worktree, path, {
                        open,
                        reveal: match && {
                          line: match.line,
                          column: match.column,
                          length: match.length,
                          at: Date.now(),
                        },
                      }),
                    )
                }}
              />
            )}
          </KeptSideState>
        ) : (
          <EmptyState icon={Search} title="Nothing to search" />
        ))}
    </>
  )
  let paletteSource: PaletteSource | undefined
  if (palette === 'commands') paletteSource = { commands, platform }
  if (palette === 'files' && listFiles) {
    paletteSource = {
      files: {
        source: ports.files.explorer!.id,
        worktrees,
        list: listFiles,
        open: (worktree, path) => {
          if (worktrees.includes(worktree))
            openTab((api) =>
              openFileTab(api, worktree, path, { open: 'preview' }),
            )
        },
      },
    }
  }
  if (palette === 'workspaces' && workspaceList) {
    const choices = workspaceChoices(workspaceList.groups, nameOfEngine)
    const shown = choices.find(
      ({ group, entry }) => group.current && entry.window === 'this',
    )
    paletteSource = {
      choices: {
        label: commandName('switch-workspace').replace('…', ''),
        value: shown ? choiceId(shown.group, shown.entry) : '',
        options: choices,
        choose: (id) => {
          const chosen = choices.find((choice) => choice.id === id)
          if (chosen)
            void workspaceList
              .switchTo(chosen.group, chosen.entry)
              .catch((error: unknown) => reportError('Workspace', error))
        },
      },
    }
  }
  if (palette === 'language' && code && activePanel) {
    paletteSource = {
      choices: {
        label: 'Language mode',
        value: code.language ?? '',
        options: [
          {
            id: '',
            name: 'Automatic (' + languageOf(code.path, associations) + ')',
          },
          ...languageChoices,
        ],
        choose: (language) => {
          activePanel.api.updateParameters({ language })
          journal.changed()
          focusTab(activePanel)
        },
      },
    }
  }
  const menuBar = !menuBarSource && platform !== 'macos' && (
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

  // The panels open the files outside the worktrees and the home of the
  // agents only on the local engine. The React Compiler keeps each value while
  // its inputs stay.
  const panelFiles = { ...ports.files, loose: looseFiles }
  const panelAgents = {
    ...ports.agents,
    home: local ? ports.agents.home : undefined,
  }
  const panelState: ContextType<typeof PanelState> = {
    serverUpdate,
    appearance: settings.data,
    associations,
    hotkeys,
    terminalScreenReader: settings.data?.terminalScreenReader ?? false,
    terminalFiles,
    onTerminalZoom,
    onSaveUntitled: untitled.save,
  }

  // The actions of the Welcome and Settings tabs keep their identity while
  // their inputs stay, so those tabs do not render again with the page.
  const onNewTerminalWith = ports.terminals.openWith
  const pageActions = useMemo(
    (): ContextType<typeof PageActions> => ({
      // The same availability as the command, so that no button does nothing.
      openFolder:
        remoteFolders || (local && ports.workspaces.openFolder)
          ? action('open-folder')
          : undefined,
      openProject: onOpenProject,
      openWorkspace:
        local && ports.workspaces.openWorkspace
          ? action('open-workspace')
          : undefined,
      openRecent: onOpenRecentWorkspace,
      settingsRequest: settingsAsked,
      pluginNotices: pluginStatus.notices,
      harnesses:
        ports.agents.list && (!engines || engineList.data)
          ? {
              engine,
              name: currentEngineName(engineList.data),
              list: ports.agents.list,
            }
          : undefined,
      newProject: ports.workspaces.createProject && action('new-project'),
      newTerminal: ports.terminals.open && action('new-terminal'),
      // The Start of a harness in Settings opens in the viewed worktree,
      // as New terminal does.
      newTerminalWith:
        onNewTerminalWith &&
        ((start, worktree) => onNewTerminalWith(start, worktree ?? viewed)),
    }),
    [
      ports.workspaces.openFolder,
      ports.workspaces.openWorkspace,
      local,
      remoteFolders,
      ports.workspaces.createProject,
      ports.terminals.open,
      ports.agents.list,
      onNewTerminalWith,
      viewed,
      action,
      onOpenProject,
      onOpenRecentWorkspace,
      settingsAsked,
      pluginStatus.notices,
      engines,
      engineList.data,
      engine,
    ],
  )
  return (
    <AppPorts value={ports.app}>
      <EnginePorts value={ports.engines}>
        <WorkspacePorts value={ports.workspaces}>
          <FilePorts value={panelFiles}>
            <TerminalPorts value={ports.terminals}>
              <AgentPorts value={panelAgents}>
                <SettingsPorts value={ports.settings}>
                  <PanelState value={panelState}>
                    <JournalContext.Provider
                      value={workspace ? journal : undefined}
                    >
                      <ChangesContext.Provider value={ports.files.changes}>
                        <CloseGuardContext.Provider value={guard}>
                          <PanelNoticesContext.Provider value={panelNotices}>
                            <TabActions.Provider value={tabActions}>
                              <EditorDocuments.Provider value={editorDocuments}>
                                <TooltipProvider delay={600}>
                                  <EditMenu platform={platform} />
                                  <div
                                    inert={removing || installing}
                                    onKeyDownCapture={(event) => {
                                      // Holding Enter must not submit a second form or accept a
                                      // dialog that has just opened. Editors own their Enter.
                                      if (
                                        event.repeat &&
                                        event.key === 'Enter' &&
                                        event.target instanceof Element &&
                                        event.target.closest(
                                          'button,form input,[role=menuitem]',
                                        )
                                      ) {
                                        event.preventDefault()
                                        event.stopPropagation()
                                      }
                                    }}
                                    ref={root}
                                    className="relative flex h-full bg-chrome text-foreground"
                                    data-platform={platform}
                                    onFocus={(event) => {
                                      setRecording(
                                        !!event.target.closest(
                                          '[data-record-key]',
                                        ),
                                      )
                                      setTerminalFocused(
                                        event.target.closest(
                                          '[data-terminal]',
                                        ) !== null,
                                      )
                                      setEditorFocused(
                                        event.target.closest('.cm-editor') !==
                                          null,
                                      )
                                    }}
                                    onBlur={(event) => {
                                      setRecording(false)
                                      if (
                                        !event.currentTarget.contains(
                                          event.relatedTarget,
                                        )
                                      ) {
                                        setTerminalFocused(false)
                                        setEditorFocused(false)
                                      }
                                    }}
                                  >
                                    <ActivityBar
                                      platform={platform}
                                      showLogo={!windowButtons}
                                      activities={views.map((activity) => ({
                                        ...activity,
                                        shortcut: shortcutOf(
                                          'show-' + activity.id,
                                          platform,
                                          hotkeys,
                                        ),
                                      }))}
                                      activeId={view}
                                      open={sideBarOpen}
                                      onSelect={(id) =>
                                        selectView(id as typeof view)
                                      }
                                      onNavigate={(id) =>
                                        showView(id as typeof view)
                                      }
                                      panelId={sideBarId}
                                      footer={
                                        onOpenSettings && (
                                          <ActivityAction
                                            platform={platform}
                                            label="Settings"
                                            notice={pluginStatus.summary}
                                            icon={Settings}
                                            shortcut={
                                              hotkeys?.settings ?? 'mod+,'
                                            }
                                            onClick={action('settings')}
                                          />
                                        )
                                      }
                                    />
                                    {drawer && (
                                      // The drawer starts under the header row, so that the window buttons stay usable.
                                      <div
                                        data-drawer
                                        className="absolute top-titlebar bottom-0 left-(--vv-activitybar-w) z-30 w-[min(var(--vv-sidebar-w),calc(100%-var(--vv-activitybar-w)))] border-r border-hairline shadow-overlay"
                                      >
                                        {sideBarDrawer}
                                      </div>
                                    )}
                                    <div className="flex min-w-0 flex-1">
                                      <ResizablePanelGroup
                                        orientation="horizontal"
                                        className="min-w-0 flex-1"
                                      >
                                        <ResizablePanel
                                          panelRef={sideBarPanel}
                                          disabled={narrow}
                                          collapsible
                                          collapsedSize={0}
                                          onResize={(size) => {
                                            // In a narrow window the panel stays collapsed under the drawer.
                                            if (!narrow)
                                              setSideBarOpen(size.inPixels > 0)
                                          }}
                                          defaultSize={readPixelToken(
                                            '--vv-sidebar-w',
                                            300,
                                          )}
                                          minSize={readPixelToken(
                                            '--vv-sidebar-min-w',
                                            240,
                                          )}
                                          maxSize={readPixelToken(
                                            '--vv-sidebar-max-w',
                                            560,
                                          )}
                                        >
                                          {!narrow && sideBar}
                                        </ResizablePanel>
                                        {/* The line starts at the border of the header row, so that the header row looks like one row. */}
                                        <ResizableHandle
                                          // In a narrow window the side bar is a drawer, so the separator does nothing.
                                          disabled={narrow}
                                          withHandle={!narrow}
                                          className="w-px bg-transparent before:absolute before:inset-x-0 before:top-[calc(var(--vv-titlebar-h)-var(--vv-hairline-w))] before:bottom-0 before:bg-hairline before:transition-colors before:delay-(--vv-delay-sash) before:duration-(--vv-duration-fast) after:w-2 data-[separator=active]:before:bg-indicator data-[separator=hover]:before:bg-indicator"
                                        />
                                        <ResizablePanel
                                          className="flex min-w-0 flex-col"
                                          // The side bar cannot squeeze the editor area below a usable width.
                                          minSize={
                                            narrow
                                              ? undefined
                                              : readPixelToken(
                                                  '--vv-editor-min-w',
                                                  320,
                                                )
                                          }
                                        >
                                          <TitleBar
                                            platform={platform}
                                            context={context}
                                            windowControls={windowControls}
                                            besideWindowButtons={
                                              windowButtons && !docked
                                            }
                                            menuBar={
                                              docked ? undefined : menuBar
                                            }
                                          />
                                          {/* Under the drawer, the editor area and the status bar are inert. */}
                                          <div
                                            inert={drawer}
                                            className="flex min-h-0 flex-1 flex-col"
                                          >
                                            <div className="min-h-0 flex-1">
                                              <PagerContext value={pager}>
                                                <PageActions.Provider
                                                  value={pageActions}
                                                >
                                                  <EditorArea
                                                    busy={
                                                      !!ports.connection
                                                        .switching
                                                    }
                                                    components={panelComponents}
                                                    onReady={onEditorReady}
                                                    onNewTab={(group) => {
                                                      if (editor.current)
                                                        openUntitled(
                                                          editor.current,
                                                          group,
                                                        )
                                                    }}
                                                  />
                                                </PageActions.Provider>
                                              </PagerContext>
                                            </div>
                                            <StatusBar
                                              history={history}
                                              notice={chordNotice ?? notice}
                                              start={[
                                                ...engineItem,
                                                ...workspaceItem,
                                                ...(status?.start ?? []),
                                              ]}
                                              end={[
                                                ...(code
                                                  ? [
                                                      {
                                                        id: 'language',
                                                        label: languageOf(
                                                          code.path,
                                                          associations,
                                                          code.language,
                                                        ),
                                                        description:
                                                          commandName(
                                                            'language-mode',
                                                          ),
                                                        onClick:
                                                          action(
                                                            'language-mode',
                                                          ),
                                                      },
                                                    ]
                                                  : []),
                                                ...(status?.end ?? []),
                                                ...zoomItems,
                                                ...updateItem,
                                              ]}
                                            />
                                          </div>
                                        </ResizablePanel>
                                      </ResizablePanelGroup>
                                    </div>
                                  </div>
                                  <KeyboardShortcuts
                                    open={shortcuts.open}
                                    origin={shortcuts.origin}
                                    onClose={() =>
                                      setShortcuts({
                                        ...shortcuts,
                                        open: false,
                                      })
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
                                      engine={nameOfEngine(
                                        folderPicker.group.engine,
                                      )}
                                      source={folderPicker.source}
                                      offline={
                                        folderPicker.group.current &&
                                        ports.connection.reconnecting
                                      }
                                      platform={platform}
                                      onClose={() => setFolderPicker(undefined)}
                                      onOpen={(path, picked) =>
                                        showFolder(
                                          folderPicker.group,
                                          path,
                                          picked,
                                        )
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
                                      onError={(error) =>
                                        reportError('Workspace', error)
                                      }
                                    />
                                  )}
                                  {workspaceList?.create && (
                                    <NameDialog
                                      open={newWorkspace?.open ?? false}
                                      onOpenChange={(open) =>
                                        setNewWorkspace(
                                          (last) => last && { ...last, open },
                                        )
                                      }
                                      title={
                                        newWorkspace
                                          ? `New workspace on ${nameOfEngine(newWorkspace.group.engine)}`
                                          : 'New workspace'
                                      }
                                      action="Create"
                                      onSubmit={async (name, signal) => {
                                        const group = newWorkspace?.group
                                        if (
                                          !group ||
                                          !(await guard.confirmAll())
                                        )
                                          return
                                        const path =
                                          await workspaceList.create!(
                                            group,
                                            name,
                                          )
                                        if (!signal.aborted)
                                          await workspaceList.openFolder?.(
                                            group,
                                            path,
                                          )
                                      }}
                                    />
                                  )}
                                  <CommandPalette
                                    key={workspace?.key}
                                    source={paletteSource}
                                    onClose={() => setPalette(undefined)}
                                  />
                                </TooltipProvider>
                                <Dialog
                                  open={removal !== undefined}
                                  onOpenChange={(open) => {
                                    if (!open) setRemoval(undefined)
                                  }}
                                >
                                  <DialogContent showCloseButton={false}>
                                    <DialogHeader>
                                      <DialogTitle>
                                        Remove {removal?.name} from the
                                        workspace?
                                      </DialogTitle>
                                      <DialogDescription>
                                        Keep its terminals running on the
                                        Welcome tab or end them. Removing the
                                        project leaves the folder on disk.
                                      </DialogDescription>
                                    </DialogHeader>
                                    <DialogFooter>
                                      <Button
                                        variant="ghost"
                                        onClick={() => setRemoval(undefined)}
                                      >
                                        Cancel
                                      </Button>
                                      <Button
                                        variant="destructive"
                                        onClick={() => {
                                          if (removal)
                                            void remove(removal, 'end')
                                        }}
                                      >
                                        End terminals
                                      </Button>
                                      <Button
                                        onClick={() => {
                                          if (removal)
                                            void remove(removal, 'keep')
                                        }}
                                      >
                                        Keep running
                                      </Button>
                                    </DialogFooter>
                                  </DialogContent>
                                </Dialog>
                                <CloseDialog
                                  request={closeRequest}
                                  onDone={() => setCloseRequest(undefined)}
                                />
                                <OutsideFileDialog
                                  path={outside?.path}
                                  onOpen={openAsked}
                                  onCancel={() => setOutside(undefined)}
                                />
                                {ports.files.drops && (
                                  <FileDrop
                                    source={ports.files.drops}
                                    context={{
                                      local,
                                      worktrees,
                                      workspace: workspace !== undefined,
                                      platform,
                                    }}
                                    onOpenFiles={(files, at) =>
                                      openTab((api) => {
                                        // The files open in the group under the drop.
                                        api.groups
                                          .find((group) =>
                                            group.element.contains(at),
                                          )
                                          ?.api.setActive()
                                        for (const { worktree, path } of files)
                                          openFileTab(api, worktree, path, {
                                            open: 'keep',
                                          })
                                      })
                                    }
                                    onOpenFolder={onOpenPath}
                                    onAddFolder={onAddFolder}
                                    onCopied={(worktree) =>
                                      void queryCache.invalidateQueries({
                                        predicate: ({ queryKey }) =>
                                          inExplorer(
                                            engine,
                                            worktree,
                                            queryKey,
                                          ),
                                      })
                                    }
                                    onNotice={reportDrop}
                                  />
                                )}
                              </EditorDocuments.Provider>
                            </TabActions.Provider>
                          </PanelNoticesContext.Provider>
                        </CloseGuardContext.Provider>
                      </ChangesContext.Provider>
                    </JournalContext.Provider>
                  </PanelState>
                </SettingsPorts>
              </AgentPorts>
            </TerminalPorts>
          </FilePorts>
        </WorkspacePorts>
      </EnginePorts>
    </AppPorts>
  )
}

/** Opens the find of the terminal of a tab. */
function findInTerminal(panel: IDockviewPanel) {
  panel.view.content.element
    .querySelector('[data-terminal]')
    ?.dispatchEvent(new CustomEvent(terminalFindEvent))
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

/** The state of the side bar views that the journal keeps. */
type KeptSide = Pick<WorkspaceTabs, 'expanded' | 'search'>

/**
 * Reads the state that the journal keeps for a view of the side bar once,
 * when the view mounts, because the journal changes it outside React.
 */
function KeptSideState({
  read,
  children,
}: {
  read: () => KeptSide | undefined
  children: (kept: KeptSide | undefined) => ReactNode
}) {
  const [kept] = useState(read)
  return children(kept)
}

/** Shows a place of Go back or Go forward in the editor of its file. */
function navigateTo(api: DockviewApi, place: Place | undefined) {
  if (place)
    openFile(api, place.worktree, place.path, {
      reveal: {
        line: place.line,
        column: place.column,
        length: 0,
        at: performance.now(),
      },
    })
}
