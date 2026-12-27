import { createContext } from 'react'
import type {
  ExternalTarget,
  RemoteFileClass,
  TerminalSession,
  WindowControls,
} from '@/shared/api'
import type { Platform } from '@/shared/lib'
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
import type { TerminalFileHost } from '../model/terminal-files'
import type { FileSource, LooseFileSource } from '../model/files'
import type { FileDropSource } from '../model/os-drop'
import type { MenuBarSource } from '../model/menus'
import type {
  ExternalTerminalApp,
  SettingsLayer,
  Settings,
  SettingsRequest,
  SettingsSource,
} from '../model/settings'
import type { Switching } from '../model/switch-progress'
import type { UpdateSource } from '../model/updates'
import type { WorkspaceJournal } from '../model/workspace-journal'
import type { WorkspaceView } from '../model/workspace-tabs'
import type { WorkspaceList } from '../model/workspace-list'
import type { StatusItem } from './status-bar/status-bar'
import type { WindowContext } from './title-bar/title-bar'
import type { WelcomeProject, WelcomeWorkspace } from './welcome/welcome'

export interface WorkbenchPageProps {
  journal?: WorkspaceJournal
  /**
   * The window restores its connection to the engine, after a probe that
   * did not reach it.
   */
  reconnecting?: boolean
  /**
   * The refusal of the connection that ended the probes of the window, such
   * as by an engine of another protocol, with the action that probes again.
   */
  connectionRefused?: { message: string; retry: () => void }
  baseProblem?: string
  /**
   * The switch of the workspace that runs for `PROGRESS_DELAY` or more,
   * which the status bar shows (`SwitchProgress`).
   */
  switching?: Switching
  terminalProblem?: string
  /** A problem with the workspace file; `info` is a notice, not an error. */
  syncProblem?: {
    message: string
    tone?: 'error' | 'info'
    retry?: () => void
    dismiss?: () => void
  }
  associations?: Record<string, string>
  hotkeys?: Record<string, string>
  platform: Platform
  /** The native window. Without it, as in a browser, the title bar has no window buttons. */
  windowControls?: WindowControls
  /** The project and the worktree in the title bar. */
  context?: WindowContext
  /** The projects of the projects root, on the Welcome tab. */
  projects: WelcomeProject[]
  /** The message of an engine that did not start, on the Welcome tab. */
  engineError?: string
  /** The release reported by the active engine during hello. */
  engineVersion?: string
  /** The numeric release from hello, without the display label. */
  engineRelease?: string
  /** The protocol of the active engine, once it answered hello. */
  engineProtocol?: number
  /**
   * Reads the facts of the app, the system and the web view. With it,
   * About vvorkflow shows them.
   */
  about?: () => Promise<import('../model/about').AppAbout>
  /** The third-party notices of the build, which About opens, or `null` for none. */
  notices?: () => Promise<string | null>
  status?: { start?: StatusItem[]; end?: StatusItem[] }
  /** The open repositories of the Explorer. Without them, the view shows its empty state. */
  repositories?: ExplorerRepository[]
  /** Where the Explorer reads the folders and the git status. */
  git?: import('../model/source-control').GitSource
  explorer?: ExplorerSource
  /** The worktree and folder ids that the Explorer shows open at the start. */
  expandedPaths?: string[]
  /**
   * The terminal sessions of the current workspace, such as agents. Each one
   * opens as a tab of the editor area once in the workspace; the command
   * palette shows again a session whose tab the user closed.
   */
  terminals?: TerminalSession[]
  /** A session opened by the user, independent of session list refreshes. */
  requestedTerminal?: string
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
  /**
   * The recent workspaces of each engine that a window uses, for the
   * Workspaces view, the Switch workspace list and the status bar.
   */
  workspaceList?: WorkspaceList
  /** Asks for a workspace file, and opens it. */
  onOpenWorkspace?: () => void
  /** Asks for a folder, and adds it to the current workspace. */
  onAddProject?: () => void
  /**
   * Adds a folder to the current workspace, or opens it when the window
   * shows no workspace.
   */
  onAddFolder?: (folder: string) => Promise<void>
  /** Opens a folder or a workspace file of the engine in this window. */
  onOpenPath?: (path: string) => void
  /** The files and folders that the user drops from the system. */
  fileDrops?: FileDropSource
  /**
   * Takes the project of a repository of the Explorer away from the current
   * workspace. Without it, the Explorer has no Remove from workspace.
   */
  onRemoveProject?: (
    repository: ExplorerRepository,
    detached: string[],
  ) => void | Promise<boolean>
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
   * The files outside the open worktrees of the local engine, by the tokens
   * of the terminal links. With it, a window of the local engine opens such
   * a file in a tab after a question.
   */
  looseFiles?: LooseFileSource
  /**
   * The save dialog of the system, for the save of an untitled tab in a
   * window of the local engine; the dialog asks before it replaces a file.
   *
   * @returns The full path, or none when the user cancels.
   */
  chooseSavePath?: (defaultPath: string) => Promise<string | undefined>
  /**
   * The changes of the open worktrees. With it, the Explorer, the open files,
   * and the git status read again after each change.
   */
  changes?: ChangeSource
  /**
   * The actions of agents in the workspace. With it, an agent opens a file
   * or a terminal in a background tab, with a notice in the status bar.
   */
  agentActions?: AgentActionSource
  /**
   * The engines of the connection manager. With it, the status bar starts
   * with the engine that the app uses, which opens Settings at Engine.
   */
  engines?: EngineSource
  mail?: import('../model/mail').MailSource
  /** Detect programs on the connected engine without launching them. */
  listAgents?: typeof import('@/shared/api').listAgents
  agentHome?: typeof import('@/shared/api').agentHome
  agentUsage?: import('../model/agent-usage').UsageSource
  /** The launch policy and the catalog of the models of the engine. */
  agentLaunches?: import('../model/agent-launches').LaunchSource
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
  /**
   * Starts the shell of the user in a new terminal session, in the worktree
   * that the user views (`viewed`) or another one of the workspace.
   */
  onNewTerminal?: (viewed?: string) => void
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
  /**
   * Open a named profile, or run a user-selected command in a fresh default
   * shell, in the worktree that the user views (`viewed`) or another one.
   */
  onNewTerminalWith?: (start: TerminalStart, viewed?: string) => void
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
  onOpenExternalTerminal?: (worktree?: string, path?: string) => void
  externalEntryApps?: TerminalFileHost['apps']
  /**
   * Opens a file or a folder in another app. The Explorer offers it only
   * while the app uses the local engine; a terminal link of another
   * computer opens a copy of a file through it.
   */
  onOpenExternalEntry?: OpenExternalEntry
  /** Probes a terminal link for a default-app click or a remote menu. */
  onRemoteFileClass?: (target: ExternalTarget) => Promise<RemoteFileClass>
  /** Ends a terminal session, as the close of a terminal window does. */
  onKillTerminal?: (sessionId: string) => void | Promise<void>
  onOpenProject?: (project: WelcomeProject) => void
  onOpenSettings?: () => void
}

