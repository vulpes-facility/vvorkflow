import type { RowMove } from '../model/explorer-layout'
import { createContext } from 'react'
import type {
  agentHome,
  ExternalTarget,
  Permission,
  listAgents,
  RemoteFileClass,
  TerminalSession,
  WindowControls,
} from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type { AppAbout } from '../model/about'
import type { UsageSource } from '../model/agent-usage'
import type { LaunchSource } from '../model/agent-launches'
import type { BrowserSource } from '../model/browser'
import type { ChangeSource } from '../model/changes'
import type { EngineSource } from '../model/engines'
import type { AgentActionSource } from '../model/ide-actions'
import type {
  ExplorerRepository,
  ExplorerSource,
  OpenExternalEntry,
} from '../model/explorer'
import type { HarnessSource, TerminalStart } from '../model/harnesses'
import type { MailSource, PagerSources } from '../model/mail'
import type { FileLinkHost } from '../model/file-links'
import type { FileSource, LooseFileSource } from '../model/files'
import type { FileDropSource } from '../model/os-drop'
import type { TransferSource } from '../model/remote-transfers'
import type { MenuBarSource } from '../model/menus'
import type { ConnectionState } from '../model/notices'
import type { PluginNotices } from '../model/plugin-notices'
import type {
  ExternalTerminalApp,
  SettingsLayer,
  Settings,
  SettingsRequest,
  SettingsSource,
} from '../model/settings'
import type { GitSource } from '../model/source-control'
import type { Switching } from '../model/switch-progress'
import type { UpdateSource } from '../model/updates'
import type { WorkspaceJournal } from '../model/workspace-journal'
import type { WorkspaceView } from '../model/workspace-tabs'
import type { WorkspaceList } from '../model/workspace-list'
import type { StatusItem } from './status-bar/status-bar'
import type { TerminalZoom } from './terminal/terminal-view'
import type { WindowContext } from './title-bar/title-bar'
import type { WelcomeProject, WelcomeWorkspace } from './welcome/welcome'

/**
 * The ports of the workbench page: what it reads from the engine, the app
 * core and the system, in groups. `workbench.tsx` builds them once for the
 * app, and the stories build them from their samples. A component takes only
 * the group that it uses. A port that is missing, as in a browser, turns its
 * feature off.
 */
export interface WorkbenchPorts {
  app: AppPort
  connection: ConnectionPort
  engines: EnginePort
  workspaces: WorkspacePort
  files: FilePort
  terminals: TerminalPort
  agents: AgentPort
  settings: SettingsPort
}

/** The app and its window. */
export interface AppPort {
  platform: Platform
  /** The native window. Without it, as in a browser, the title bar has no window buttons. */
  windowControls?: WindowControls
  /** The project and the worktree in the title bar. */
  context?: WindowContext
  /** Reads the facts of the app, the system and the web view, for About vvorkflow. */
  about?: () => Promise<AppAbout>
  /** The third-party notices of the build, which About opens, or `null` for none. */
  notices?: () => Promise<string | null>
  status?: { start?: StatusItem[]; end?: StatusItem[] }
  /**
   * The updates of the app. With it, the page checks for one at start, and
   * the status bar ends with its version, which installs it.
   */
  updates?: UpdateSource
  /** The menu bar of the system, as on macOS. Without it, the title bar holds the menus. */
  menuBar?: MenuBarSource
  /** The pages of the browser tabs. With it, the command New browser tab opens one. */
  browser?: BrowserSource
  /**
   * Opens a link of a Markdown preview or a hyperlink of a terminal outside
   * the app, such as in the browser. Without it, such a link does nothing.
   */
  openLink?: (url: string) => void
}

/** The state of the connection of the window and of its workspace. */
export interface ConnectionPort extends ConnectionState {
  /**
   * The switch of the workspace that runs for `PROGRESS_DELAY` or more,
   * which the status bar shows (`SwitchProgress`).
   */
  switching?: Switching
}

/** The engines of the connection manager and the active one. */
export interface EnginePort {
  /**
   * The engines of the connection manager. With it, the status bar starts
   * with the engine that the app uses, which opens Settings at Engine.
   */
  source?: EngineSource
  /** The message of an engine that did not start, on the Welcome tab. */
  error?: string
  /** The release reported by the active engine during hello. */
  version?: string
  /** The numeric release from hello, without the display label. */
  release?: string
  /** The protocol of the active engine, once it answered hello. */
  protocol?: number
  /** Current hello grants. A token connection has no grant list. */
  permissions?: Permission[] | null
}

