import type { TerminalSession } from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type { ZoomStep } from '@/shared/text-size'
import type { CommandEntry } from './menus'
import type { RecentChoice } from './recent-menu'
import {
  bindings,
  commandName,
  shortcutOf,
  type Bindings,
  type CommandId,
} from './shortcuts'
import { macTerminalShortcut } from './terminal-keys'
import { views, type ViewId } from './views'

/** A palette that a command opens. */
export type PaletteKind = 'commands' | 'files' | 'language'

/** A command of the editor that acts on the main editor of the active tab. */
export type EditorAction =
  'go-to-line' | 'line-history' | 'find' | 'replace' | 'toggle-word-wrap'

/** The tabs that a close command closes, from the active tab. */
export type TabsToClose = 'others' | 'right' | 'saved' | 'all'

/** The side of the active tab where Split editor moves it. */
export type SplitSide = 'right' | 'down' | 'left' | 'up'

/** The file of a tab, for the commands of its path. */
export interface PathTarget {
  /** The worktree of the file, or none for a file outside the worktrees. */
  worktree: string | undefined
  path: string
}

/** The commands of the window, which need no tab. */
export interface WindowCommands {
  newWindow?: () => void
  closeWindow?: () => void
  quit?: () => void
  about?: () => void
  settings?: () => void
  engineSettings?: () => void
  checkForUpdates?: () => void
  newBrowserTab?: () => void
  newTextFile: () => void
  keyboardShortcuts: () => void
  palette: (kind: PaletteKind) => void
  showView: (view: ViewId) => void
  toggleSideBar: () => void
  zoom: (step: ZoomStep) => void
}

/** The commands of the workspaces of the window. */
export interface WorkspaceCommands {
  /** The window shows the workspaces of the engine of this computer. */
  local: boolean
  /**
   * The workspace group of the remote engine that the window shows, with the
   * choice of a folder of that engine when its list gives one.
   */
  remote?: { pickFolder?: () => void }
  newProject?: () => void
  openFolder?: () => void
  openWorkspace?: () => void
  switchWorkspace?: () => void
  addProject?: () => void
  revealWorkspace?: () => void
  revealEngine?: () => void
}

/** The commands of the terminals. */
export interface TerminalCommands {
  /** The names of the profiles of the terminals. */
  profiles: readonly string[]
  /** The sessions that have no tab in the window. */
  hidden: readonly TerminalSession[]
  open?: () => void
  openWith?: (profile: string) => void
  show: (session: TerminalSession) => void
  openExternal?: () => void
}

/** The commands of Search and Quick Open. */
export interface SearchCommands {
  /** Search can read the text of the files of the worktrees. */
  text: boolean
  /** Search can replace its matches. */
  replace: boolean
  /** Quick Open can list the files of the worktrees. */
  listFiles: boolean
  /** Shows Search, which takes the selection of the editor as its query. */
  show: (ask: { replace?: boolean; clear?: boolean }) => void
}

/** The commands of the path of a file. */
export interface PathCommands {
  copyPath: (target: PathTarget, relative: boolean) => void
  revealInExplorer: (worktree: string, path: string) => void
  revealInOs?: (worktree: string, path: string) => void
}

/** The active tab: the facts of its content, and its actions. */
export interface ActiveTab {
  /** The kind of the tab, such as `file`, `terminal` or `untitled`. */
  kind?: string
  /** The tab shows a text file (`file`) or a diff in a code editor. */
  code?: 'file' | 'diff'
  /** The code editor of the tab only shows its file. */
  readOnly?: boolean
  /** The tab shows an instruction file of an agent, which no worktree has. */
  instruction: boolean
  /** The tab shows a review of a file. */
  review: boolean
  /** The tab shows a Markdown file, as its text (`file`) or its preview. */
  markdown?: 'file' | 'preview'
  /** The tab is a preview tab. */
  preview: boolean
  /** The tab has unsaved edits. */
  unsaved: boolean
  /** The tab can move to a new group. */
  splittable: boolean
  /** The file of the tab. */
  file?: PathTarget
  edit: (action: EditorAction) => void
  goBack: () => void
  goForward: () => void
  togglePreview: () => void
  splitPreview: () => void
  findInTerminal: () => void
  /** Clears the terminal of the tab, when the tab has a session. */
  clearTerminal?: () => void
  save: () => void
  close: () => void
  step: (by: 1 | -1) => void
  keep: () => void
  togglePin: () => void
  closeTabs: (which: TabsToClose) => void
  move: (by: 1 | -1) => void
  split: (side: SplitSide) => void
}

/** The groups of the editor area. */
export interface EditorGroups {
  /** The editor area has more than one group. */
  split: boolean
  focus: (number: number) => void
  step: (by: 1 | -1) => void
  resetSizes: () => void
  /** Toggles the size of the group of the active tab. */
  toggleSize: () => void
}

