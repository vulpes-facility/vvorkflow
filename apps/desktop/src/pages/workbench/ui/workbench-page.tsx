import type {
  AddPanelPositionOptions,
  DockviewApi,
  DockviewGroupPanel,
  DockviewReadyEvent,
  IDockviewPanel,
  IDockviewPanelProps,
} from 'dockview-react'
import { useQuery } from '@tanstack/react-query'
import {
  Download,
  FolderOpen,
  Keyboard,
  Laptop,
  Search,
  Server,
  Settings,
} from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import type { TerminalSession, WindowControls } from '@/shared/api'
import { formatShortcut, readPixelToken, type Platform } from '@/shared/lib'
import {
  Button,
  EmptyState,
  ErrorMark,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  TooltipProvider,
  usePanelRef,
} from '@/shared/ui'
import { ActivityAction, ActivityBar } from './activity-bar/activity-bar'
import { EditorArea } from './editor-area/editor-area'
import { ExplorerView } from './explorer/explorer-view'
import type { EditorTabParams } from './editor-area/editor-tab'
import { SideBar } from './side-bar/side-bar'
import { NameDialog } from './name-dialog/name-dialog'
import { EnginesDialog } from './engines/engines-dialog'
import { SearchView } from './search/search-view'
import { SettingsView } from './settings/settings-view'
import { BrowserView } from './browser/browser-view'
import { hostOf, type BrowserSource } from '../model/browser'
import type { UpdateSource } from '../model/updates'
import type {
  ExternalTerminalApp,
  SettingsLayer,
  SettingsSource,
} from '../model/settings'
import { CommandPalette } from './command-palette/command-palette'
import { COMMAND_PALETTE_SHORTCUT, type Command } from '../model/commands'
import { menusFor, type CommandEntry, type MenuBarSource } from '../model/menus'
import { findInActiveEditor } from './editor/find'
import { currentEngineName, type EngineSource } from '../model/engines'
import { TerminalView } from './terminal/terminal-view'
import { FileView } from './file/file-view'
import type { Reveal } from './editor/reveal'
import { MarkdownFile } from './file/markdown-file'
import { MediaFile } from './file/media-file'
import { mediaKind } from '../model/media'
import { CloseDialog } from './editor-area/close-dialog'
import { StatusBar, type StatusItem } from './status-bar/status-bar'
import { MenuBar } from './title-bar/menu-bar'
import { TitleBar, type WindowContext } from './title-bar/title-bar'
import {
  Welcome,
  type WelcomeProject,
  type WelcomeWorkspace,
} from './welcome/welcome'
import { isDialogKey } from '../model/dialog-keys'
import { useLayout } from '../model/layout'
import {
  CloseGuard,
  CloseGuardContext,
  type CloseRequest,
} from '../model/close-guard'
import { TabActions } from '../model/tab-actions'
import {
  entryOfNodeId,
  type ExplorerRepository,
  type ExplorerSource,
} from '../model/explorer'
import type { FileSource } from '../model/files'
import {
  ChangesContext,
  useReadAfterChanges,
  type ChangeSource,
} from '../model/changes'
import { useActionShortcuts } from '../model/use-action-shortcuts'
import { useEditorShortcuts } from '../model/use-editor-shortcuts'
import { useFocusRescue } from '../model/use-focus-rescue'
import { useNarrowWindow } from '../model/use-narrow-window'
import { useRegionShortcuts } from '../model/use-region-shortcuts'
import { useTabMenuKeys } from '../model/use-tab-menu-keys'
import { useViewShortcuts } from '../model/use-view-shortcuts'
import { EXPLORER_SHORTCUT, views } from '../model/views'
import {
  captureTabs,
  parseTabs,
  tabOf,
  type WorkspaceTab,
  type WorkspaceTabs,
  type WorkspaceView,
} from '../model/workspace-tabs'

const sideBarId = 'workbench-side-bar'

