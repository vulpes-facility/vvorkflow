import type {
  BrowseFolder,
  FolderListing,
  PickedFolder,
  ShareStatus,
} from '@/shared/api'
import { counted, displayPath } from '@/shared/lib'

/** The window of the app that shows a workspace now. */
export type WorkspaceWindow = 'this' | 'other'

/**
 * One recent workspace of an engine, as the Workspaces view and the Switch
 * workspace list show it (`docs/architecture/workbench.md`, "Workspaces
 * view").
 */
export interface WorkspaceEntry {
  /** The key of the workspace in its engine. */
  key: string
  name: string
  /** The path that opens it: its workspace file, or its one project. */
  path: string
  /** True for a workspace file, which has its own icon. */
  file: boolean
  /** The running terminals of the workspace. */
  terminals: number
  /** The unsaved edits of its last backup, or none when no count is known. */
  drafts?: number
  window?: WorkspaceWindow
  /**
   * What the other devices see of a workspace of the local engine
   * (`docs/architecture/peers.md`, "Shared workspaces"), when it is known.
   */
  sharing?: ShareStatus
}

/** The recent workspaces of one local or remote engine. */
export interface WorkspaceGroup {
  /** The id of a remote engine, or `null` for the local engine. */
  engine: string | null
  /** Whether this window uses the engine. */
  current: boolean
  /** Whether the local engine does not run: the list never starts it. */
  stopped?: boolean
  /** Whether the shown view still asks the engine for its first answer. */
  checking?: boolean
  /**
   * Whether the group shows the last answer of its engine while the view
   * that opens asks again (`docs/architecture/workbench.md`, "Workspaces
   * view", rule 1).
   */
  refreshing?: boolean
  entries: WorkspaceEntry[]
  /** Why the engine gave no list. */
  error?: string
  /** Whether the fix of the error is in Settings > Engine. */
  settings?: boolean
}

/**
 * What a reveal in the Workspaces view gives the focus: the row of the
 * workspace of the window, or the section of the engine of the window.
 */
export type WorkspacesTarget = 'workspace' | 'engine'

/** A request to show the Workspaces view with the focus on its target. */
export interface WorkspacesReveal {
  target: WorkspacesTarget
  /** A new number for each request, so that the view takes each one once. */
  request: number
}

/** The place of the focus of a reveal, in the section of its engine. */
export interface WorkspacesFocus {
  engine: string | null
  /** The key of the row that takes the focus, when the section shows it. */
  row?: string
  /** Whether the section waits for an answer that can bring the row. */
  waiting: boolean
}

/**
 * The focus of a reveal (`docs/architecture/workbench.md`, "Workspaces
 * view", rule 11): the row of the workspace of the window in the section of
 * the engine of the window, else the header of that section, which waits
 * for the row while the section waits for an answer. None when the list
 * has no section of the engine of the window.
 */
export function workspacesFocus(
  groups: readonly WorkspaceGroup[],
  target: WorkspacesTarget,
): WorkspacesFocus | undefined {
  const group = groups.find((each) => each.current)
  if (!group) return undefined
  if (target === 'engine') return { engine: group.engine, waiting: false }
  const answered = !group.checking && !group.stopped && !group.error
  const row = answered
    ? group.entries.find((entry) => entry.window === 'this')?.key
    : undefined
  const loading =
    !group.stopped &&
    !group.error &&
    (group.checking === true || group.refreshing === true)
  return { engine: group.engine, row, waiting: !row && loading }
}

/** One remote picker, bound to its engine for the life of the dialog. */
export interface FolderSource {
  initialPath?: string
  start: () => Promise<FolderListing>
  browse: (request: BrowseFolder) => Promise<FolderListing>
}

/** Only the initial read can fall back to the projects root. */
export function remoteFolderSource(
  currentFolder: string | undefined,
  browse: FolderSource['browse'],
): FolderSource {
  return {
    initialPath: currentFolder ? displayPath(currentFolder) : undefined,
    browse,
    async start() {
      if (!currentFolder) return browse({})
      try {
        return await browse({ path: currentFolder })
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          (error.code === 'permissionDenied' || error.code === 'notFound')
        )
          return browse({})
        throw error
      }
    },
  }
}

/** A workspace and its engine, for each action on it. */
export type WorkspaceAction = (
  group: WorkspaceGroup,
  entry: WorkspaceEntry,
) => Promise<void>