/**
 * What the command table reads. An action that the ports of the page do not
 * give is absent; the table decides from the facts which of the others run
 * now.
 */
export interface CommandContext {
  platform: Platform
  hotkeys?: Bindings
  /** The choices of Open Recent. */
  recent: readonly RecentChoice[]
  openRecent: (choice: RecentChoice) => void
  window: WindowCommands
  workspaces: WorkspaceCommands
  terminals: TerminalCommands
  search: SearchCommands
  paths: PathCommands
  /** The active tab, when the window has one. */
  tab?: ActiveTab
  /** The groups of the editor area, when the window has an active tab. */
  groups?: EditorGroups
  /** The number of the closed tabs that Reopen closed tab can open. */
  closedTabs: number
  reopenClosedTab: () => void
}

const sides: readonly SplitSide[] = ['right', 'down', 'left', 'up']
const groupNumbers = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/**
 * The commands of the window, with the names and the shortcuts that the
 * menus and the palette show, and `run` only for each command that the
 * window can do now. The name and the key of each command come from the one
 * table of the commands; a command of a profile or of a terminal has a name
 * of its own.
 */
export function commandTable(context: CommandContext): CommandEntry[] {
  const { platform, hotkeys, window, workspaces, terminals, search } = context
  const { paths, tab, groups } = context
  const entry = (
    id: string,
    name: string,
    run: (() => void) | undefined,
  ): CommandEntry[] => [
    { id, name, run, shortcut: shortcutOf(id, platform, hotkeys) },
  ]
  const command = (id: CommandId, run: (() => void) | undefined) =>
    entry(id, commandName(id), run)
  const textFile =
    tab && (tab.code === 'file' || tab.instruction || tab.kind === 'untitled')
  const code = tab?.code !== undefined
  const edit = (action: EditorAction) => tab && (() => tab.edit(action))
  const file = tab?.file
  const tree = file?.worktree
  return [
    // A choice of a workspace that this window shows runs nothing.
    ...context.recent.map((choice) => ({
      id: choice.id,
      name: choice.name,
      menuOnly: true,
      run:
        choice.entry.window === 'this'
          ? undefined
          : () => context.openRecent(choice),
    })),
    ...command('go-to-line', textFile ? edit('go-to-line') : undefined),
    ...command('go-back', tab?.goBack),
    ...command('go-forward', tab?.goForward),
    ...command('line-history', textFile ? edit('line-history') : undefined),
    ...command(
      'language-mode',
      code ? () => window.palette('language') : undefined,
    ),
    ...command('markdown-preview', tab?.markdown && tab.togglePreview),
    ...command(
      'markdown-split',
      tab?.markdown === 'file' ? tab.splitPreview : undefined,
    ),
    ...command(
      'quick-open',
      search.listFiles ? () => window.palette('files') : undefined,
    ),
    ...command('new-window', window.newWindow),
    ...command('new-project', workspaces.newProject),
    ...command('new-text-file', window.newTextFile),
    // A window of a remote engine opens a folder of that engine.
    ...command(
      'open-folder',
      workspaces.remote
        ? workspaces.remote.pickFolder
        : workspaces.local
          ? workspaces.openFolder
          : undefined,
    ),
    // A workspace file is a file of this computer, of the local engine.
    ...command(
      'open-workspace',
      workspaces.local ? workspaces.openWorkspace : undefined,
    ),
    ...command('switch-workspace', workspaces.switchWorkspace),
    ...command('add-project', workspaces.addProject),
    ...command('new-terminal', terminals.open),
    ...(terminals.profiles.length > 1
      ? terminals.profiles.flatMap((profile) =>
          entry(
            `new-terminal-${profile}`,
            `New terminal: ${profile}`,
            terminals.openWith && (() => terminals.openWith?.(profile)),
          ),
        )
      : []),
    ...terminals.hidden.flatMap((session) =>
      entry(
        `show-terminal-${session.id}`,
        `Show terminal: ${session.title}`,
        () => terminals.show(session),
      ),
    ),
    ...views.flatMap(({ id }) =>
      command(`show-${id}`, () =>
        id === 'search' ? search.show({}) : window.showView(id),
      ),
    ),
    ...command('reveal-workspace', workspaces.revealWorkspace),
    ...command('reveal-engine', workspaces.revealEngine),
    ...command(
      'replace-in-files',
      search.text && search.replace
        ? () => search.show({ replace: true })
        : undefined,
    ),
    ...command(
      'clear-search-results',
      search.text ? () => search.show({ clear: true }) : undefined,
    ),
    ...command('toggle-side-bar', window.toggleSideBar),
    ...command('engines', window.engineSettings),
    ...command('new-browser-tab', window.newBrowserTab),
    ...command('open-external-terminal', terminals.openExternal),
    ...command('settings', window.settings),
    ...command('keyboard-shortcuts', window.keyboardShortcuts),
    ...command('check-for-updates', window.checkForUpdates),
    // On macOS the app menu keeps the About panel of the system; the
    // command adds the engine and Copy.
    ...command('about', window.about),
    ...command('save', tab?.unsaved ? tab.save : undefined),
    ...command('close-tab', tab?.close),
    ...command('next-tab', tab && (() => tab.step(1))),
    ...command('previous-tab', tab && (() => tab.step(-1))),
    ...command('keep-tab-open', tab?.preview ? tab.keep : undefined),
    ...command('toggle-pin-tab', tab?.togglePin),
    ...command('close-other-tabs', tab && (() => tab.closeTabs('others'))),
    ...command('close-tabs-to-right', tab && (() => tab.closeTabs('right'))),
    ...command('close-saved-tabs', tab && (() => tab.closeTabs('saved'))),
    ...command('close-all-tabs', tab && (() => tab.closeTabs('all'))),
    ...command(
      'reopen-closed-tab',
      context.closedTabs ? context.reopenClosedTab : undefined,
    ),
    ...command('copy-path', file && (() => paths.copyPath(file, false))),
    ...command(
      'copy-relative-path',
      file && tree !== undefined ? () => paths.copyPath(file, true) : undefined,
    ),
    ...command(
      'reveal-in-explorer',
      file && tree !== undefined
        ? () => paths.revealInExplorer(tree, file.path)
        : undefined,
    ),
    ...command(
      'reveal-in-os',
      file && tree !== undefined && paths.revealInOs
        ? () => paths.revealInOs?.(tree, file.path)
        : undefined,
    ),
    ...command('move-tab-left', tab && (() => tab.move(-1))),
    ...command('move-tab-right', tab && (() => tab.move(1))),
    ...sides.flatMap((side) =>
      command(
        `split-editor-${side}`,
        groups && tab?.splittable ? () => tab.split(side) : undefined,
      ),
    ),
    ...groupNumbers.flatMap((number) =>
      command(`focus-group-${number}`, groups && (() => groups.focus(number))),
    ),
    ...command('focus-next-group', groups && (() => groups.step(1))),
    ...command('focus-previous-group', groups && (() => groups.step(-1))),
    ...command(
      'reset-editor-group-sizes',
      groups?.split ? groups.resetSizes : undefined,
    ),
    ...command(
      'toggle-editor-group-size',
      groups?.split && tab ? groups.toggleSize : undefined,
    ),
    ...(platform === 'macos'
      ? command('close-window', window.closeWindow)
      : command('exit', window.quit)),
    // Find in a terminal tab opens the find of its terminal
    // (docs/architecture/terminals.md, "Find").
    ...command(
      'find',
      code || tab?.instruction
        ? edit('find')
        : tab?.kind === 'terminal'
          ? tab.findInTerminal
          : undefined,
    ),
    ...command('terminal-clear', tab?.clearTerminal),
    ...command('replace', code && !tab.readOnly ? edit('replace') : undefined),
    ...command(
      'toggle-word-wrap',
      code || tab?.instruction || tab?.review
        ? edit('toggle-word-wrap')
        : undefined,
    ),
    ...command('command-palette', () => window.palette('commands')),
    // A zoom command zooms the terminal with the focus when it runs, and
    // else the windows (docs/architecture/workbench.md, "Zoom").
    ...command('zoom-in', () => window.zoom(1)),
    ...command('zoom-out', () => window.zoom(-1)),
    ...command('zoom-reset', () => window.zoom(0)),
  ]
}

/** Where the focus of the window is, which the menus of macOS follow. */
export interface MenuFocus {
  /** The user records a key in the Keyboard Shortcuts editor. */
  recording: boolean
  textField: boolean
  terminal: boolean
  editor: boolean
}

/**
 * A macOS menu accelerator can take a key that the focused control needs.
 * Leave the terminal its clipboard keys, a text field its text input and
 * Option+Z to text outside a code editor. A native menu shows no chord.
 */
export function menuEntries(
  platform: Platform,
  table: readonly CommandEntry[],
  focus: MenuFocus,
): CommandEntry[] {
  if (platform !== 'macos') return [...table]
  return table.map((entry) =>
    focus.recording ||
    entry.shortcut?.includes(' ') ||
    (focus.textField && entry.id === 'markdown-preview') ||
    (focus.terminal && macTerminalShortcut(entry.shortcut) !== 'workbench') ||
    (!focus.terminal && bindings[entry.id]?.terminal) ||
    (!focus.editor && bindings[entry.id]?.editor)
      ? { ...entry, shortcut: undefined }
      : entry,
  )
}