interface WorkbenchPageProps {
  platform: Platform
  /** The native window. Without it, as in a browser, the title bar has no window buttons. */
  windowControls?: WindowControls
  /** The project and the worktree in the title bar. */
  context?: WindowContext
  /** The projects of the projects root, on the Welcome tab. */
  projects: WelcomeProject[]
  /** The message of an engine that did not start, on the Welcome tab. */
  engineError?: string
  status?: { start?: StatusItem[]; end?: StatusItem[] }
  /** The open repositories of the Explorer. Without them, the view shows its empty state. */
  repositories?: ExplorerRepository[]
  /** Where the Explorer reads the folders and the git status. */
  explorer?: ExplorerSource
  /** The worktree and folder ids that the Explorer shows open at the start. */
  expandedPaths?: string[]
  /**
   * The terminal sessions of the current workspace, such as agents. Each one
   * opens as a tab of the editor area once in the workspace; the command
   * palette shows again a session whose tab the user closed.
   */
  terminals?: TerminalSession[]
  /**
   * The current workspace (`docs/architecture.md`, "Workspaces"). When its
   * key changes, the tabs of the last workspace close in the window, and
   * those of this one come back from its state. Without it, the tabs belong
   * to no workspace.
   */
  workspace?: WorkspaceView
  /** The recent workspaces of the engine, on the Welcome tab. */
  recentWorkspaces?: WelcomeWorkspace[]
  /** Opens a recent workspace. */
  onOpenRecentWorkspace?: (workspace: WelcomeWorkspace) => void
  /** Asks for a workspace file, and opens it. */
  onOpenWorkspace?: () => void
  /** Asks for a folder, and adds it to the current workspace. */
  onAddProject?: () => void
  /**
   * Takes the project of a repository of the Explorer away from the current
   * workspace. Without it, the Explorer has no Remove from workspace.
   */
  onRemoveProject?: (repository: ExplorerRepository) => void
  /** The projects of the current workspace that did not open, with why. */
  projectErrors?: { project: string; message: string }[]
  /** The terminal sessions of no workspace, on the Welcome tab. */
  otherTerminals?: TerminalSession[]
  /** Shows a terminal session of no workspace in the current workspace. */
  onShowTerminal?: (session: TerminalSession) => void
  /**
   * The text files of the open worktrees. With it, a file of the Explorer
   * opens in a tab of the editor area, where the user edits and saves it.
   */
  files?: FileSource
  /**
   * The changes of the open worktrees. With it, the Explorer, the open files,
   * and the git status read again after each change.
   */
  changes?: ChangeSource
  /**
   * The engines of the connection manager. With it, the status bar starts
   * with the engine that the app uses, which opens the connection manager.
   */
  engines?: EngineSource
  /**
   * The settings of the app. With it, `mod+,` and the Settings button open
   * the Settings tab, and the terminals follow their screen reader mode.
   */
  settings?: SettingsSource
  /**
   * The layers of the terminal profile under the app: the current workspace
   * and its projects, each with its own control on the Settings tab.
   */
  settingsLayers?: SettingsLayer[]
  /** The pages of the browser tabs. With it, the command New browser tab opens one. */
  browser?: BrowserSource
  /**
   * The updates of the app. With it, the page checks for one at start, and
   * the status bar ends with its version, which installs it.
   */
  updates?: UpdateSource
  /** The menu bar of the system, as on macOS. Without it, the title bar holds the menus. */
  menuBar?: MenuBarSource
  /**
   * Opens a link of a Markdown preview or a hyperlink of a terminal outside
   * the app, such as in the browser. Without it, such a link does nothing.
   */
  onOpenLink?: (url: string) => void
  onOpenFile?: (id: string) => void
  /**
   * Makes a project with the name that the user gave. When it rejects, the
   * dialog shows the message of the error. The signal aborts when the user
   * closes the dialog before the answer; do not open the project then.
   * Without this handler, the window has no New project action.
   */
  onCreateProject?: (name: string, signal: AbortSignal) => Promise<void>
  onOpenFolder?: () => void
  onAddWorktree?: () => void
  /** Starts the shell of the user in a new terminal session. */
  onNewTerminal?: () => void
  /**
   * The names of the terminal profiles of the engine. The Settings tab
   * offers them, and with more than one, the command palette has New
   * terminal with each.
   */
  terminalProfiles?: string[]
  /**
   * The name of the profile that the operating system names as the shell of
   * the user, which a new terminal starts with no setting.
   */
  defaultTerminalProfile?: string
  /** Starts the shell of a named profile in a new terminal session. */
  onNewTerminalWith?: (profile: string) => void
  /**
   * The terminal apps of the computer. With them, the Settings tab has the
   * setting of the external terminal.
   */
  externalTerminals?: ExternalTerminalApp[]
  /**
   * Opens a folder of the local engine in the external terminal, or the
   * folder of a new terminal with no folder. The command palette and the
   * Explorer offer it only while the app uses the local engine.
   */
  onOpenExternalTerminal?: (folder?: string) => void
  /** Ends a terminal session, as the close of a terminal window does. */
  onKillTerminal?: (sessionId: string) => void
  onOpenProject?: (project: WelcomeProject) => void
  onOpenSettings?: () => void
}

/**
 * The props of the page, and the action that opens the New project dialog,
 * for the panels of the editor area, which dockview renders.
 */
const PageProps = createContext<
  | (WorkbenchPageProps & {
      onNewProject?: () => void
      terminalScreenReader: boolean
    })
  | null
>(null)

/**
 * The window of vvorkflow: the activity bar and the side bar at full height,
 * and the title bar, the editor area, and the status bar at their right.
 */