/** A group and one of its rows, as an action gets them. */
export interface WorkspaceRow {
  group: WorkspaceGroup
  entry: WorkspaceEntry
}

/**
 * Runs `run` as one switch of the workspace of the window, with its
 * progress; `current` tells whether no newer switch started since.
 */
export type RunSwitch = <T>(
  name: string,
  run: (current: () => boolean) => Promise<T>,
) => Promise<T>

/** The workspace sections and the actions on their rows. */
export interface WorkspaceList {
  /** The local engine first. */
  groups: WorkspaceGroup[]
  /**
   * Reads the list again, as the view and the list do when they open, and
   * Retry. In the shown view, it also asks the local engine that no window
   * uses whether it runs.
   */
  refresh: () => void
  /**
   * Shows the workspace in this window, with no question: the workspace
   * before keeps its terminals, and its backup keeps its edits. A workspace
   * of another engine loads the window again on that engine, after `ready`
   * writes the backup. A workspace of another window gives the focus to that
   * window, with no backup.
   */
  switchTo: (
    group: WorkspaceGroup,
    entry: WorkspaceEntry,
    ready?: () => Promise<boolean>,
  ) => Promise<void>
  /** Opens the workspace in a new window, or focuses the window that shows it. */
  openInWindow: WorkspaceAction
  /** Takes the workspace out of the recent workspaces of its engine. */
  forget: WorkspaceAction
  /** Hides a workspace of the local engine from the other devices. */
  hide?: WorkspaceAction
  /** Shows a hidden workspace of the local engine to the other devices. */
  show?: WorkspaceAction
  /** Shares a workspace of the local engine with the other devices. */
  share?: WorkspaceAction
  /**
   * Starts the local engine, which does not run; this window stays on its
   * engine, and the list reads again.
   */
  start?: () => Promise<void>
  /**
   * Makes a workspace with this name in the projects root of the engine of
   * the group, and gives its path, which `openFolder` shows. It rejects
   * with the refusal of the engine.
   */
  create?: (group: WorkspaceGroup, name: string) => Promise<string>
  /** Picks a folder of this computer, or none when the user cancels. */
  chooseFolder?: () => Promise<string | undefined>
  /** The remote folder picker never reads the client computer. */
  folderSource?: (engine: string, current: boolean) => FolderSource
  /**
   * Gives the focus to the other window whose workspace is the folder
   * `path` of the engine of the group, with no backup or question before.
   * Resolves whether a window got the focus.
   */
  focusFolder?: (group: WorkspaceGroup, path: string) => Promise<boolean>
  /** Shows the folder `path` of the engine of the group, as `switchTo` does. */
  openFolder?: (
    group: WorkspaceGroup,
    path: string,
    picked?: PickedFolder,
  ) => Promise<void>
}

/**
 * The groups of the list with the local engine first. A window on the local
 * engine gives its group in `groups`; else the shown Workspaces view gives
 * the answer of its probe, `checking` while it waits, and the other places
 * have no local group.
 */
export function withLocal(
  groups: WorkspaceGroup[],
  local: WorkspaceGroup | 'checking' | undefined,
): WorkspaceGroup[] {
  if (!local || groups.some((group) => group.engine === null)) return groups
  const first: WorkspaceGroup =
    local === 'checking'
      ? { engine: null, current: false, checking: true, entries: [] }
      : local
  return [first, ...groups]
}

/**
 * Whether the shown Workspaces view reads what the other devices see of the
 * workspaces of the local engine: only while that engine answers, so that
 * the read never starts it and no closed view opens a connection to it.
 */
export function readsSharing(shown: boolean, groups: WorkspaceGroup[]) {
  return (
    shown &&
    groups.some(
      (group) =>
        group.engine === null &&
        !group.error &&
        !group.stopped &&
        !group.checking &&
        !group.refreshing,
    )
  )
}

/**
 * The group and the row of the workspace of `entry` for an action on it:
 * the row of the same workspace in `group`, also for an entry of an older
 * list, as a menu that stayed open keeps; or, while the group shows the last
 * answer of its engine, the ones of the fresh `answer` of that engine, with
 * the windows of now (`docs/architecture/workbench.md`, "Workspaces view",
 * rule 4). Rejects with the error of the engine, or when the workspace left
 * its list.
 */
