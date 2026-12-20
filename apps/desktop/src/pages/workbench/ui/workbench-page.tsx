import { usePluginNotices } from './settings/use-plugin-notices'
import { gotoLine } from '@codemirror/search'
import { EditorView } from '@codemirror/view'
import { Navigation } from '../model/navigation'
import { displayPath, worktreeName } from '../model/display-path'
import type {
  DockviewApi,
  DockviewReadyEvent,
  DockviewGroupPanel,
  IDockviewPanel,
  IDockviewPanelProps,
} from 'dockview-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Download,
  FolderOpen,
  GitBranch,
  Laptop,
  Search,
  Server,
  Settings,
} from 'lucide-react'
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import type { TerminalSession } from '@/shared/api'
import { readPixelToken } from '@/shared/lib'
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
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  TooltipProvider,
  usePanelRef,
} from '@/shared/ui'
import { ActivityAction, ActivityBar } from './activity-bar/activity-bar'
import { EditMenu } from './edit-menu'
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
  openReview,
  showPreview,
  openSettings,
  openTerminals,
  openWelcome,
  restoreTabs,
  moveEntry,
  filePanelId,
  terminalPanelId,
  workspaceState,
} from './editor-area/tabs'
import { PageProps, type WorkbenchPageProps } from './page-props'
import { ExplorerView } from './explorer/explorer-view'
import { SideBar } from './side-bar/side-bar'
import { NameDialog } from './name-dialog/name-dialog'
import type { SettingsRequest } from '../model/settings'
import { AgentFiles } from './agents/agent-files'
import { Agents } from './agents/agents'
import { MailView } from './mail/mail-view'
import { SourceControl } from './source-control/source-control'
import { SearchView } from './search/search-view'
import { focusTab } from './editor-area/focus-tab'
import {
  CommandPalette,
  type PaletteSource,
} from './command-palette/command-palette'
import { COMMAND_PALETTE_SHORTCUT } from '../model/commands'
import { menusFor, type CommandEntry } from '../model/menus'
import { findInActiveEditor } from './editor/find'
import { currentEngineName } from '../model/engines'
import { CloseDialog } from './editor-area/close-dialog'
import { StatusBar, type StatusItem } from './status-bar/status-bar'
import { MenuBar } from './title-bar/menu-bar'
import { TitleBar } from './title-bar/title-bar'
import { useLayout } from '../model/layout'
import {
  CloseGuard,
  CloseGuardContext,
  type CloseRequest,
} from '../model/close-guard'
import { languageChoices, languageOf } from '../model/languages'
import { isDocument } from '../model/documents'
import { mediaKind } from '../model/media'
import { localKey, hasModal } from '../model/command-input'
import { LiveDocuments, isMarkdown, TabActions } from '../model/tab-actions'
import {
  entryOfNodeId,
  worktreeOfNode,
  type ExplorerRepository,
} from '../model/explorer'
import { worktreeOf } from '../model/terminal-owner'
import { ChangesContext, useReadAfterChanges } from '../model/changes'
import { useWorkbenchCommands } from '../model/use-workbench-commands'
import { useFocusRescue } from '../model/use-focus-rescue'
import { useNarrowWindow } from '../model/use-narrow-window'
import { useRegionShortcuts } from '../model/use-region-shortcuts'
import { useTabMenuKeys } from '../model/use-tab-menu-keys'
import { views } from '../model/views'
import { JournalContext, WorkspaceJournal } from '../model/workspace-journal'
import { parseTabs, tabOf } from '../model/workspace-tabs'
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
  review: FilePanel,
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
  const windowButtons = platform === 'macos' && !!windowControls && !fullscreen
  // An explicit tab close asks about its edits. Leaving the workspace
  // instead waits for the backup of every open editor.
  const [closeRequest, setCloseRequest] = useState<CloseRequest>()
  const [guard] = useState(() => new CloseGuard(setCloseRequest))
  const [ownJournal] = useState(() => new WorkspaceJournal())
  const journal = props.journal ?? ownJournal
  const [backupError, setBackupError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  useLayoutEffect(() => {
    journal.onFailure(setBackupError)
    guard.configure(props.workspace ? journal.flush : undefined, (error) =>
      setActionError(String(error)),
    )
  }, [journal, guard, props.workspace])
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
  const [settingsAsked, setSettingsAsked] = useState<SettingsRequest>()
  const [browserAsked, setBrowserAsked] = useState(0)
  const [terminalAsked, setTerminalAsked] = useState<{
    session: TerminalSession
  }>()
  const onOpenSettings =
    props.onOpenSettings ??
    (props.settings ? () => setSettingsAsked({}) : undefined)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const { engines } = props
  const queryCache = useQueryClient()
  useEffect(
    () =>
      engines?.access?.subscribe?.(() => {
        void queryCache.invalidateQueries({ queryKey: ['engines'] })
        void queryCache.invalidateQueries({ queryKey: ['local-access'] })
      }),
    [engines, queryCache],
  )
  const engineList = useQuery({
    queryKey: ['engines'],
    queryFn: () => engines!.list(),
    enabled: engines !== undefined,
  })
  // Wait for the engine list before offering actions on this computer.
  const local = !engines || engineList.data?.current === null
  const engine = engineList.data?.current ?? 'local'
  const pluginStatus = usePluginNotices(
    local ? props.agentHome : undefined,
    props.mail,
    props.workspace?.key,
  )
  const { agentUsage } = props
  // Refresh a cached report on an engine event even when another view is open.
  // An event never starts a first read for an agent the user has not viewed.
  useEffect(
    () =>
      agentUsage?.subscribe((agent) => {
        void queryCache.invalidateQueries({
          queryKey: ['agent-usage', engine, agent],
          refetchType: 'all',
        })
      }),
    [agentUsage, engine, queryCache],
  )
  const openExternalTerminal = local ? props.onOpenExternalTerminal : undefined
  const engineItem: StatusItem[] = engines
    ? [
        {
          id: 'engine',
          label: currentEngineName(engineList.data),
          icon: engineList.data?.current ? Server : Laptop,
          description: props.engineVersion
            ? 'Engine v' + props.engineVersion
            : 'the engine of the app',
          onClick: props.settings ? () => runCommand('engines') : undefined,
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
  const narrow = useNarrowWindow(setSideBarOpen)
  // Wait for the workspace backup before an update restarts the app.
  const { updates } = props
  const update = useQuery({
    queryKey: ['update'],
    queryFn: () => updates!.check(),
    enabled: updates !== undefined,
    staleTime: Infinity,
  })
  const [installing, setInstalling] = useState(false)
  const [updateProblem, setUpdateProblem] = useState<string>()
  const editor = useRef<DockviewApi | undefined>(undefined)
  const [documents] = useState(() => new LiveDocuments())
  const [palette, setPalette] = useState<'commands' | 'files' | 'language'>()
  const worktrees = [
    ...new Set(
      repositories?.flatMap((repo) => repo.worktrees.map((tree) => tree.path)),
    ),
  ]
  const listFiles =
    props.files && worktrees.length ? props.explorer?.searchFiles : undefined
  const [active, setActive] = useState<{
    panel: IDockviewPanel
    dock: DockviewApi
    kind?: string
  }>()
  // The place of the last tab or Explorer row that the user chose: New
  // terminal and the external terminal start in its worktree.
  const [chosen, setChosen] = useState<{
    worktree?: string
    session?: string
  }>()
  const viewed = worktreeOf(
    chosen?.worktree ??
      props.terminals?.find(({ id }) => id === chosen?.session)?.folder,
    worktrees,
  )
  const hotkeys = settings.data?.hotkeys
  // The commands of the window, with the names and the shortcuts that the
  // menus and the palette show; the palette lists those with a handler.
  const command = (
    id: string,
    name: string,
    run: (() => void) | undefined,
    shortcut?: string,
  ): CommandEntry[] => [{ id, name, run, shortcut: hotkeys?.[id] ?? shortcut }]
  const activePanel = active?.panel
  const activeId = activePanel?.id
  const activeUnsaved = useSyncExternalStore(guard.subscribe, () =>
    activeId === undefined ? false : guard.has(activeId),
  )
  const closeWindow = windowControls?.close
  const file = tabOf(activePanel?.params)
  const markdown =
    file &&
    (file.kind === 'file' || file.kind === 'preview') &&
    isMarkdown(file.path)
      ? file
      : undefined
  const togglePreview = markdown
    ? () => {
        const api = active?.dock
        if (!api) return
        if (markdown.kind === 'preview') {
          openFile(api, markdown.worktree, markdown.path)
          guard.release(activePanel, 'preview-hidden')
        } else showPreview(api, markdown.worktree, markdown.path)
      }
    : undefined
  const associations = settings.data?.associations
  const code =
    file &&
    (file.kind === 'diff' ||
      (file.kind === 'file' && !mediaKind(file.path) && !isDocument(file.path)))
      ? file
      : undefined
  const chooseMode = code ? () => setPalette('language') : undefined
  const navigation = useMemo(
    () => new Navigation(props.workspace?.key),
    [props.workspace?.key],
  )
  const instruction = active?.kind === 'file' && !file
  const textFile = (code?.kind === 'file' || instruction) && activePanel
  const table = [
    ...command(
      'go-to-line',
      'Go to line',
      textFile
        ? () => {
            const host =
              textFile.view.content.element.querySelector<HTMLElement>(
                '.cm-editor',
              )
            const view = host && EditorView.findFromDOM(host)
            if (view) gotoLine(view)
          }
        : undefined,
      'ctrl+g',
    ),
    ...command(
      'go-back',
      'Go back',
      textFile && active
        ? () => returnToPrevious(navigation, worktrees, active.dock)
        : undefined,
      'ctrl+alt+b',
    ),
    ...command('language-mode', 'Change language mode', chooseMode),
    ...command(
      'markdown-preview',
      'Toggle Markdown preview',
      togglePreview,
      'ctrl+shift+v',
    ),
    ...command(
      'markdown-split',
      'Open Markdown preview to the side',
      markdown?.kind === 'file'
        ? () => {
            if (active?.dock)
              showPreview(active?.dock, markdown.worktree, markdown.path, true)
          }
        : undefined,
    ),
    ...command(
      'quick-open',
      'Quick Open',
      listFiles && (() => setPalette('files')),
      'mod+p',
    ),
    ...command(
      'new-window',
      'New window',
      windowControls
        ? () => {
            void windowControls
              .newWindow()
              .catch((error: unknown) =>
                setActionError(
                  error instanceof Error ? error.message : String(error),
                ),
              )
          }
        : undefined,
      'mod+shift+n',
    ),
    ...command('new-project', 'New project…', onNewProject, 'mod+n'),
    ...command('open-folder', 'Open folder…', onOpenFolder, 'mod+o'),
    ...command('open-workspace', 'Open workspace…', onOpenWorkspace),
    ...command('add-project', 'Add project to workspace…', props.onAddProject),
    ...command(
      'new-terminal',
      'New terminal',
      props.onNewTerminal && (() => props.onNewTerminal?.(viewed)),
      'mod+shift+t',
    ),
    ...((props.terminalProfiles?.length ?? 0) > 1
      ? (props.terminalProfiles ?? []).flatMap((profile) =>
          command(
            `new-terminal-${profile}`,
            `New terminal: ${profile}`,
            props.onNewTerminalWith &&
              (() => props.onNewTerminalWith?.(profile, viewed)),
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
      'Engine settings',
      engines &&
        props.settings &&
        (() => setSettingsAsked({ category: 'engine' })),
    ),
    ...command(
      'new-browser-tab',
      'New browser tab',
      props.browser && (() => setBrowserAsked((count) => count + 1)),
    ),
    ...command(
      'open-external-terminal',
      'Open in external terminal',
      openExternalTerminal && (() => openExternalTerminal(viewed)),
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
      code || instruction ? () => void findInActiveEditor() : undefined,
      'mod+f',
    ),
    ...command(
      'command-palette',
      'Command palette',
      () => setPalette('commands'),
      COMMAND_PALETTE_SHORTCUT,
    ),
  ]

  const [removing, setRemoving] = useState(false)
  const [terminalFocused, setTerminalFocused] = useState(false)
  const [recording, setRecording] = useState(false)
  const { commands, runCommand, action } = useWorkbenchCommands(
    platform,
    table,
    removing || installing,
    activePanel,
    props.workspace?.key,
  )
  // macOS processes menu accelerators before the web view gets the key.
  const menus = menusFor(
    platform,
    platform !== 'macos'
      ? table
      : table.map((entry) =>
          recording || (terminalFocused && entry.shortcut?.startsWith('ctrl+'))
            ? { ...entry, shortcut: undefined }
            : entry,
        ),
  )
  const menusKey = JSON.stringify(menus)
  const menuBarSource = props.menuBar
  useEffect(() => {
    if (!menuBarSource) return
    const update = () => menuBarSource.set(JSON.parse(menusKey))
    update()
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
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
    if (!terminalAsked || !editor.current) return
    openTerminals(editor.current, [terminalAsked.session])
    const panel = editor.current.getPanel(
      terminalPanelId(terminalAsked.session.id),
    )
    if (panel) focusTab(panel)
  }, [terminalAsked])
  useEffect(() => {
    if (!props.requestedTerminal) return
    const panel = editor.current?.getPanel(
      terminalPanelId(props.requestedTerminal),
    )
    if (panel) focusTab(panel)
  }, [props.requestedTerminal])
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
            setInstalling(true)
            void guard
              .confirmAll()
              .then((confirmed) => (confirmed ? updates?.install() : undefined))
              .finally(() => setInstalling(false))
              .catch((thrown: unknown) =>
                setUpdateProblem(
                  thrown instanceof Error ? thrown.message : String(thrown),
                ),
              )
          },
        },
      ]
    : []
  useReadAfterChanges(props.changes)
  const canDiff = props.files?.head !== undefined
  const onKillTerminal = props.onKillTerminal
  useEffect(
    () => guard.endTerminalsWith(onKillTerminal),
    [guard, onKillTerminal],
  )
  const tabActions = useMemo(
    () => ({
      review: (tree: string, path: string, comparison: string) => {
        if (editor.current) openReview(editor.current, tree, path, comparison)
      },
      openChanges: canDiff
        ? (worktree: string, path: string) => {
            if (editor.current) openFile(editor.current, worktree, path, 'diff')
          }
        : undefined,
      documents,
      navigation,
      openPreview: (worktree: string, path: string, split?: boolean) => {
        if (editor.current) showPreview(editor.current, worktree, path, split)
      },
    }),
    [canDiff, documents, navigation],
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
  // tab that was active in that group before Welcome or Settings took focus.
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
      openWelcome(event)
      showWorkspace(api)
      openNewTerminals(api)
      const panels = () => setTabIds(new Set(api.panels.map(({ id }) => id)))
      panels()
      const activate = () => {
        const panel = api.activePanel
        setPalette((current) => (current === 'language' ? undefined : current))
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
          },
        )
      }
      activate()
      api.onDidActivePanelChange(activate)
      api.onDidAddPanel(panels)
      api.onDidRemovePanel(panels)
      api.onDidLayoutChange(journal.changed)
      api.onDidRemovePanel(journal.changed)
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
  const keptState = journal.side(workspace?.key) ?? initialState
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
    setRemoving(true)
    try {
      const detached = new Set(journal.detached)
      for (const session of related) detached.add(session.id)
      if ((await props.onRemoveProject?.(repository, [...detached])) === false)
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
      if (choice === 'end')
        for (const session of related) await props.onKillTerminal?.(session.id)
    } catch (error) {
      setActionError(String(error))
    } finally {
      setRemoving(false)
    }
  }
  const activeView =
    views.find((candidate) => candidate.id === view) ?? views[0]
  const explorer = props.explorer
  const hasTree = Boolean(explorer) && (repositories?.length ?? 0) > 0
  const gitTrees = (repositories ?? []).flatMap((repo) =>
    repo.git ? repo.worktrees : [],
  )
  const searchText = hasTree ? explorer?.searchText : undefined
  // A tree and the search take the focus themselves, so their scroll area is
  // not a second tab stop.
  const contentFocusable = !(
    (view === 'explorer' && hasTree) ||
    (view === 'source-control' && gitTrees.length && props.git) ||
    (view === 'search' && searchText)
  )
  useFocusRescue(root, { sideBarOpen, drawer, view, contentFocusable })
  const projectErrors = props.projectErrors ?? []
  function openAgentFile(tree: string | undefined, path: string) {
    if (!editor.current) return
    if (drawer) setSideBarOpen(false)
    openFile(editor.current, tree, path)
  }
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
          <ExplorerView
            key={workspace?.key}
            label="Explorer"
            platform={platform}
            onOpenExternalEntry={local ? props.onOpenExternalEntry : undefined}
            repositories={repositories ?? []}
            source={explorer}
            onMove={async (tree, from, to) => {
              const api = editor.current
              if (!api || !explorer.renameEntry)
                throw new Error('The workspace closed.')
              await moveEntry(api, guard, tree, from, to, explorer.renameEntry)
              navigation.move(tree, from, to)
            }}
            defaultExpanded={props.expandedPaths ?? keptState?.expanded}
            onRemoveRepository={
              props.onRemoveProject && ((repository) => void remove(repository))
            }
            onOpenInTerminal={openExternalTerminal}
            onSelect={(id) =>
              setChosen({ worktree: worktreeOfNode(id, repositories ?? []) })
            }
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
              <Button size="sm" onClick={action('open-folder')}>
                Open folder…
              </Button>
            )}
          </EmptyState>
        ))}
      {view === 'mail' &&
        (workspace && props.mail ? (
          <MailView
            key={scope}
            engineName={currentEngineName(engineList.data)}
            workspace={workspace.key}
            source={props.mail}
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
        (props.listAgents &&
        props.settings &&
        settings.data &&
        (!engines || engineList.data) ? (
          <>
            <Agents
              key={engine}
              engine={engine}
              name={currentEngineName(engineList.data)}
              list={props.listAgents}
              usage={props.agentUsage}
              home={local ? props.agentHome : undefined}
              openInstruction={(path) => openAgentFile(undefined, path)}
              openPlugins={() => {
                if (drawer) setSideBarOpen(false)
                setSettingsAsked({ category: 'plugins' })
              }}
              settings={settings.data}
            />
            {explorer && props.files && (
              <AgentFiles
                key={scope}
                source={explorer}
                repositories={repositories ?? []}
                active={code?.worktree}
                open={openAgentFile}
              />
            )}
          </>
        ) : (
          <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
            Agent settings unavailable
          </p>
        ))}
      {view === 'source-control' &&
        (props.git && gitTrees.length > 0 ? (
          <SourceControl
            key={scope}
            source={props.git}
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
            open={(tree, path, comparison) => {
              if (editor.current) {
                if (drawer) setSideBarOpen(false)
                if (comparison)
                  openReview(editor.current, tree, path, comparison)
                else openFile(editor.current, tree, path)
              }
            }}
          />
        ) : (
          <EmptyState icon={GitBranch} title="No Git repository open" />
        ))}
      {view === 'search' &&
        (searchText ? (
          <SearchView
            key={scope}
            initial={keptState?.search}
            worktrees={(repositories ?? []).flatMap(({ worktrees }) =>
              worktrees.map(({ path }) => ({
                path,
                name: worktreeName(path),
              })),
            )}
            search={searchText}
            replace={explorer?.replaceMatches}
            dirty={(tree, path) =>
              guard.has(filePanelId('file', tree, path)) ||
              guard.has(filePanelId('diff', tree, path))
            }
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
  let paletteSource: PaletteSource | undefined
  if (palette === 'commands') paletteSource = { commands, platform }
  if (palette === 'files' && listFiles) {
    paletteSource = {
      files: {
        source: props.explorer!.id,
        worktrees,
        list: listFiles,
        open: (worktree, path) => {
          if (editor.current && worktrees.includes(worktree)) {
            if (drawer) setSideBarOpen(false)
            openFile(editor.current, worktree, path)
          }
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
          setActive((current) => current && { ...current })
          journal.changed()
          focusTab(activePanel)
        },
      },
    }
  }
  const menuBar = !menuBarSource && platform !== 'macos' && (
    <MenuBar menus={menus} platform={platform} onCommand={runCommand} />
  )
  const sideBar = (
    <SideBar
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
        agentHome: local ? props.agentHome : undefined,
        onOpenFolder: onOpenFolder && action('open-folder'),
        onOpenProject,
        onOpenWorkspace: onOpenWorkspace && action('open-workspace'),
        onOpenRecentWorkspace,
        settingsRequest: settingsAsked,
        pluginNotices: pluginStatus.notices,
        harnesses:
          props.listAgents && (!engines || engineList.data)
            ? {
                engine,
                name: currentEngineName(engineList.data),
                list: props.listAgents,
              }
            : undefined,
        onNewProject: onNewProject && action('new-project'),
        onNewTerminal: props.onNewTerminal && action('new-terminal'),
        // The Start of a harness in Settings opens in the viewed worktree,
        // as New terminal does.
        onNewTerminalWith:
          props.onNewTerminalWith &&
          ((start, worktree = viewed) =>
            props.onNewTerminalWith?.(start, worktree)),
        associations,
        hotkeys,
        terminalScreenReader: settings.data?.terminalScreenReader ?? false,
      }}
    >
      <JournalContext.Provider value={workspace ? journal : undefined}>
        <ChangesContext.Provider value={props.changes}>
          <CloseGuardContext.Provider value={guard}>
            <TabActions.Provider value={tabActions}>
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
                      event.target.closest('button,form input,[role=menuitem]')
                    ) {
                      event.preventDefault()
                      event.stopPropagation()
                    }
                  }}
                  ref={root}
                  className="relative flex h-full bg-chrome text-foreground"
                  data-platform={platform}
                  onFocus={(event) => {
                    setRecording(!!event.target.closest('[data-record-key]'))
                    setTerminalFocused(
                      event.target.closest('[data-terminal]') !== null,
                    )
                  }}
                  onBlur={(event) => {
                    setRecording(false)
                    if (!event.currentTarget.contains(event.relatedTarget))
                      setTerminalFocused(false)
                  }}
                >
                  <ActivityBar
                    platform={platform}
                    showLogo={!windowButtons}
                    activities={views.map((activity) => ({
                      ...activity,
                      shortcut:
                        hotkeys?.['show-' + activity.id] ?? activity.shortcut,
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
                          {props.syncProblem && (
                            <div
                              role="alert"
                              className="flex items-center gap-2 px-3 py-1 text-xs"
                            >
                              <span className="min-w-0 wrap-anywhere">
                                {props.syncProblem.message}
                              </span>
                              {props.syncProblem.retry && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={props.syncProblem.retry}
                                >
                                  Retry
                                </Button>
                              )}
                              {props.syncProblem.dismiss && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={props.syncProblem.dismiss}
                                >
                                  Dismiss
                                </Button>
                              )}
                            </div>
                          )}
                          {backupError && (
                            <div
                              role="alert"
                              className="flex items-center gap-2 px-3 py-1 text-xs text-destructive"
                            >
                              Workspace backup failed. {backupError}
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => void journal.flush()}
                              >
                                Retry
                              </Button>
                            </div>
                          )}
                          {(actionError || props.terminalProblem) && (
                            <div
                              role="alert"
                              className="flex items-center gap-2 px-3 py-1 text-xs text-destructive"
                            >
                              {actionError ?? props.terminalProblem}
                              {actionError && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => setActionError(undefined)}
                                >
                                  Dismiss
                                </Button>
                              )}
                            </div>
                          )}
                          <div className="min-h-0 flex-1">
                            <EditorArea
                              components={panelComponents}
                              onReady={onEditorReady}
                            />
                          </div>
                          <StatusBar
                            start={[...engineItem, ...(status?.start ?? [])]}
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
                                      description: 'Change language mode',
                                      onClick: action('language-mode'),
                                    },
                                  ]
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
                      Remove {removal?.name} from the workspace?
                    </DialogTitle>
                    <DialogDescription>
                      Keep its terminals running on the Welcome tab or end them.
                      Removing the project leaves the folder on disk.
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
                        if (removal) void remove(removal, 'end')
                      }}
                    >
                      End terminals
                    </Button>
                    <Button
                      onClick={() => {
                        if (removal) void remove(removal, 'keep')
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
            </TabActions.Provider>
          </CloseGuardContext.Provider>
        </ChangesContext.Provider>
      </JournalContext.Provider>
    </PageProps.Provider>
  )
}

function returnToPrevious(
  navigation: Navigation,
  worktrees: string[],
  api: DockviewApi,
) {
  const previous = navigation.back(worktrees)
  if (previous)
    openFile(api, previous.worktree, previous.path, 'file', {
      line: previous.line,
      column: previous.column,
      length: 0,
      at: performance.now(),
    })
}