/** The props of the page that the panels of the editor area read. */
type PanelProps = Pick<
  WorkbenchPageProps,
  | 'platform'
  | 'projects'
  | 'engineError'
  | 'engineVersion'
  | 'engines'
  | 'repositories'
  | 'files'
  | 'looseFiles'
  | 'git'
  | 'browser'
  | 'settings'
  | 'settingsLayers'
  | 'workspace'
  | 'terminals'
  | 'otherTerminals'
  | 'onShowTerminal'
  | 'onOpenLink'
  | 'recentWorkspaces'
  | 'agentHome'
  | 'agentUsage'
  | 'agentLaunches'
  | 'terminalProfiles'
  | 'defaultTerminalProfile'
  | 'externalTerminals'
  | 'hotkeys'
  | 'associations'
  | 'onAddWorktree'
>

/**
 * The props of the page that the panels of the editor area read, which
 * dockview renders. It names each field, so that a panel renders again only
 * when one of them changes, not at each render of the page.
 */
export const PageProps = createContext<
  | (PanelProps & {
      serverUpdate: boolean
      appearance?: Settings
      terminalScreenReader: boolean
      /** What the file links of the terminals do in the workspace. */
      terminalFiles?: TerminalFileHost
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
      onTerminalZoom?: (
        tab: string,
        zoom: import('./terminal/terminal-view').TerminalZoom | undefined,
      ) => void
    })
  | null
>(null)

/**
 * The actions and the requests of the page that the Welcome and Settings
 * tabs read: each action belongs to the active tab, so it changes with it,
 * and the other panels do not read them.
 */
export const PageActions = createContext<
  Pick<
    WorkbenchPageProps,
    | 'onOpenFolder'
    | 'onOpenProject'
    | 'onOpenWorkspace'
    | 'onOpenRecentWorkspace'
    | 'onNewTerminal'
    | 'onNewTerminalWith'
  > & {
    /** Opens the New project dialog. */
    onNewProject?: () => void
    settingsRequest?: SettingsRequest
    pluginNotices?: import('../model/plugin-notices').PluginNotices
    harnesses?: HarnessSource
  }
>({})