export function WorkbenchPage(props: WorkbenchPageProps) {
  const { platform, windowControls, context, status, repositories } = props
  // macOS hides the window buttons in full screen, so nothing leaves room for them.
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(
    () => windowControls?.watchFullscreen(setFullscreen),
    [windowControls],
  )
  const windowButtons = platform === 'macos' && !fullscreen
  // Each close of a panel asks first when the panel has unsaved edits, and so
  // does each change of the current workspace, which closes its tabs.
  const [closeRequest, setCloseRequest] = useState<CloseRequest>()
  const [guard] = useState(() => new CloseGuard(setCloseRequest))
  // The ids of the panels of the editor area.
  const [tabIds, setTabIds] = useState<ReadonlySet<string>>(new Set())
  const confirmed =
    <T extends unknown[]>(run: ((...args: T) => void) | undefined) =>
    (...args: T) =>
      void guard.confirmAll().then((yes) => {
        if (yes) run?.(...args)
      })
  const onOpenFolder = props.onOpenFolder && confirmed(props.onOpenFolder)
  const onOpenProject = props.onOpenProject && confirmed(props.onOpenProject)
  const onOpenWorkspace =
    props.onOpenWorkspace && confirmed(props.onOpenWorkspace)
  const onOpenRecentWorkspace =
    props.onOpenRecentWorkspace && confirmed(props.onOpenRecentWorkspace)
  const onCreateProject =
    props.onCreateProject &&
    (async (name: string, signal: AbortSignal) => {
      if (await guard.confirmAll()) await props.onCreateProject?.(name, signal)
    })
  // The Settings tab, when the page has the settings; else the handler of
  // the props.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => props.settings!.read(),
    enabled: props.settings !== undefined,
  })
  // A request opens the tab in an effect, which reaches the editor area.
  const [settingsAsked, setSettingsAsked] = useState(0)
  const [browserAsked, setBrowserAsked] = useState(0)
  const [terminalAsked, setTerminalAsked] = useState<{
    session: TerminalSession
  }>()
  const onOpenSettings =
    props.onOpenSettings ??
    (props.settings ? () => setSettingsAsked((count) => count + 1) : undefined)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [enginesOpen, setEnginesOpen] = useState(false)
  const { engines } = props
  const engineList = useQuery({
    queryKey: ['engines'],
    queryFn: () => engines!.list(),
    enabled: engines !== undefined,
  })
  // A folder of a remote engine is on another computer, which no terminal
  // app of this computer opens.
  const openExternalTerminal =
    !engines || engineList.data?.current === null
      ? props.onOpenExternalTerminal
      : undefined
  const engineItem: StatusItem[] = engines
    ? [
        {
          id: 'engine',
          label: currentEngineName(engineList.data),
          icon: engineList.data?.current ? Server : Laptop,
          description: 'the engine of the app',
          onClick: () => setEnginesOpen(true),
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
  const focusRequest = useLayout((state) => state.focusRequest)
  const selectView = useLayout((state) => state.selectView)
  const setSideBarOpen = useLayout((state) => state.setSideBarOpen)
  const toggleSideBar = useLayout((state) => state.toggleSideBar)
  useViewShortcuts(platform, focusView, toggleSideBar)
  const narrow = useNarrowWindow(setSideBarOpen)
  // An update shows at the end of the status bar; its install asks first
  // about unsaved edits, because the app starts again.
  const { updates } = props
  const update = useQuery({
    queryKey: ['update'],
    queryFn: () => updates!.check(),
    enabled: updates !== undefined,
    staleTime: Infinity,
  })
  const [updateProblem, setUpdateProblem] = useState<string>()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [active, setActive] = useState<{
    panel: IDockviewPanel
    kind?: string
  }>()
  useActionShortcuts(platform, {
    onNewProject,
    onOpenFolder,
    onNewTerminal: props.onNewTerminal,
    onOpenSettings,
    onCommandPalette: () => setPaletteOpen(true),
  })
  // The commands of the window, with the names and the shortcuts that the
  // menus and the palette show; the palette lists those with a handler.
  const command = (
    id: string,
    name: string,
    run: (() => void) | undefined,
    shortcut?: string,
  ): CommandEntry[] => [{ id, name, run, shortcut }]
  const activePanel = active?.panel
  const activeId = activePanel?.id
  const activeUnsaved = useSyncExternalStore(guard.subscribe, () =>
    activeId === undefined ? false : guard.has(activeId),
  )
  const closeWindow = windowControls?.close
  const table = [
    ...command('new-project', 'New project…', onNewProject, 'mod+n'),
    ...command('open-folder', 'Open folder…', onOpenFolder, 'mod+o'),
    ...command('open-workspace', 'Open workspace…', onOpenWorkspace),
    ...command('add-project', 'Add project to workspace…', props.onAddProject),
    ...command(
      'new-terminal',
      'New terminal',
      props.onNewTerminal,
      'mod+shift+t',
    ),
    ...((props.terminalProfiles?.length ?? 0) > 1
      ? (props.terminalProfiles ?? []).flatMap((profile) =>
          command(
            `new-terminal-${profile}`,
            `New terminal: ${profile}`,
            props.onNewTerminalWith &&
              (() => props.onNewTerminalWith?.(profile)),
          ),
        )
      : []),
    ...(props.terminals ?? [])
      .filter((session) => !tabIds.has(terminalPanelId(session.id)))
      .flatMap((session) =>
        command(
          `show-terminal-${session.id}`,
          `Show terminal: ${session.title}`,
          () => setTerminalAsked({ session }),
        ),
      ),
    ...views.flatMap(({ id, label, shortcut }) =>
      command(`show-${id}`, `Show ${label}`, () => focusView(id), shortcut),
    ),
    ...command('toggle-side-bar', 'Toggle side bar', toggleSideBar, 'mod+b'),
    ...command(
      'engines',
      'Engines…',
      props.engines && (() => setEnginesOpen(true)),
    ),
    ...command(
      'new-browser-tab',
      'New browser tab',
      props.browser && (() => setBrowserAsked((count) => count + 1)),
    ),
    ...command(
      'open-external-terminal',
      'Open in external terminal',
      openExternalTerminal && (() => openExternalTerminal()),
    ),
    ...command('settings', 'Settings', onOpenSettings, 'mod+,'),
    ...command(
      'check-for-updates',
      'Check for updates',
      updates && (() => void update.refetch()),
    ),
    ...command(
      'save',
      'Save',
      activeUnsaved && activeId !== undefined
        ? () => void guard.save(activeId)
        : undefined,
      'mod+s',
    ),
    ...command(
      'close-tab',
      'Close tab',
      activePanel && (() => guard.close([activePanel])),
      'mod+w',
    ),
    ...(platform === 'macos'
      ? command('close-window', 'Close window', closeWindow, 'mod+shift+w')
      : command('exit', 'Exit', closeWindow)),
    ...command(
      'find',
      'Find',
      active?.kind === 'file' ? () => void findInActiveEditor() : undefined,
      'mod+f',
    ),
    ...command(
      'command-palette',
      'Command palette',
      () => setPaletteOpen(true),
      COMMAND_PALETTE_SHORTCUT,
    ),
  ]
  const commands = table.filter(
    (entry): entry is Command => entry.run !== undefined,
  )
  const menus = menusFor(platform, table)
  const menusKey = JSON.stringify(menus)
  const latestTable = useRef(table)
  useEffect(() => {
    latestTable.current = table
  })
  const runCommand = useCallback(
    (id: string) =>
      latestTable.current.find((entry) => entry.id === id)?.run?.(),
    [],
  )
  const menuBarSource = props.menuBar
  useEffect(() => {
    if (menuBarSource) menuBarSource.set(JSON.parse(menusKey))
  }, [menuBarSource, menusKey])
  useEffect(
    () => menuBarSource?.subscribe(runCommand),
    [menuBarSource, runCommand],
  )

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
      if (event.key !== 'Escape' || isDialogKey(event)) return
      setSideBarOpen(false)
      root.current
        ?.querySelector<HTMLElement>('nav [role="tab"][tabindex="0"]')
        ?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawer, setSideBarOpen])

  const editor = useRef<DockviewApi | undefined>(undefined)
  useEffect(() => {
    if (settingsAsked > 0 && editor.current) openSettings(editor.current)
  }, [settingsAsked])
  useEffect(() => {
    if (browserAsked > 0 && editor.current) openBrowser(editor.current)
  }, [browserAsked])
  useEffect(() => {
    if (terminalAsked && editor.current)
      openTerminals(editor.current, [terminalAsked.session])
  }, [terminalAsked])
  const getEditor = useCallback(() => editor.current, [])
  const updateItem: StatusItem[] = update.data
    ? [
        {
          id: 'update',
          label: updateProblem ? 'Update failed' : `Update to ${update.data}`,
          icon: Download,
          description: updateProblem ?? 'Install it, and start the app again',
          onClick: () => {
            setUpdateProblem(undefined)
            void guard
              .confirmAll()
              .then((confirmed) => (confirmed ? updates?.install() : undefined))
              .catch((thrown: unknown) =>
                setUpdateProblem(
                  thrown instanceof Error ? thrown.message : String(thrown),
                ),
              )
          },
        },
      ]
    : []
  useEditorShortcuts(platform, getEditor, guard)
  useReadAfterChanges(props.changes)
  const canDiff = props.files?.head !== undefined
  const onKillTerminal = props.onKillTerminal
  useEffect(
    () => guard.endTerminalsWith(onKillTerminal),
    [guard, onKillTerminal],
  )
  const tabActions = useMemo(
    () => ({
      openChanges: canDiff
        ? (worktree: string, path: string) => {
            if (editor.current) openFile(editor.current, worktree, path, 'diff')
          }
        : undefined,
      openPreview: (worktree: string, path: string) => {
        if (editor.current) openFile(editor.current, worktree, path, 'preview')
      },
    }),
    [canDiff],
  )
  // The window does not close over unsaved edits with no question.
  useEffect(
    () => windowControls?.guardClose(() => guard.confirmAll()),
    [windowControls, guard],
  )
  useTabMenuKeys()
  useRegionShortcuts(root, getEditor)
  // The tabs of the current workspace: they come back from its state when
  // it becomes current, and each change of them goes to the engine, at most
  // once a second (docs/architecture.md, "Workspaces", "Tabs").
  const terminals = props.terminals
  const workspace = props.workspace
  const latestTerminals = useRef(terminals)
  const latestWorkspace = useRef(workspace)
  const shownKey = useRef<string | undefined>(undefined)
  // The sessions that had a tab in the current workspace: a session whose
  // tab the user closed does not open again by itself.
  const shownTerminals = useRef(new Set<string>())
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const openNewTerminals = useCallback((api: DockviewApi) => {
    const fresh = (latestTerminals.current ?? []).filter(
      (session) => !shownTerminals.current.has(session.id),
    )
    for (const session of fresh) shownTerminals.current.add(session.id)
    openTerminals(api, fresh)
  }, [])
  const showWorkspace = useCallback(
    (api: DockviewApi) => {
      const next = latestWorkspace.current
      const last = shownKey.current
      if (last === next?.key) return
      clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      const tabs = captureTabs(api.groups)
      if (last !== undefined) next?.save(last, tabs)
      shownKey.current = next?.key
      if (next?.continues) {
        next.save(next.key, tabs)
      } else {
        // A tab that opened with no workspace belongs to none: it closes too,
        // and its session shows on the Welcome tab.
        closeWorkspaceTabs(api, guard)
        shownTerminals.current = new Set()
        restoreTabs(
          api,
          parseTabs(next?.state),
          latestTerminals.current ?? [],
          shownTerminals.current,
        )
      }
      openNewTerminals(api)
    },
    [guard, openNewTerminals],
  )
  const onEditorReady = useCallback(
    (event: DockviewReadyEvent) => {
      editor.current = event.api
      const { api } = event
      openWelcome(event)
      showWorkspace(api)
      openNewTerminals(api)
      const panels = () => setTabIds(new Set(api.panels.map(({ id }) => id)))
      panels()
      const activate = () => {
        const panel = api.activePanel
        setActive(
          panel && {
            panel,
            kind: (panel.params as { kind?: string } | undefined)?.kind,
          },
        )
      }
      activate()
      api.onDidActivePanelChange(activate)
      api.onDidAddPanel(panels)
      api.onDidRemovePanel(panels)
      api.onDidLayoutChange(() => {
        if (saveTimer.current !== undefined) return
        saveTimer.current = setTimeout(() => {
          saveTimer.current = undefined
          const current = latestWorkspace.current
          if (current && shownKey.current === current.key)
            current.save(current.key, captureTabs(api.groups))
        }, 1000)
      })
    },
    [showWorkspace, openNewTerminals],
  )
  useEffect(() => {
    latestTerminals.current = terminals
    latestWorkspace.current = workspace
    const api = editor.current
    if (!api) return
    showWorkspace(api)
    openNewTerminals(api)
  }, [terminals, workspace, showWorkspace, openNewTerminals])

  const activeView =
    views.find((candidate) => candidate.id === view) ?? views[0]
  const explorer = props.explorer
  const hasTree = Boolean(explorer) && (repositories?.length ?? 0) > 0
  const searchText = hasTree ? explorer?.searchText : undefined
  // A tree and the search take the focus themselves, so their scroll area is
  // not a second tab stop.
  const contentFocusable = !(
    (view === 'explorer' && hasTree) ||
    (view === 'search' && searchText)
  )
  useFocusRescue(root, { sideBarOpen, drawer, view, contentFocusable })
  // While a terminal has the focus, the status bar tells the way out of it.
  const [terminalFocused, setTerminalFocused] = useState(false)
  const projectErrors = props.projectErrors ?? []
  const sideBarContent = (
    <>
      {view === 'explorer' && projectErrors.length > 0 && (
        <ul aria-label="Projects that did not open" className="py-1">
          {projectErrors.map(({ project, message }) => {
            const name = project.split(/[\\/]/).at(-1) ?? project
            return (
              <li
                key={project}
                className="flex min-h-6 items-center gap-1 px-3 text-ui text-muted-foreground"
              >
                <span className="min-w-0 truncate" title={project}>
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
          <ExplorerView
            label="Explorer"
            repositories={repositories ?? []}
            source={explorer}
            defaultExpanded={props.expandedPaths}
            onRemoveRepository={props.onRemoveProject}
            onOpenInTerminal={openExternalTerminal}
            onOpenFile={(id) => {
              const entry = entryOfNodeId(id)
              if (props.files && entry && editor.current)
                openFile(editor.current, entry.worktree, entry.path)
              props.onOpenFile?.(id)
            }}
          />
        ) : (
          <EmptyState icon={FolderOpen} title="No project open">
            {onOpenFolder && (
              <Button size="sm" onClick={onOpenFolder}>
                Open folder…
              </Button>
            )}
          </EmptyState>
        ))}
      {view === 'search' &&
        (searchText ? (
          <SearchView
            worktrees={(repositories ?? []).flatMap(({ worktrees }) =>
              worktrees.map(({ path }) => ({
                path,
                name: path.split('/').at(-1) ?? path,
              })),
            )}
            search={searchText}
            onOpenMatch={(worktree, { path, line, column, length }) => {
              if (props.files && editor.current)
                openFile(editor.current, worktree, path, 'file', {
                  line,
                  column,
                  length,
                  at: Date.now(),
                })
            }}
          />
        ) : (
          <EmptyState icon={Search} title="Nothing to search" />
        ))}
    </>
  )
  const menuBar = !menuBarSource && platform !== 'macos' && (
    <MenuBar menus={menus} platform={platform} onCommand={runCommand} />
  )
  const sideBar = (
    <SideBar
      platform={platform}
      besideWindowButtons={windowButtons}
      menuBar={docked ? menuBar : undefined}
      focusRequest={focusRequest}
      open={sideBarOpen}
      id={sideBarId}
      title={activeView.label}
      contentFocusable={contentFocusable}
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
      platform={platform}
      focusRequest={focusRequest}
      open
      withTopStrip={false}
      id={sideBarId}
      title={activeView.label}
      contentFocusable={contentFocusable}
    >
      {sideBarContent}
    </SideBar>
  )

  return (
    <PageProps.Provider
      value={{
        ...props,
        onOpenFolder,
        onOpenProject,
        onOpenWorkspace,
        onOpenRecentWorkspace,
        onNewProject,
        terminalScreenReader: settings.data?.terminalScreenReader ?? false,
      }}
    >
      <ChangesContext.Provider value={props.changes}>
        <CloseGuardContext.Provider value={guard}>
          <TabActions.Provider value={tabActions}>
            <TooltipProvider delay={600}>
              <div
                ref={root}
                className="relative flex h-full bg-chrome text-foreground"
                data-platform={platform}
                onFocus={(event) =>
                  setTerminalFocused(
                    event.target.closest('[data-terminal]') !== null,
                  )
                }
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget))
                    setTerminalFocused(false)
                }}
              >
                <ActivityBar
                  platform={platform}
                  activities={[...views]}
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
                        icon={Settings}
                        shortcut="mod+,"
                        onClick={onOpenSettings}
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
                        if (!narrow) setSideBarOpen(size.inPixels > 0)
                      }}
                      defaultSize={readPixelToken('--vv-sidebar-w', 300)}
                      minSize={readPixelToken('--vv-sidebar-min-w', 240)}
                      maxSize={readPixelToken('--vv-sidebar-max-w', 560)}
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
                          : readPixelToken('--vv-editor-min-w', 320)
                      }
                    >
                      <TitleBar
                        platform={platform}
                        context={context}
                        windowControls={windowControls}
                        besideWindowButtons={windowButtons && !docked}
                        menuBar={docked ? undefined : menuBar}
                      />
                      {/* Under the drawer, the editor area and the status bar are inert. */}
                      <div
                        inert={drawer}
                        className="flex min-h-0 flex-1 flex-col"
                      >
                        <div className="min-h-0 flex-1">
                          <EditorArea
                            components={components}
                            onReady={onEditorReady}
                          />
                        </div>
                        <StatusBar
                          start={[...engineItem, ...(status?.start ?? [])]}
                          end={[
                            ...(terminalFocused
                              ? [terminalKeysHint(platform)]
                              : []),
                            ...(status?.end ?? []),
                            ...updateItem,
                          ]}
                        />
                      </div>
                    </ResizablePanel>
                  </ResizablePanelGroup>
                </div>
              </div>
              {onCreateProject && (
                <NameDialog
                  open={newProjectOpen}
                  onOpenChange={setNewProjectOpen}
                  title="New project"
                  action="Create"
                  onSubmit={onCreateProject}
                />
              )}
              <CommandPalette
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                commands={commands}
                platform={platform}
              />
              {engines && (
                <EnginesDialog
                  open={enginesOpen}
                  onOpenChange={setEnginesOpen}
                  source={engines}
                />
              )}
            </TooltipProvider>
            <CloseDialog
              request={closeRequest}
              onDone={() => setCloseRequest(undefined)}
            />
          </TabActions.Provider>
        </CloseGuardContext.Provider>
      </ChangesContext.Provider>
    </PageProps.Provider>
  )
}