/** The projects and the workspaces of the active engine. */
export interface WorkspacePort {
  journal?: WorkspaceJournal
  /** Only for a complete, writable workspace file. */
  moveProject?: (move: RowMove) => Promise<void>
  /** The projects of the projects root, on the Welcome tab. */
  projects: WelcomeProject[]
  /**
   * The current workspace (`docs/architecture.md`, "Workspaces"). When its
   * key changes, the tabs of the last workspace close in the window, and
   * those of this one come back from its state. Without it, the tabs belong
   * to no workspace.
   */
  current?: WorkspaceView
  /** The recent workspaces of the engine, on the Welcome tab. */
  recent?: WelcomeWorkspace[]
  /**
   * The recent workspaces of each engine that a window uses, for the
   * Workspaces view, the Switch workspace list and the status bar.
   */
  list?: WorkspaceList
  /** The projects of the current workspace that did not open, with why. */
  errors?: { project: string; message: string }[]
  /** Opens a recent workspace. */
  openRecent?: (workspace: WelcomeWorkspace) => void
  /** Asks for a workspace file, and opens it. */
  openWorkspace?: () => void
  /** Asks for a folder, and adds it to the current workspace. */
  addProject?: () => void
  /**
   * Adds a folder to the current workspace, or opens it when the window
   * shows no workspace.
   */
  addFolder?: (folder: string) => Promise<void>
  /** Opens a folder or a workspace file of the engine in this window. */
  openPath?: (path: string) => void
  /**
   * Takes the project of a repository of the Explorer away from the current
   * workspace. Without it, the Explorer has no Remove from workspace.
   */
  removeProject?: (
    repository: ExplorerRepository,
    detached: string[],
  ) => void | Promise<boolean>
  openProject?: (project: WelcomeProject) => void
  /**
   * Makes a project with the name that the user gave. When it rejects, the
   * dialog shows the message of the error. The signal aborts when the user
   * closes the dialog before the answer; do not open the project then.
   * Without this handler, the window has no New project action.
   */
  createProject?: (name: string, signal: AbortSignal) => Promise<void>
  openFolder?: () => void
  addWorktree?: () => void
}

/** The files, the folders and the git status of the open worktrees. */
export interface FilePort {
  /**
   * The text files of the open worktrees. With it, a file of the Explorer
   * opens in a tab of the editor area, where the user edits and saves it.
   */
  source?: FileSource
  /**
   * The files outside the open worktrees of the local engine, by the tokens
   * of the terminal links. With it, a window of the local engine opens such
   * a file in a tab after a question.
   */
  loose?: LooseFileSource
  /**
   * The files outside the open worktrees of a remote engine, which a window
   * of that engine only reads.
   */
  remoteLoose?: LooseFileSource
  /**
   * The save dialog of the system, for the save of an untitled tab in a
   * window of the local engine; the dialog asks before it replaces a file.
   *
   * @returns The full path, or none when the user cancels.
   */
  chooseSavePath?: (defaultPath: string) => Promise<string | undefined>
  /** Where the Explorer reads the folders and the git status. */
  git?: GitSource
  /**
   * The changes of the open worktrees. With it, the Explorer, the open files,
   * and the git status read again after each change.
   */
  changes?: ChangeSource
  explorer?: ExplorerSource
  /** The open repositories of the Explorer. Without them, the view shows its empty state. */
  repositories?: ExplorerRepository[]
  /** The worktree and folder ids that the Explorer shows open at the start. */
  expandedPaths?: string[]
  /** The files and folders that the user drops from the system. */
  drops?: FileDropSource
  transfers?: TransferSource
  externalApps?: FileLinkHost['apps']
  /**
   * Opens a file or a folder in another app. The Explorer offers it only
   * while the app uses the local engine; a terminal link of another
   * computer opens a copy of a file through it.
   */
  openExternal?: OpenExternalEntry
  /** Probes a terminal link for a default-app click or a remote menu. */
  remoteClass?: (target: ExternalTarget) => Promise<RemoteFileClass>
  /** Hears each file of the Explorer that opens in a tab. */
  opened?: (id: string) => void
}

