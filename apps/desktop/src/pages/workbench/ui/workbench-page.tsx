import type {
  DockviewApi,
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
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import type { TerminalSession } from '@/shared/api'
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
import {
  BrowserPanel,
  FilePanel,
  SettingsPanel,
  TerminalPanel,
  WelcomePanel,
} from './editor-area/panels'
import {
  closeWorkspaceTabs,
  openBrowser,
  openFile,
  openSettings,
  openTerminals,
  openWelcome,
  restoreTabs,
  terminalPanelId,
} from './editor-area/tabs'
import { PageProps, type WorkbenchPageProps } from './page-props'
import { ExplorerView } from './explorer/explorer-view'
import { SideBar } from './side-bar/side-bar'
import { NameDialog } from './name-dialog/name-dialog'
import { EnginesDialog } from './engines/engines-dialog'
import { SearchView } from './search/search-view'
import { CommandPalette } from './command-palette/command-palette'
import { COMMAND_PALETTE_SHORTCUT, type Command } from '../model/commands'
import { menusFor, type CommandEntry } from '../model/menus'
import { findInActiveEditor } from './editor/find'
import { currentEngineName } from '../model/engines'
import { CloseDialog } from './editor-area/close-dialog'
import { StatusBar, type StatusItem } from './status-bar/status-bar'
import { MenuBar } from './title-bar/menu-bar'
import { TitleBar } from './title-bar/title-bar'
import { isDialogKey } from '../model/dialog-keys'
import { useLayout } from '../model/layout'
import {
  CloseGuard,
  CloseGuardContext,
  type CloseRequest,
} from '../model/close-guard'
import { TabActions } from '../model/tab-actions'
import { entryOfNodeId } from '../model/explorer'
import { ChangesContext, useReadAfterChanges } from '../model/changes'
import { useActionShortcuts } from '../model/use-action-shortcuts'
import { useEditorShortcuts } from '../model/use-editor-shortcuts'
import { useFocusRescue } from '../model/use-focus-rescue'
import { useNarrowWindow } from '../model/use-narrow-window'
import { useRegionShortcuts } from '../model/use-region-shortcuts'
import { useTabMenuKeys } from '../model/use-tab-menu-keys'
import { useViewShortcuts } from '../model/use-view-shortcuts'
import { EXPLORER_SHORTCUT, views } from '../model/views'
import { captureTabs, parseTabs } from '../model/workspace-tabs'
const sideBarId = 'workbench-side-bar'

/** The content of each panel kind of the editor area. */
const panelComponents: Record<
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
  // Wait for the engine list before offering actions on this computer.
  const local = !engines || engineList.data?.current === null
  const openExternalTerminal = local ? props.onOpenExternalTerminal : undefined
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
            platform={platform}
            onOpenExternalEntry={local ? props.onOpenExternalEntry : undefined}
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
                            components={panelComponents}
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