function WelcomePanel() {
  const props = useContext(PageProps)
  if (!props) throw new Error('WelcomePanel renders only inside WorkbenchPage')
  return (
    <Welcome
      platform={props.platform}
      projects={props.projects}
      engineError={props.engineError}
      onNewProject={props.onNewProject}
      onOpenFolder={props.onOpenFolder}
      onOpenWorkspace={props.onOpenWorkspace}
      workspaces={props.recentWorkspaces}
      onOpenRecentWorkspace={props.onOpenRecentWorkspace}
      terminals={props.otherTerminals}
      onShowTerminal={
        props.onShowTerminal &&
        ((terminal) => {
          const session = props.otherTerminals?.find(
            ({ id }) => id === terminal.id,
          )
          if (session) props.onShowTerminal?.(session)
        })
      }
      onNewTerminal={props.onNewTerminal}
      onAddWorktree={props.onAddWorktree}
      onOpenProject={props.onOpenProject}
      commandPaletteShortcut={COMMAND_PALETTE_SHORTCUT}
    />
  )
}

/**
 * The way out of a terminal, which takes the Tab and F6 keys
 * (WCAG 2.2 SC 2.1.2).
 */
function terminalKeysHint(platform: Platform): StatusItem {
  const shortcut = formatShortcut(EXPLORER_SHORTCUT, platform)
  return {
    id: 'terminal-keys',
    label: `${shortcut} leaves the terminal`,
    icon: Keyboard,
    description: `The terminal takes the Tab and F6 keys. ${shortcut} moves the focus to the Explorer.`,
  }
}