/** The terminal sessions and their profiles. */
export interface TerminalPort {
  /**
   * The terminal sessions of the current workspace, such as agents. Each one
   * opens as a tab of the editor area once in the workspace; the command
   * palette shows again a session whose tab the user closed.
   */
  sessions?: TerminalSession[]
  /** A session opened by the user, independent of session list refreshes. */
  requested?: string
  /** The terminal sessions of no workspace, on the Welcome tab. */
  others?: TerminalSession[]
  /** Shows a terminal session of no workspace in the current workspace. */
  show?: (session: TerminalSession) => void
  /**
   * The names of the terminal profiles of the engine. The Settings tab
   * offers them, and with more than one, the command palette has New
   * terminal with each.
   */
  profiles?: string[]
  /**
   * The name of the profile that the operating system names as the shell of
   * the user, which a new terminal starts with no setting.
   */
  defaultProfile?: string
  /**
   * Starts the shell of the user in a new terminal session, in the worktree
   * that the user views (`viewed`) or another one of the workspace.
   */
  open?: (viewed?: string) => void
  /**
   * Open a named profile, or run a user-selected command in a fresh default
   * shell, in the worktree that the user views (`viewed`) or another one.
   */
  openWith?: (start: TerminalStart, viewed?: string) => void
  /**
   * The terminal apps of the computer. With them, the Settings tab has the
   * setting of the external terminal.
   */
  externalApps?: ExternalTerminalApp[]
  /**
   * Opens a folder of the local engine in the external terminal, or the
   * folder of a new terminal with no folder. The command palette and the
   * Explorer offer it only while the app uses the local engine.
   */
  openExternal?: (worktree?: string, path?: string) => void
  /** Ends a terminal session, as the close of a terminal window does. */
  kill?: (sessionId: string) => void | Promise<void>
}

/** The agents of the engine and their Pager. */
export interface AgentPort {
  /**
   * The actions of agents in the workspace. With it, an agent opens a file
   * or a terminal in a background tab, with a notice in the status bar.
   */
  actions?: AgentActionSource
  mail?: MailSource
  pager?: PagerSources
  /** Detect programs on the connected engine without launching them. */
  list?: typeof listAgents
  home?: typeof agentHome
  usage?: UsageSource
  /** The launch policy and the catalog of the models of the engine. */
  launches?: LaunchSource
}

/** The settings of the app and of the workspace. */
export interface SettingsPort {
  /**
   * The settings of the app. With it, `mod+,` and the Settings button open
   * the Settings tab, and the terminals follow their screen reader mode.
   */
  source?: SettingsSource
  /**
   * The layers of the terminal profile under the app: the current workspace
   * and its projects, each with its own control on the Settings tab.
   */
  layers?: SettingsLayer[]
  open?: () => void
}

// Each group has its own context, so that a panel of the editor area, which
// dockview renders, renders again only when a group that it reads changes.

export const AppPorts = createContext<AppPort>({ platform: 'linux' })
export const EnginePorts = createContext<EnginePort>({})
export const WorkspacePorts = createContext<WorkspacePort>({ projects: [] })
export const FilePorts = createContext<FilePort>({})
export const TerminalPorts = createContext<TerminalPort>({})
export const AgentPorts = createContext<AgentPort>({})
export const SettingsPorts = createContext<SettingsPort>({})

/** The state of the page that the panels of the editor area read. */
export const PanelState = createContext<{
  serverUpdate: boolean
  appearance?: Settings
  /** The language of each file name pattern, from the settings. */
  associations?: Record<string, string>
  /** The keys of the commands, from the settings. */
  hotkeys?: Record<string, string>
  terminalScreenReader: boolean
  /** What the file links of the terminals and the documents do. */
  fileLinks?: FileLinkHost
  /**
   * Saves the text of an untitled tab in a file that the user chooses,
   * and shows the file in its place, or closes the tab after the answer
   * Save of a question before a close (`closing`).
   *
   * @returns Whether the file has the text.
   */
  onSaveUntitled?: (
    panel: string,
    text: string,
    closing: boolean,
  ) => Promise<boolean>
  /** Gets the zoom of the terminal of a tab, or none at the setting. */
  onTerminalZoom?: (tab: string, zoom: TerminalZoom | undefined) => void
}>({ serverUpdate: false, terminalScreenReader: false })

/**
 * The actions and the requests of the page that the Welcome and Settings
 * tabs read: each action belongs to the active tab, so it changes with it,
 * and the other panels do not read them.
 */
export const PageActions = createContext<{
  openFolder?: WorkspacePort['openFolder']
  openProject?: WorkspacePort['openProject']
  openWorkspace?: WorkspacePort['openWorkspace']
  openRecent?: WorkspacePort['openRecent']
  newTerminal?: TerminalPort['open']
  newTerminalWith?: TerminalPort['openWith']
  /** Opens the New project dialog. */
  newProject?: () => void
  settingsRequest?: SettingsRequest
  pluginNotices?: PluginNotices
  harnesses?: HarnessSource
}>({})
