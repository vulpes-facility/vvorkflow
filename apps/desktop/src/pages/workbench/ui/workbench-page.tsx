import type {
  DockviewApi,
  DockviewReadyEvent,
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
} from 'react'
import type { TerminalSession, WindowControls } from '@/shared/api'
import { formatShortcut, readPixelToken, type Platform } from '@/shared/lib'
import {
  Button,
  EmptyState,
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
import { StopEngineDialog } from './stop-engine/stop-engine-dialog'
import { EnginesDialog } from './engines/engines-dialog'
import { SearchView } from './search/search-view'
import { SettingsView } from './settings/settings-view'
import { BrowserView } from './browser/browser-view'
import type { BrowserSource } from '../model/browser'
import type { UpdateSource } from '../model/updates'
import type { ExternalTerminalApp, SettingsSource } from '../model/settings'
import { CommandPalette } from './command-palette/command-palette'
import { COMMAND_PALETTE_SHORTCUT, type Command } from '../model/commands'
import { currentEngineName, type EngineSource } from '../model/engines'
import { TerminalView } from './terminal/terminal-view'
import { FileView } from './file/file-view'
import type { Reveal } from './editor/reveal'
import { MarkdownFile } from './file/markdown-file'
import { MediaFile } from './file/media-file'
import { mediaKind } from '../model/media'
import { UnsavedDialog } from './file/unsaved-dialog'
import { StatusBar, type StatusItem } from './status-bar/status-bar'
import { TitleBar, type WindowContext } from './title-bar/title-bar'
import { Welcome, type WelcomeProject } from './welcome/welcome'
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
  /** The terminal sessions, such as agents. Each one opens as a tab of the editor area. */
  terminals?: TerminalSession[]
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
  /** The pages of the browser tabs. With it, the command New browser tab opens one. */
  browser?: BrowserSource
  /**
   * The updates of the app. With it, the page checks for one at start, and
   * the status bar ends with its version, which installs it.
   */
  updates?: UpdateSource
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
  /**
   * Stops the engine of another version that keeps the engine of this app
   * from starting, which ends its terminal sessions. The Welcome tab shows
   * it as an action, which asks first.
   */
  onStopOtherEngine?: () => Promise<void>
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
      askStopOtherEngine?: () => void
      terminalScreenReader: boolean
    })
  | null
>(null)

/**
 * The window of vvorkflow: the activity bar and the side bar at full height,
 * and the title bar, the editor area, and the status bar at their right.
 */
export function WorkbenchPage(props: WorkbenchPageProps) {
  const {
    platform,
    windowControls,
    context,
    status,
    repositories,
    onCreateProject,
    onOpenFolder,
  } = props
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
  const [stopEngineOpen, setStopEngineOpen] = useState(false)
  const askStopOtherEngine = props.onStopOtherEngine
    ? () => setStopEngineOpen(true)
    : undefined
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
  useActionShortcuts(platform, {
    onNewProject,
    onOpenFolder: props.onOpenFolder,
    onNewTerminal: props.onNewTerminal,
    onOpenSettings,
    onCommandPalette: () => setPaletteOpen(true),
  })
  // The commands of the palette: the actions of the window that have a
  // handler, with the names and the shortcuts that the window shows.
  const command = (
    id: string,
    name: string,
    run: (() => void) | undefined,
    shortcut?: string,
  ): Command[] => (run ? [{ id, name, run, shortcut }] : [])
  const commands = [
    ...command('new-project', 'New project…', onNewProject, 'mod+n'),
    ...command('open-folder', 'Open folder…', props.onOpenFolder, 'mod+o'),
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
      'stop-other-engine',
      'Stop other engine…',
      props.engineError ? askStopOtherEngine : undefined,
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
  ]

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
  const getEditor = useCallback(() => editor.current, [])
  // Each close of a panel asks first when the panel has unsaved edits.
  const [closeRequest, setCloseRequest] = useState<CloseRequest>()
  const [guard] = useState(() => new CloseGuard(setCloseRequest))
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
  const tabActions = useMemo(
    () => ({
      onKillTerminal,
      openChanges: canDiff
        ? (worktree: string, path: string) => {
            if (editor.current) openFile(editor.current, worktree, path, 'diff')
          }
        : undefined,
      openPreview: (worktree: string, path: string) => {
        if (editor.current) openFile(editor.current, worktree, path, 'preview')
      },
    }),
    [canDiff, onKillTerminal],
  )
  // The window does not close over unsaved edits with no question.
  useEffect(
    () => windowControls?.guardClose(() => guard.confirmAll()),
    [windowControls, guard],
  )
  useTabMenuKeys()
  useRegionShortcuts(root, getEditor)
  // Each session opens as a tab once; the last one is the active tab.
  const terminals = props.terminals
  const latestTerminals = useRef(terminals)
  const onEditorReady = useCallback((event: DockviewReadyEvent) => {
    editor.current = event.api
    openWelcome(event)
    openTerminals(event.api, latestTerminals.current ?? [])
  }, [])
  useEffect(() => {
    latestTerminals.current = terminals
    const api = editor.current
    if (api) openTerminals(api, terminals ?? [])
  }, [terminals])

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
  const sideBarContent = (
    <>
      {view === 'explorer' &&
        (explorer && hasTree ? (
          <ExplorerView
            label="Explorer"
            repositories={repositories ?? []}
            source={explorer}
            defaultExpanded={props.expandedPaths}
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
  const sideBar = (
    <SideBar
      platform={platform}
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
        onNewProject,
        askStopOtherEngine,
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
                        besideWindowButtons={platform === 'macos' && !docked}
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
              {props.onStopOtherEngine && (
                <StopEngineDialog
                  open={stopEngineOpen}
                  onOpenChange={setStopEngineOpen}
                  message={props.engineError}
                  onStop={props.onStopOtherEngine}
                />
              )}
            </TooltipProvider>
            <UnsavedDialog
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
      onNewTerminal={props.onNewTerminal}
      onStopOtherEngine={props.askStopOtherEngine}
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
  const id = `${kind}\0${worktree}\0${path}`
  const open = api.getPanel(id)
  if (open) {
    if (reveal) open.api.updateParameters({ reveal })
    open.api.setActive()
    return
  }
  const name = path.split('/').at(-1) ?? path
  const params: EditorTabParams = { kind, worktree, path, reveal }
  api.addPanel({
    id,
    component: kind,
    title:
      kind === 'diff'
        ? `${name} (changes)`
        : kind === 'preview'
          ? `${name} (preview)`
          : name,
    params,
  })
}

function openTerminals(api: DockviewApi, sessions: TerminalSession[]) {
  for (const session of sessions) {
    const id = `terminal:${session.id}`
    if (api.getPanel(id)) continue
    const params: EditorTabParams = { kind: 'terminal', sessionId: session.id }
    api.addPanel({
      id,
      component: 'terminal',
      title: session.title,
      params,
    })
  }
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
    <BrowserView id={params.browserId} source={props.browser} panel={api} />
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