/**
 * The time after which a hidden terminal tab drops its terminal; when the tab
 * shows again, the screen comes again from the session (docs/architecture.md,
 * "Memory limits").
 */
const TERMINAL_DROP_TIME = 5 * 60 * 1000

function TerminalPanel({ api, params }: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  const [kept, setKept] = useState(true)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const drop = () => {
      timer = setTimeout(() => setKept(false), TERMINAL_DROP_TIME)
    }
    if (!api.isVisible) drop()
    const visibility = api.onDidVisibilityChange(({ isVisible }) => {
      clearTimeout(timer)
      if (isVisible) setKept(true)
      else drop()
    })
    return () => {
      clearTimeout(timer)
      visibility.dispose()
    }
  }, [api])
  if (!props) throw new Error('TerminalPanel renders only inside WorkbenchPage')
  const session = props.terminals?.find(
    (candidate) => candidate.id === params.sessionId,
  )
  return session && kept ? (
    <TerminalView
      session={session}
      platform={props.platform}
      // The tab shows the title that the program sets.
      onTitleChange={(title) => api.setTitle(title)}
      screenReaderMode={props.terminalScreenReader}
      onOpenLink={props.onOpenLink}
    />
  ) : null
}

function FilePanel({
  api,
  containerApi,
  params,
}: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  const guard = useContext(CloseGuardContext)
  if (!props) throw new Error('FilePanel renders only inside WorkbenchPage')
  if (!props.files || params.worktree === undefined || !params.path) return null
  const { worktree } = params
  if (params.kind === 'preview')
    return (
      <MarkdownFile
        source={props.files}
        worktree={worktree}
        path={params.path}
        onOpenFile={(path) => openFile(containerApi, worktree, path)}
        onOpenLink={props.onOpenLink}
      />
    )
  const kind = mediaKind(params.path)
  if (kind && props.files.mediaUrl && params.kind === 'file')
    return (
      <MediaFile
        mediaUrl={props.files.mediaUrl}
        sourceId={props.files.id}
        worktree={params.worktree}
        path={params.path}
        kind={kind}
        panel={api}
      />
    )
  return (
    <FileView
      source={props.files}
      worktree={params.worktree}
      path={params.path}
      platform={props.platform}
      panel={api}
      guard={guard}
      reveal={params.reveal}
      diff={params.kind === 'diff'}
    />
  )
}

