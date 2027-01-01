import { createContext, useContext } from 'react'
import type * as Api from '@/shared/api'
import type {
  ChangedPath,
  Recovery,
  SessionHub,
  SessionList,
  Welcome,
  Workspace,
  WorkspaceWatch,
  WorktreeWatch,
} from '@/shared/api'
import type { DraftBook } from './drafts'
import type { createAndroidSettingsStore } from './settings'

/**
 * The ports of the Android UI: each request to the PC, the app core and the
 * system of the phone. The UI and the model reach them only through
 * {@link usePorts}, and `api/ports.ts` builds them, so that a story or a
 * test can give other ones.
 */
export interface Ports {
  /** The requests of the engine of the connected PC. */
  engine: Engine
  /** The PCs of this phone, in the app core. */
  computers: {
    list(): Promise<Computer[]>
    /** Pairs with a PC, and shows each code that the PC asks for. */
    pair(
      attempt: string,
      name: string,
      address: string,
      show: (code: string) => void,
    ): Promise<Computer>
    decide(attempt: string, approve: boolean): Promise<void>
    /** Forgets a PC with its local workspace backups. */
    forget(id: string): Promise<void>
    /** The unsaved drafts that forgetting a PC deletes. Deletes nothing. */
    drafts(id: string): Promise<number>
    connect(computer: Computer): Promise<Connection>
    disconnect(): Promise<void>
    /**
     * Opens the connection to the PC again. The probe of the recovery tells
     * the result.
     */
    resume(): void
  }
  /** The read-only copies of the files of the PC for a viewer of Android. */
  copies: {
    check(target: CopyTarget): Promise<void>
    open(target: CopyTarget, attempt: string): Promise<void>
    cancel(attempt: string): Promise<void>
  }
  /** The workspaces of the PC, with the local backups of their drafts. */
  workspaces: {
    open(path: string, connection: Connection): Promise<Opened>
    /** Reads the projects of a workspace again, and keeps its drafts. */
    load(workspace: Workspace, drafts: DraftBook): Promise<Opened>
  }
  /** The Git state of the worktrees, after the watch of each worktree. */
  git: {
    changes(watch: WorktreeWatch, worktree: string): Promise<ChangedPath[]>
    /** The text in `HEAD` and the text on the PC of a file. */
    diff(
      watch: WorktreeWatch,
      worktree: string,
      path: string,
    ): Promise<{ original: string; current: string }>
  }
  /** This app: its version, its releases and its notices. */
  app: {
    /** The version of this build, which keeps its width until `version` answers. */
    build: string
    version(): Promise<string>
    /** The tag of a release that is newer than this app, or null. */
    checkRelease(): Promise<string | null>
    /** Opens the page of the release with this tag, or the list of releases. */
    openReleasePage(tag?: string): Promise<void>
    dismissedNotice(): string | undefined
    dismissNotice(key: string): void
    thirdPartyNotices(): Promise<string | null>
  }
  /** The system of the phone. */
  system: {
    openLink(url: string): Promise<void>
    onBack: BackListener
  }
  /** The preferences of this phone. */
  settings: SettingsStore
}

/** The requests of the engine that the Android UI sends. */
export type Engine = Pick<
  typeof Api,
  | 'listProjects'
  | 'listRecentWorkspaces'
  | 'listDirectory'
  | 'readFile'
  | 'writeFile'
  | 'searchFiles'
  | 'locateLinks'
  | 'searchText'
  | 'readProjectSettings'
  | 'terminalProfileFromSettings'
  | 'createSession'
>

export type SettingsStore = ReturnType<typeof createAndroidSettingsStore>

/** Calls `back` at each press of Back until the registration ends. */
export type BackListener = (
  back: () => void,
) => Promise<{ unregister(): Promise<void> }>

export interface Computer {
  name: string
  address: string
  id: string
}

export interface CopyTarget {
  id: string
  workspace: string
  worktree: string
  path: string
}

export interface Checkout {
  name: string
  worktree: string
  branch?: string | null
}

export interface Opened {
  workspace: Workspace
  trees: Checkout[]
  drafts: DraftBook
  unavailable: string[]
}

/** What the last probe found: the answer of the PC, or its refusal. */
export interface LinkState {
  readonly welcome: Welcome
  /** The refusal of the last probe, such as for a revoked trust. */
  readonly refused?: unknown
}

/** The link to the PC, which keeps the answer of the last probe. */
export interface Link {
  /** For `useSyncExternalStore`: tells each change of the state. */
  subscribe(listener: () => void): () => void
  snapshot(): LinkState
  /**
   * Calls `restore` after each probe that reaches the PC.
   *
   * @returns The end of the subscription.
   */
  onRestored(restore: () => void): () => void
}

/** The connection to a PC, with the stream of its sessions and watches. */
export interface Connection {
  computer: Computer
  hub: SessionHub
  sessions: SessionList
  watch: WorktreeWatch
  workspaceWatch: WorkspaceWatch
  recovery: Recovery
  link: Link
}

/** The ports of the Android UI, which the root of the app gives. */
export const AndroidPorts = createContext<Ports | null>(null)

export function usePorts(): Ports {
  const ports = useContext(AndroidPorts)
  if (!ports) throw new Error('The Android UI has no ports.')
  return ports
}