export async function freshEntry(
  group: WorkspaceGroup,
  entry: WorkspaceEntry,
  answer: (engine: string | null) => Promise<WorkspaceGroup | undefined>,
): Promise<WorkspaceRow> {
  const fresh = group.refreshing ? await answer(group.engine) : group
  if (fresh?.error) throw new Error(fresh.error)
  if (fresh?.stopped) throw new Error('The engine does not run.')
  const found = fresh?.entries.find((item) => item.key === entry.key)
  if (!fresh || !found)
    throw new Error(`${entry.name} is no longer a recent workspace.`)
  return {
    group: fresh,
    entry: found.sharing ? found : { ...found, sharing: entry.sharing },
  }
}

/** The steps of a switch of the window to a workspace, which the app gives. */
export interface SwitchSteps {
  /** The fresh answer of an engine, which `freshEntry` waits for. */
  answer: (engine: string | null) => Promise<WorkspaceGroup | undefined>
  /** Runs one switch with its progress. */
  runSwitch: RunSwitch
  /** Gives the focus to the window that shows the workspace. */
  focus: WorkspaceAction
  /**
   * Writes the backup of this window, or asks about its edits; false stops
   * the switch.
   */
  ready: () => Promise<boolean>
  /** Shows the workspace in this window, in the switch that `run` runs. */
  open: (
    group: WorkspaceGroup,
    entry: WorkspaceEntry,
    run: RunSwitch,
  ) => Promise<void>
}

/**
 * Switches the window to the workspace of `row`, with the window of now. A
 * row of the last answer of its engine makes one switch of the wait for the
 * fresh answer, the backup and the open, so that a newer switch replaces it
 * and a late answer starts nothing
 * (`docs/architecture/workbench.md`, "Workspaces view", rule 4).
 */
export async function switchToRow(
  shown: WorkspaceGroup,
  row: WorkspaceEntry,
  steps: SwitchSteps,
): Promise<void> {
  const go = async (current: () => boolean, run: RunSwitch) => {
    const { group, entry } = await freshEntry(shown, row, steps.answer)
    if (!current() || entry.window === 'this') return
    if (entry.window === 'other') return steps.focus(group, entry)
    if ((await steps.ready()) && current()) await steps.open(group, entry, run)
  }
  if (!shown.refreshing) return go(() => true, steps.runSwitch)
  await steps.runSwitch(row.name, (current) =>
    go(current, (_name, step) => step(current)),
  )
}

/** The facts of a workspace in words, in the order of its row. */
export function workspaceFacts(entry: WorkspaceEntry): string[] {
  const facts: string[] = []
  if (entry.terminals > 0) facts.push(counted(entry.terminals, 'terminal'))
  if (entry.drafts) facts.push(counted(entry.drafts, 'unsaved edit'))
  if (entry.window === 'this') facts.push('open in this window')
  if (entry.window === 'other') facts.push('open in another window')
  if (entry.sharing === 'hidden') facts.push('hidden from other devices')
  return facts
}

/**
 * Why Remove from recent does nothing for this workspace now, or none: the
 * engine refuses it while a window shows the workspace, while a terminal of
 * it runs, and while it has unsaved edits (`docs/architecture/workspaces.md`,
 * "Workspace", rule 11).
 */
export function forgetBlocked(entry: WorkspaceEntry): string | undefined {
  if (entry.window) return 'A window shows this workspace.'
  if (entry.terminals > 0) return 'A terminal of this workspace runs.'
  if (entry.drafts) return 'This workspace has unsaved edits.'
  return undefined
}

/**
 * The entries of each group for a list of choices, with the place of each
 * after its name: its engine when the app uses more than one, and its
 * window.
 */
export function workspaceChoices(
  groups: readonly WorkspaceGroup[],
  engineName: (engine: string | null) => string,
) {
  const engines = groups.length > 1
  return groups.flatMap((group) =>
    group.entries.map((entry) => ({
      id: choiceId(group, entry),
      name: entry.name,
      detail: [
        engines ? engineName(group.engine) : undefined,
        entry.window === 'this'
          ? 'This window'
          : entry.window === 'other'
            ? 'Other window'
            : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      group,
      entry,
    })),
  )
}

/** The id of a workspace in a list of choices: its engine and its key. */
export function choiceId(group: WorkspaceGroup, entry: WorkspaceEntry) {
  return `${group.engine ?? ''}\0${entry.key}`
}