/** The content of each panel kind of the editor area. */
const components: Record<
  string,
  React.FunctionComponent<IDockviewPanelProps>
> = {
  welcome: WelcomePanel,
  settings: SettingsPanel,
  browser: BrowserPanel,
  terminal: TerminalPanel,
  file: FilePanel,
  diff: FilePanel,
  preview: FilePanel,
}

/**
 * Opens a file, its diff with its text in `HEAD`, or its preview, in a tab
 * of the editor area, or shows its tab when it is open.
 */
function openFile(
  api: DockviewApi,
  worktree: string,
  path: string,
  kind: 'file' | 'diff' | 'preview' = 'file',
  reveal?: Reveal,
) {
  const open = api.getPanel(filePanelId(kind, worktree, path))
  if (open) {
    if (reveal) open.api.updateParameters({ reveal })
    open.api.setActive()
    return
  }
  addFile(api, kind, worktree, path, reveal)
}

function filePanelId(kind: string, worktree: string, path: string): string {
  return `${kind}\0${worktree}\0${path}`
}

function addFile(
  api: DockviewApi,
  kind: 'file' | 'diff' | 'preview',
  worktree: string,
  path: string,
  reveal?: Reveal,
  position?: AddPanelPositionOptions,
): IDockviewPanel {
  const name = path.split('/').at(-1) ?? path
  const params: EditorTabParams = { kind, worktree, path, reveal }
  return api.addPanel({
    id: filePanelId(kind, worktree, path),
    component: kind,
    title:
      kind === 'diff'
        ? `${name} (changes)`
        : kind === 'preview'
          ? `${name} (preview)`
          : name,
    params,
    position,
  })
}

function terminalPanelId(session: string): string {
  return `terminal:${session}`
}

function addTerminal(
  api: DockviewApi,
  session: TerminalSession,
  position?: AddPanelPositionOptions,
): IDockviewPanel {
  const params: EditorTabParams = { kind: 'terminal', sessionId: session.id }
  return api.addPanel({
    id: terminalPanelId(session.id),
    component: 'terminal',
    title: session.title,
    params,
    position,
  })
}

/** Opens a tab for each session with none; the last one is the active tab. */
function openTerminals(api: DockviewApi, sessions: TerminalSession[]) {
  for (const session of sessions) {
    const open = api.getPanel(terminalPanelId(session.id))
    if (open) open.api.setActive()
    else addTerminal(api, session)
  }
}

/**
 * Closes the tabs of a workspace with no question: the window asked about
 * their unsaved edits before the change. The Welcome tab and the Settings
 * tab stay.
 */
function closeWorkspaceTabs(api: DockviewApi, guard: CloseGuard) {
  for (const panel of [...api.panels]) {
    if (!tabOf(panel.params)) continue
    guard.mark(panel.id, undefined)
    panel.api.close()
  }
}

/**
 * Opens the tabs of the state of a workspace, each group to the right of the
 * last, with the active tab of each group. A terminal tab comes back only
 * for a session of `sessions`, which goes into `shown`.
 */
function restoreTabs(
  api: DockviewApi,
  state: WorkspaceTabs | undefined,
  sessions: TerminalSession[],
  shown: Set<string>,
) {
  let previous: DockviewGroupPanel | undefined
  const actives: IDockviewPanel[] = []
  for (const group of state?.groups ?? []) {
    let target: DockviewGroupPanel | undefined
    let active: IDockviewPanel | undefined
    group.tabs.forEach((kept, index) => {
      const position: AddPanelPositionOptions | undefined = target
        ? { referenceGroup: target, direction: 'within' }
        : previous
          ? { referenceGroup: previous, direction: 'right' }
          : undefined
      const panel = addTab(api, kept, sessions, shown, position)
      if (!panel) return
      target = panel.group
      if (index === group.active) active = panel
    })
    if (target) previous = target
    if (active) actives.push(active)
  }
  // The active tab of the first group is the last to become active.
  for (const panel of actives.reverse()) panel.api.setActive()
}

function addTab(
  api: DockviewApi,
  kept: WorkspaceTab,
  sessions: TerminalSession[],
  shown: Set<string>,
  position: AddPanelPositionOptions | undefined,
): IDockviewPanel | undefined {
  if (kept.kind === 'terminal') {
    const session = sessions.find(({ id }) => id === kept.sessionId)
    if (!session || api.getPanel(terminalPanelId(session.id))) return
    shown.add(session.id)
    return addTerminal(api, session, position)
  }
  if (kept.kind === 'browser') {
    const id = `browser\0${kept.browserId}`
    if (api.getPanel(id)) return
    const params: EditorTabParams = {
      kind: 'browser',
      browserId: kept.browserId,
      url: kept.url,
    }
    return api.addPanel({
      id,
      component: 'browser',
      title: kept.url ? hostOf(kept.url) : 'Browser',
      params,
      position,
    })
  }
  if (api.getPanel(filePanelId(kept.kind, kept.worktree, kept.path))) return
  return addFile(api, kept.kind, kept.worktree, kept.path, undefined, position)
}

/** Opens the Settings tab, or shows the one that is open. */
function openSettings(api: DockviewApi) {
  const open = api.getPanel('settings')
  if (open) {
    open.api.setActive()
    return
  }
  const params: EditorTabParams = { kind: 'settings' }
  api.addPanel({
    id: 'settings',
    component: 'settings',
    title: 'Settings',
    params,
  })
}

/** Opens a new browser tab, with a new id for its page. */
function openBrowser(api: DockviewApi) {
  const browserId = `b-${crypto.randomUUID().slice(0, 8)}`
  const params: EditorTabParams = { kind: 'browser', browserId }
  api.addPanel({
    id: `browser\0${browserId}`,
    component: 'browser',
    title: 'Browser',
    params,
  })
}

function BrowserPanel({ api, params }: IDockviewPanelProps<EditorTabParams>) {
  const props = useContext(PageProps)
  if (!props?.browser || !params.browserId)
    throw new Error(
      'BrowserPanel renders only inside WorkbenchPage with a browser',
    )
  return (
    <BrowserView
      id={params.browserId}
      url={params.url}
      source={props.browser}
      panel={api}
    />
  )
}

function SettingsPanel() {
  const props = useContext(PageProps)
  if (!props?.settings)
    throw new Error(
      'SettingsPanel renders only inside WorkbenchPage with settings',
    )
  return (
    <SettingsView
      source={props.settings}
      profiles={props.terminalProfiles}
      defaultProfile={props.defaultTerminalProfile}
      terminalApps={props.externalTerminals}
      layers={props.settingsLayers}
    />
  )
}

function openWelcome(event: DockviewReadyEvent) {
  const params: EditorTabParams = { kind: 'welcome' }
  event.api.addPanel({
    id: 'welcome',
    component: 'welcome',
    title: 'Welcome',
    params,
  })
}
