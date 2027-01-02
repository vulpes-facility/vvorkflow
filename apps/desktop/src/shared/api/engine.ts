import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import { protocol } from './protocol.gen.ts'
import { errorText } from '../lib/error-text'
import { serialQueue } from '../lib/timing/serial-queue'

// The types come from `protocol.gen.ts`, which `pnpm generate:protocol` makes
// from the JSON Schema of the Rust crate `vvorkflow-protocol`.
const types = protocol.shape

/** The protocol version of this client, which `hello` sends to the engine. */
export const PROTOCOL_VERSION = 23

/**
 * The params and the value of each method of the engine. The generator types
 * the request union as `any`, so this map gives the types, and a test checks
 * that its methods are those of the schema.
 */
export const methods = {
  hello: { params: types.hello, result: types.welcome },
  'display.snapshot': {
    params: types.read_display,
    result: types.display_snapshot,
  },
  'display.publish': {
    params: types.publish_display,
    result: types.display_version,
  },
  'display.invalidate': {
    params: types.invalidate_display,
    result: types.display_version,
  },
  'project.list': {
    params: types.list_projects,
    result: types.project.array(),
  },
  'project.create': { params: types.create_project, result: types.project },
  'folder.open': { params: types.open_folder, result: types.repository },
  'folder.browse': {
    params: types.browse_folder,
    result: types.folder_listing,
  },
  'directory.list': {
    params: types.list_directory,
    result: types.directory_entry.array(),
  },
  'git.state': { params: types.worktree_ref, result: types.git_state },
  'git.update': { params: types.git_update, result: types.done },
  'git.patch': { params: types.git_patch, result: types.patch },
  'git.snapshot': { params: types.git_snapshot, result: types.file_text },
  'git.history': {
    params: types.git_history,
    result: types.git_commit.array(),
  },
  'git.commitFiles': {
    params: types.git_commit_files,
    result: types.file_list,
  },
  'git.blame': { params: types.git_blame, result: types.attribution },
  'git.status': {
    params: types.read_status,
    result: types.changed_path.array(),
  },
  'session.create': {
    params: types.create_session,
    result: types.session_info,
  },
  'session.list': {
    params: types.list_sessions,
    result: types.session_info.array(),
  },
  'mail.read': {
    params: types.read_mail,
    result: types.mail_snapshot,
  },
  'mail.history': {
    params: types.read_mail_history,
    result: types.mail_history,
  },
  'mail.clear': { params: types.clear_mail_history, result: types.done },
  'agent.usage': {
    params: types.read_agent_usage,
    result: types.agent_usage,
  },
  'agent.list': {
    params: types.list_agents,
    result: types.agent_program.array(),
  },
  'agent.launchPolicy': {
    params: types.read_launch_policy,
    result: types.agent_launch_policy,
  },
  'agent.setLaunchPolicy': {
    params: types.agent_launch_policy,
    result: types.launch_policy_saved,
  },
  // The app core sends the commands of the local engine; no page sends them.
  'agent.setCommands': { params: types.agent_commands, result: types.done },
  'agent.catalog': {
    params: types.read_agent_catalog,
    result: types.agent_catalog.array(),
  },
  'ide.watch': { params: types.watch_ide, result: types.done },
  'session.profiles': {
    params: types.list_profiles,
    result: types.terminal_profile.array(),
  },
  'session.attach': {
    params: types.attach_session,
    result: types.session_info,
  },
  'session.detach': { params: types.session_ref, result: types.done },
  'session.hide': { params: types.session_ref, result: types.done },
  'session.write': { params: types.write_session, result: types.done },
  'session.stageImage': {
    params: types.stage_image,
    result: types.image_stage,
  },
  'session.finishImage': { params: types.finish_image, result: types.done },
  'session.resize': { params: types.resize_session, result: types.done },
  'session.clear': { params: types.session_ref, result: types.done },
  'session.kill': { params: types.session_ref, result: types.done },
  'file.read': { params: types.read_file, result: types.file_text },
  'file.write': { params: types.write_file, result: types.file_version },
  'git.show': { params: types.show_file, result: types.file_text },
  'file.readRange': { params: types.read_range, result: types.file_range },
  'file.readCopyRange': {
    params: types.read_copy_range,
    result: types.copy_range,
  },
  'transfer.list': { params: types.transfer_list, result: types.transfer_page },
  'transfer.read': { params: types.transfer_read, result: types.transfer_part },
  'transfer.readSmall': {
    params: types.transfer_read_small,
    result: types.transfer_files,
  },
  'transfer.abortRead': {
    params: types.transfer_abort_read,
    result: types.done,
  },
  'transfer.mkdir': { params: types.create_directory, result: types.done },
  'transfer.begin': {
    params: types.transfer_begin,
    result: types.transfer_started,
  },
  'transfer.write': { params: types.transfer_write, result: types.done },
  'transfer.commit': { params: types.transfer_commit, result: types.done },
  'transfer.abort': { params: types.transfer_abort, result: types.done },
  'transfer.putSmall': {
    params: types.transfer_put_small,
    result: types.transfer_written,
  },
  'directory.create': { params: types.create_directory, result: types.done },
  'entry.copy': { params: types.rename_entry, result: types.done },
  'entry.rename': { params: types.rename_entry, result: types.done },
  'entry.delete': { params: types.delete_entry, result: types.done },
  'entry.resolve': {
    params: types.resolve_entry,
    result: types.resolved_entry,
  },
  'entry.resolveLoose': {
    params: types.resolve_loose,
    result: types.resolved_entry,
  },
  'entry.locate': { params: types.locate_entry, result: types.located },
  'entry.openLoose': {
    params: types.loose_ref,
    result: types.resolved_entry,
  },
  'entry.closeLoose': { params: types.loose_ref, result: types.done },
  'file.readLoose': { params: types.loose_ref, result: types.file_text },
  'file.writeLoose': { params: types.write_loose, result: types.file_version },
  'file.createLoose': {
    params: types.create_loose,
    result: types.loose_created,
  },
  'worktree.watch': { params: types.watch_worktree, result: types.done },
  'worktree.unwatch': { params: types.worktree_ref, result: types.done },
  'search.files': { params: types.search_files, result: types.file_matches },
  'search.replace': {
    params: types.replace_matches,
    result: types.search_result,
  },
  'search.text': { params: types.search_text, result: types.search_result },
  'search.more': { params: types.search_ref, result: types.search_result },
  'search.cancel': { params: types.search_ref, result: types.done },
  'workspace.open': { params: types.open_workspace, result: types.workspace },
  'workspace.resume': { params: types.resume_workspace, result: types.resumed },
  'workspace.write': { params: types.write_workspace, result: types.workspace },
  'workspace.recent': {
    params: types.list_recent_workspaces,
    result: types.recent_workspace.array(),
  },
  'workspace.saveState': {
    params: types.save_workspace_state,
    result: types.done,
  },
  'workspace.forget': { params: types.forget_workspace, result: types.done },
  shutdown: { params: types.shutdown, result: types.done },
} as const

type Method = keyof typeof methods

export const welcomeSchema = types.welcome
export type Welcome = z.infer<typeof welcomeSchema>
export type Project = z.infer<typeof types.project>
export type Repository = z.infer<typeof types.repository>
export type DirectoryEntry = z.infer<typeof types.directory_entry>
export type ChangedPath = z.infer<typeof types.changed_path>
export type FileText = z.infer<typeof types.file_text>
export type EngineErrorCode = z.infer<typeof types.engine_error>['code']
export type SessionInfo = z.infer<typeof types.session_info>
/** The command language of a session, which a paste of paths quotes for. */
export type SessionShell = NonNullable<SessionInfo['shell']>
export type TerminalPixels = NonNullable<
  z.infer<typeof types.resize_session>['pixels']
>
export type TerminalProfile = z.infer<typeof types.terminal_profile>
export type Workspace = z.infer<typeof types.workspace>
export type ResumeTarget =
  | { kind: 'last' }
  | {
      kind: 'path'
      path: string
      approve?: boolean
      pickedFolderVersion?: string
    }
export type Resumed = z.infer<typeof types.resumed>
export type WorkspaceSettings = z.infer<typeof types.workspace_settings>
export type RecentWorkspace = z.infer<typeof types.recent_workspace>
export type EngineEvent = z.infer<typeof types.event>
/** A change of a watched worktree. */
export interface WorktreeChange {
  worktree: string
  /** The changed paths, or `null` when each path can be new. */
  paths: string[] | null
  /** The names and kinds of the entries stayed the same. */
  listingUnchanged?: boolean
}

/** A request that the engine refused or could not do. */
export class EngineRequestError extends Error {
  readonly code: EngineErrorCode | 'invalidResponse'

  constructor(code: EngineErrorCode | 'invalidResponse', message: string) {
    super(message)
    this.name = 'EngineRequestError'
    this.code = code
  }
}

/** The error of a command of the app core, parsed by the protocol. */
function refusal(thrown: unknown): EngineRequestError {
  const refused = types.engine_error.safeParse(thrown)
  return refused.success
    ? new EngineRequestError(refused.data.code, refused.data.message)
    : new EngineRequestError('invalidResponse', errorText(thrown))
}

/**
 * Sends one request to the engine, and parses its value, because a value
 * from another process can be wrong (the type alone does not check it).
 *
 * @throws {EngineRequestError} With the code of the engine, or with
 *   `invalidResponse` when the value does not match the protocol.
 */
async function request<M extends Method>(
  method: M,
  params: z.input<(typeof methods)[M]['params']>,
  pager?: { engine: string | null },
): Promise<z.output<(typeof methods)[M]['result']>> {
  let value: unknown
  try {
    value = await invoke(pager ? 'pager_request' : 'request', {
      ...pager,
      request: { method, params },
    })
  } catch (thrown) {
    throw refusal(thrown)
  }
  const parsed = methods[method].result.safeParse(value)
  if (!parsed.success)
    throw new EngineRequestError('invalidResponse', parsed.error.message)
  return parsed.data as z.output<(typeof methods)[M]['result']>
}

/**
 * Starts the connection: the engine checks the protocol version of the app.
 *
 * @returns The protocol version and the projects root. Throws
 *   `connectionRefused` when the engine uses another protocol, with both
 *   versions and the side to update, or did not start, for example because
 *   the projects root is not a folder, and `unavailable` when the app core
 *   cannot reach the engine.
 */
export function hello(): Promise<Welcome> {
  return request('hello', { protocol: PROTOCOL_VERSION })
}

const remoteEngine = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string(),
})
const engineList = z.object({
  engines: z.array(remoteEngine),
  current: z.string().nullable(),
  unavailableCredentials: z.array(z.string()).optional(),
  openEngines: z.array(z.string()).optional(),
  remoteEnabled: z.boolean().optional(),
  /** Why the app core cannot read the paired devices, which the list then lacks. */
  pairedProblem: z.string().optional(),
})
/** A remote engine of the connection manager, with no token. */
export type RemoteEngine = z.infer<typeof remoteEngine>
/** The remote engines, and the one that the app uses: `null` for the local engine. */
export type EngineList = z.infer<typeof engineList>

/**
 * Calls a command of the app core, and parses its value, because a value
 * from another process can be wrong.
 *
 * @throws {EngineRequestError} With the code of the refusal of the app core,
 *   or with `invalidResponse` when the refusal or the value does not match
 *   the protocol.
 */
export async function command<T>(
  name: string,
  args: Record<string, unknown>,
  value: z.ZodType<T>,
): Promise<T> {
  let answer: unknown
  try {
    answer = await invoke(name, args)
  } catch (thrown) {
    throw refusal(thrown)
  }
  const parsed = value.safeParse(answer)
  if (!parsed.success)
    throw new EngineRequestError('invalidResponse', parsed.error.message)
  return parsed.data
}

const appSettings = z.object({
  explorerViews: z
    .array(
      z.object({
        engine: z.string(),
        workspace: z.string(),
        repository: z.string(),
        rows: z.array(
          z.object({
            path: z.string(),
            hidden: z.boolean(),
            missing: z.number().optional(),
          }),
        ),
      }),
    )
    .optional(),
  associations: z.record(z.string(), z.string()).optional(),
  agentCommands: z
    .record(
      z.string(),
      z.object({
        program: z.string(),
        args: z.union([z.string(), z.array(z.string())]),
      }),
    )
    .optional(),
  hotkeys: z.record(z.string(), z.string()).optional(),
  colorTheme: z.enum(['system', 'light', 'dark']),
  stopEngineWhenIdle: z.boolean().optional(),
  previewTabs: z.boolean().optional(),
  pagerAgentGrouping: z.enum(['workspace', 'machine', 'none']).optional(),
  editorFontFamily: z.string().nullish(),
  editorFontSize: z.number().nullish(),
  editorLineHeight: z.number().nullish(),
  editorWordWrap: z.boolean().optional(),
  editorTabSize: z.number().nullish(),
  editorWhitespace: z.enum(['none', 'selection', 'trailing', 'all']).optional(),
  terminalFontFamily: z.string().nullish(),
  terminalFontSize: z.number().nullish(),
  terminalLineHeight: z.number().nullish(),
  terminalScrollback: z.number().nullish(),
  terminalDefaultAppExtensions: z.array(z.string()).optional(),
  terminalCursorStyle: z.enum(['block', 'bar', 'underline']).optional(),
  terminalScreenReader: z.boolean(),
  terminalProfile: z.string().nullable(),
  externalTerminal: z.string().nullable(),
  windowZoom: z.number().int().nullish(),
})
/** The settings of the app, which the app core keeps. */
export type AppSettings = z.infer<typeof appSettings>

const layout = z.object({
  view: z.enum([
    'explorer',
    'workspaces',
    'search',
    'source-control',
    'agents',
    'mail',
  ]),
  sideBarOpen: z.boolean(),
})
const baseStatus = z.enum([
  'starting',
  'ready',
  'unavailable',
  'stopped',
  'retired',
])
const bootstrap = z.object({
  settings: appSettings,
  engines: engineList,
  layout: layout.nullable(),
  status: baseStatus,
  display: types.display_snapshot.nullable(),
  overlays: z.array(
    z.object({
      engine: z.string().nullable(),
      key: z.string(),
      window: z.enum(['this', 'other']).nullable(),
      drafts: z.number().int().nonnegative().nullable(),
    }),
  ),
})

export type BaseStatus = z.infer<typeof baseStatus>
export type Bootstrap = z.infer<typeof bootstrap>

const deferred = bootstrap.pick({ layout: true, status: true }).strict()
const surfaceDisplay = bootstrap.pick({ display: true, overlays: true })

export function readSurfaceDisplay(surface: 'engines' | 'workspaces') {
  return command('surface_display', { surface }, surfaceDisplay.nullable())
}

export async function readBootstrap(
  changed: (status: BaseStatus) => void,
): Promise<Bootstrap> {
  const changes = new Channel<unknown>()
  changes.onmessage = (message) => {
    const status = baseStatus.safeParse(message)
    if (status.success) changed(status.data)
  }
  const first = await command(
    'bootstrap',
    { changes },
    z.union([bootstrap, deferred]),
  )
  if ('settings' in first) return first
  const [settings, engines] = await Promise.all([readSettings(), listEngines()])
  return { ...first, settings, engines, display: null, overlays: [] }
}

export function rememberLayout(layout: NonNullable<Bootstrap['layout']>) {
  return invoke<void>('remember_layout', { layout })
}

const aboutApp_ = z.object({
  buildLabel: z.string().optional(),
  version: z.string(),
  debug: z.boolean(),
  system: z.string(),
  arch: z.string(),
  webview: z.string(),
  webviewVersion: z.string().nullable(),
  license: z.string(),
  copyright: z.string(),
  /** The source of the build: the tag of its release or its commit. */
  source: z.string(),
})
/** The app, its build, the system and the web view, for About vvorkflow. */
export type AppAbout = z.infer<typeof aboutApp_>

/** What About vvorkflow shows of this computer, which the app core reads with no network. */
export function aboutApp(): Promise<AppAbout> {
  return command('about_app', {}, aboutApp_)
}

/**
 * The third-party notices of this build, which the app core reads from its
 * bundle with no network, or `null` for a build without them, such as a
 * development build.
 */
export function thirdPartyNotices(): Promise<string | null> {
  return command('third_party_notices', {}, z.string().nullable())
}

/**
 * The version of an update of the app, or `null`: also for an app with no
 * public key of its updates.
 */
export function checkUpdate(): Promise<string | null> {
  return command('check_update', {}, z.string().nullable())
}

/**
 * Downloads and installs the update of the app, which then starts again.
 *
 * @throws {EngineRequestError} `failedPrecondition` when no update is
 *   there, or when a step fails; the app then stays as it is.
 */
export async function installUpdate(): Promise<void> {
  await command('install_update', {}, z.null())
}

/** The settings of the app, or their defaults. */
export function readSettings(): Promise<AppSettings> {
  return command('read_settings', {}, appSettings)
}

// The app core writes the settings off its main thread, where two writes
// can run at the same time and end in either order. Each write of a window
// goes through this one queue: the settings view, the zoom and the Pager
// controls.
const settingsWrites = serialQueue()

/**
 * Applies Explorer actions and a JSON Merge Patch for other settings to
 * the latest app settings, and gives them back.
 * The window sends each change after the answer to the change before it, so
 * that the settings take the changes in the order of the user.
 *
 * @throws {EngineRequestError} `invalidArgument` for a setting that the app
 *   does not have or a value out of its range, and `failedPrecondition` when
 *   the app cannot write them; the old settings then stay.
 */
export function writeSettings(
  patch: Record<string, unknown>,
): Promise<AppSettings> {
  return settingsWrites.run(() =>
    command('write_settings', { patch }, appSettings),
  )
}

const externalTerminal = z.object({
  id: z.string(),
  name: z.string(),
  default: z.boolean(),
})
/** A terminal app of the computer, which opens a folder outside the app. */
export type ExternalTerminal = z.infer<typeof externalTerminal>

/**
 * The terminal apps of the computer, and the default one, as the operating
 * system names them.
 */
export function listExternalTerminals(): Promise<ExternalTerminal[]> {
  return command('external_terminals', {}, externalTerminal.array())
}

/**
 * Opens a folder of the local engine in the terminal app of the settings, or
 * in the default app of the operating system. Without a worktree, only the
 * local engine chooses the projects root.
 *
 * @throws {EngineRequestError} `invalidArgument` for a path that is not a
 *   folder, and `failedPrecondition` when no app is there to open it, or the
 *   app does not start.
 */
export async function openExternalTerminal(
  worktree?: string,
  path = '',
): Promise<void> {
  const folder =
    worktree === undefined ? 'projectsRoot' : { entry: { worktree, path } }
  await command('open_external_terminal', { folder }, z.null())
}

/**
 * What an action in another app opens: an entry of an open worktree, or the
 * loose file of a token that `entry.locate` gave the window.
 */
export type ExternalTarget =
  { worktree: string; path: string } | { token: string }

/**
 * Opens a file in the app that the system assigns to its type, or with the
 * app that the user picks in the chooser of the system, or shows a file or a
 * folder in the file manager.
 */
export type ExternalAction =
  'open' | 'openWith' | 'reveal' | { openWithApp: { app: string } }

const externalApps = z.array(z.object({ name: z.string(), app: z.string() }))

export function externalEntryApps(entry: ExternalTarget) {
  return command('external_entry_apps', { entry }, externalApps)
}
export type ExternalEntryApps = typeof externalEntryApps

/**
 * The app core asks the local engine for the system path of this entry, or
 * opens a checked copy of a file of an engine on another computer.
 */
export async function openExternalEntry(
  target: ExternalTarget,
  action: ExternalAction,
): Promise<void> {
  await command('open_external_entry', { entry: target, action }, z.null())
}

const remoteFileClassSchema = z.enum(['executable', 'macroOffice', 'other'])

/**
 * What a file of another computer is by its name: a program, which never
 * opens here, an office document that can hold macros, or another file.
 */
export type RemoteFileClass = z.infer<typeof remoteFileClassSchema>

/**
 * The app core probes the name, first bytes and execute bit on the window's
 * engine. Terminal links also use this check for a local default-app click.
 */
export function remoteFileClass(
  target: ExternalTarget,
): Promise<RemoteFileClass> {
  return command('remote_file_class', { entry: target }, remoteFileClassSchema)
}

/** Read only the public certificate. Create the identity on first use. */
export function deviceCertificate(): Promise<string> {
  return command('device_certificate', {}, z.string())
}

/** The remote engines of the connection manager, and the one in use. */
export function listEngines(): Promise<EngineList> {
  return command('list_engines', {}, engineList)
}

/**
 * Reads an unavailable credential again, for Pager and for the windows that
 * use the engine. This window loads again when it uses that engine, which
 * then connects with the credential.
 */
export async function authorizeEngine(id: string): Promise<void> {
  const reconnected = await command('authorize_engine', { id }, z.boolean())
  if (reconnected) window.location.reload()
}

/**
 * Adds a remote engine; the app core keeps its token in the credential
 * store of the system, and never gives it back.
 *
 * @throws {EngineRequestError} `invalidArgument` for an empty name, an
 *   invalid address or an invalid token or device certificate;
 *   `failedPrecondition` when the credential store refuses.
 */
export function addEngine(
  name: string,
  address: string,
  token: string,
): Promise<RemoteEngine> {
  return command('add_engine', { name, address, token }, remoteEngine)
}

/**
 * Removes a remote engine with its token, its local workspace backups and its
 * agent commands. The backups go first, so a failure keeps the engine.
 *
 * @throws {EngineRequestError} `failedPrecondition` for the engine in use, or
 * for backups that stay.
 */
export async function removeEngine(id: string): Promise<void> {
  await command('remove_engine', { id }, z.null())
}

/** The unsaved drafts that removing a remote engine deletes. Deletes nothing. */
export async function engineDrafts(id: string): Promise<number> {
  return command('engine_drafts', { id }, z.number().int().nonnegative())
}

/**
 * Opens a link of the Markdown preview outside the app: a web link in the
 * browser, and on desktop a mail link in the mail app. The app core checks
 * the link again.
 *
 * @throws {EngineRequestError} `invalidArgument` for a link that is not an
 *   absolute `http`, `https`, or `mailto` URL, or that has a user name or a
 *   password; `failedPrecondition` when the system opens nothing.
 */
export async function openLink(url: string): Promise<void> {
  await command('open_link', { url }, z.unknown())
}

/**
 * Lists the projects: the folders directly in the projects root.
 *
 * @returns The projects in name order; `git` tells if a project has a `.git`
 *   entry.
 */
export function listProjects(): Promise<Project[]> {
  return request('project.list', {})
}

/**
 * Makes a project: a new, empty folder in the projects root.
 *
 * @returns The project. Throws `invalidArgument` for a name that is not one
 *   plain name, and `failedPrecondition` for a name that the root has already.
 */
export function createProject(name: string): Promise<Project> {
  return request('project.create', { name })
}

/**
 * Opens a folder in the engine. After it, the requests can reach the folder
 * and the admitted worktrees of its repository.
 *
 * @returns The repository and its worktrees; a plain folder has `git: false`.
 */
export function openFolder(path: string): Promise<Repository> {
  return request('folder.open', { path })
}

/** What the paths of links are relative to: `LocateBase` of the protocol. */
export type LinkBase =
  | {
      kind: 'terminal'
      /** The folder that the shell reported last. */
      reported?: string
      /** The session, whose foreground process has a folder. */
      session?: string
      /** The folder where the session started. */
      started?: string
    }
  | { kind: 'document'; worktree: string; path: string }

/** A question for the places of links, among the worktrees of the client. */
export interface LinkPaths {
  base: LinkBase
  paths: readonly string[]
  worktrees: readonly string[]
  /** Whether a file outside the worktrees is a link: only for a click. */
  outside: boolean
}

/** Where the path of a link is: `Location` of the protocol. */
export type Location =
  | {
      kind: 'worktree'
      worktree: string
      path: string
      entry: 'file' | 'folder'
    }
  | { kind: 'loose'; token: string; name: string }
  | { kind: 'missing'; worktree: string; path: string }
  | { kind: 'none' }
  /** The engine did not find the place in time: another question can. */
  | { kind: 'late' }

export type LocateLinks = (links: LinkPaths) => Promise<Location[]>

/** The most paths that the engine takes in one request. */
const MAX_LINK_PATHS = 128

/**
 * Finds where the paths of links are, on the computer of the engine
 * (docs/architecture/files.md, "Paths of links"), in the order of the paths:
 * an entry of one of the worktrees, a file outside them by an opaque token,
 * a path in a worktree with no entry, no link, or no answer in time. The
 * engine alone joins and expands a path, and its answer never holds an
 * absolute one. Since protocol 19, and more than one path since protocol 22.
 */
export const locateLinks: LocateLinks = async ({
  paths,
  worktrees,
  ...rest
}) => {
  const found: Location[] = []
  for (let from = 0; from < paths.length; from += MAX_LINK_PATHS) {
    const { located } = await request('entry.locate', {
      ...rest,
      paths: paths.slice(from, from + MAX_LINK_PATHS),
      worktrees: [...worktrees],
    })
    found.push(...located)
  }
  return found
}

/** Finds where one path is, and rejects when the engine needs too long. */
export async function locateLink(
  locate: LocateLinks,
  { path, ...question }: Omit<LinkPaths, 'paths'> & { path: string },
): Promise<Exclude<Location, { kind: 'late' }>> {
  const [found] = await locate({ ...question, paths: [path] })
  if (found?.kind === 'late')
    throw new Error(`The search for ${path} took too long.`)
  return found ?? { kind: 'none' }
}

/** A bounded part of a file, independent of editable text and its version. */
interface ByteRange {
  offset: number
  length: number
  revision?: string
}

function decodeRange({
  data,
  revision,
  size,
}: z.infer<typeof types.file_range>) {
  const bytes = Uint8Array.from(atob(data), (value) => value.charCodeAt(0))
  return { bytes, revision, size }
}

export function readFileRange(
  worktree: string,
  path: string,
  range: ByteRange,
) {
  return request('file.readRange', { worktree, path, ...range }).then(
    decodeRange,
  )
}

/**
 * The files outside the open worktrees, each by the token that
 * `entry.locate` gave the window (docs/architecture/files.md, "Files outside
 * the worktrees"). The engine answers only on the connection that got the
 * token, and `resolve`, `write` and `create` only for the local app. Since
 * protocol 20, and the reads for a remote window since protocol 22.
 */
export const looseFiles = {
  /** The path of the file of a token on this computer, for the question. */
  async resolve(token: string): Promise<string> {
    return (await request('entry.resolveLoose', { token })).path
  },
  /**
   * Keeps a token for a tab, with no time, until {@link looseFiles.close}.
   *
   * @returns The path of its file on the computer of the engine.
   */
  async open(token: string): Promise<string> {
    return (await request('entry.openLoose', { token })).path
  },
  async close(token: string): Promise<void> {
    await request('entry.closeLoose', { token })
  },
  /** Reads the text of the file of a token that a tab keeps. */
  read(token: string): Promise<FileText> {
    return request('file.readLoose', { token })
  },
  readRange(token: string, range: ByteRange) {
    return request('file.readCopyRange', {
      source: { kind: 'loose', token },
      ...range,
    }).then(decodeRange)
  },
  /**
   * Writes the text of the file of a token that a tab keeps, when the file
   * has the version `expected`.
   *
   * @returns The new version. Throws `conflict` when the file changed since
   *   that read.
   */
  async write(token: string, text: string, expected: string): Promise<string> {
    return (await request('file.writeLoose', { token, text, expected })).version
  },
  /**
   * Makes a new file with the text at an absolute path outside `worktrees`,
   * which the user chose in a save dialog of the system, and keeps its token
   * for a tab, as {@link looseFiles.open} does. Throws `conflict` when a file
   * is there.
   */
  create(
    path: string,
    text: string,
    worktrees: readonly string[],
  ): Promise<{ token: string; name: string; version: string }> {
    return request('file.createLoose', {
      path,
      text,
      worktrees: [...worktrees],
    })
  },
  /**
   * Makes the URL of an image, a video, or a sound of the file of a token,
   * for one state of the file, as {@link mediaUrl} does for a file of a
   * worktree. `name` gives only its media type.
   */
  async mediaUrl(token: string, name: string): Promise<string> {
    const { revision } = await request('file.readCopyRange', {
      source: { kind: 'loose', token },
      offset: 0,
      length: 0,
    })
    const query = new URLSearchParams({ token, name, revision })
    return `${await baseOfMedia()}?${query}`
  },
}

/**
 * Lists one folder of an open worktree: the folders first, then the files.
 *
 * @param path The folder relative to the worktree; empty for the worktree.
 */
export function listDirectory(
  worktree: string,
  path: string,
): Promise<DirectoryEntry[]> {
  return request('directory.list', { worktree, path })
}

/**
 * Reads a PDF or Office document of an open worktree. Only the optional
 * conversion command asks the app core to start LibreOffice.
 *
 * @throws {EngineRequestError} With the code of the app core or of the
 *   engine, such as `notFound`, `invalidArgument` for a type with no
 *   preview, or `tooLarge` for a document of more than 64 MiB.
 */
export async function readDocument(
  worktree: string,
  path: string,
  convertOffice = false,
): Promise<Uint8Array> {
  return new Uint8Array(
    await command(
      'read_document',
      { worktree, path, convertOffice },
      z.instanceof(ArrayBuffer),
    ),
  )
}

/**
 * Reads the text of a file of an open worktree, byte for byte, and its
 * version.
 *
 * @returns The text and the version. Throws `notText` for a file that is not
 *   text, `tooLarge` for a file of more than 4 MiB, and `notFound` for a path
 *   that does not exist.
 */
export function readFile(worktree: string, path: string): Promise<FileText> {
  return request('file.read', { worktree, path })
}

/**
 * Writes the text of a file of an open worktree. With `expected`, the version
 * of the read that the edits started from, it writes only when the file has
 * that version; with none, it makes a new file.
 *
 * @returns The new version. Throws `conflict` when the file changed or is
 *   gone since that read, or when a new file has a name that is there.
 */
export async function writeFile(
  worktree: string,
  path: string,
  text: string,
  expected?: string,
): Promise<string> {
  const written = await request('file.write', {
    worktree,
    path,
    text,
    ...(expected === undefined ? {} : { expected }),
  })
  return written.version
}

/**
 * Reads the text of a file in the commit `HEAD` of an open worktree, for the
 * diff.
 *
 * @returns The text and the version. Throws `notFound` for a file that is
 *   not in that commit, and the errors of {@link readFile}.
 */
export function showFile(worktree: string, path: string): Promise<FileText> {
  return request('git.show', { worktree, path })
}

/**
 * The base of the URLs of the media: the listener of the app core on
 * `127.0.0.1` on WebKitGTK, which plays no video from a custom scheme, or the
 * scheme `vvfile` (`docs/architecture.md`, "Files", "Ranges", rule 7). The
 * app core gives it once for each start.
 */
let mediaBase: Promise<string> | undefined

function baseOfMedia(): Promise<string> {
  const scheme = () => convertFileSrc('', 'vvfile')
  // A refusal or a reply of another shape falls back to the scheme too.
  mediaBase ??= invoke('media_base')
    .then((base) => z.string().nullable().parse(base) ?? scheme())
    .catch(scheme)
  return mediaBase
}

/**
 * Makes the URL of an image, a video, or a sound of an open worktree, for
 * one state of the file (`docs/architecture.md`, "Files", "Ranges", rule 3):
 * it reads the revision first, and the app core then answers the URL with
 * the parts of that revision only.
 *
 * @returns The URL of the scheme `vvfile`, or of the listener of the app
 *   core on WebKitGTK. A file that changes later ends the load of this URL
 *   with an error; make a new URL then.
 */
export async function mediaUrl(
  worktree: string,
  path: string,
): Promise<string> {
  const { revision } = await request('file.readRange', {
    worktree,
    path,
    offset: 0,
    length: 0,
  })
  const query = new URLSearchParams({ worktree, path, revision })
  return `${await baseOfMedia()}?${query}`
}

/**
 * Makes a folder in an open worktree.
 *
 * @throws {EngineRequestError} `conflict` for a name that is there, and
 *   `notFound` when its folder is not there.
 */
export async function createDirectory(
  worktree: string,
  path: string,
): Promise<void> {
  await request('directory.create', { worktree, path })
}

export async function copyEntry(
  worktree: string,
  from: string,
  to: string,
): Promise<void> {
  await request('entry.copy', { worktree, from, to })
}

/**
 * Gives a file, a folder, or a link of an open worktree a new path in it. It
 * never writes over an entry.
 *
 * @throws {EngineRequestError} `conflict` for a new path that is another
 *   entry, and `failedPrecondition` for a new path on another file system.
 */
export async function renameEntry(
  worktree: string,
  from: string,
  to: string,
): Promise<void> {
  await request('entry.rename', { worktree, from, to })
}

/**
 * Moves a file, a folder, or a link of an open worktree to the trash of the
 * machine of the engine. It never deletes for good.
 *
 * @throws {EngineRequestError} `failedPrecondition` when the trash cannot
 *   take the entry, which then stays.
 */
export async function deleteEntry(
  worktree: string,
  path: string,
): Promise<void> {
  await request('entry.delete', { worktree, path })
}

/**
 * Reads the git status of an open worktree.
 *
 * @returns Each changed path; an ignored or untracked folder ends with `/`.
 */
/** A page of the matches of a search. */
export type SearchResult = z.infer<typeof types.search_result>

export function replaceMatches(edit: z.input<typeof types.replace_matches>) {
  return request('search.replace', edit)
}

/**
 * The best files of the open worktrees for the text of Quick Open, at most
 * 100, the best first, each with its worktree, and stops the list before it
 * on the connection.
 *
 * @throws {EngineRequestError} `failedPrecondition` when a newer text
 *   replaced this one.
 */
export function searchFiles(worktrees: string[], query: string) {
  return request('search.files', { worktrees, query })
}

/**
 * Finds a text in the files of an open worktree that git does not ignore,
 * and stops the search before it on the connection.
 *
 * @param signal - Its abort stops the search at once, also while a page is
 *   on its way, and ends the pages: an aborted signal sends no request.
 * @returns Each page of at most 2,000 matches in all, as the engine finds
 *   them, until the last page. A caller that leaves before the last page
 *   stops the search. Throws `invalidArgument` for a query that is empty,
 *   longer than 1,000 characters, or not a valid expression, with the
 *   reason.
 */
export async function* searchText(
  worktree: string,
  query: string,
  options: Omit<z.input<typeof types.search_text>, 'worktree' | 'query'>,
  signal?: AbortSignal,
): AsyncGenerator<SearchResult, void, undefined> {
  if (signal?.aborted) return
  let page = await request('search.text', { worktree, query, ...options })
  // One stop for the search: the abort and the end of the pages share it.
  let stopped: Promise<void> | undefined
  const cancel = () =>
    (stopped ??= request('search.cancel', { search: page.search }).then(
      () => {},
      () => {},
    ))
  const stop = () => void cancel()
  signal?.addEventListener('abort', stop)
  try {
    if (signal?.aborted) return
    yield page
    while (!page.done && !signal?.aborted) {
      page = await request('search.more', { search: page.search })
      if (signal?.aborted) return
      yield page
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    if (!page.done) await cancel()
  }
}

/**
 * Watches an open worktree on the connection of the app core: its changes
 * come on the stream as `worktree.changed`. It is safe to repeat.
 *
 * @returns When the engine watches the worktree, so a read after it loses
 *   no change; also when the system refused the watch, which the engine
 *   writes to its log. Throws `permissionDenied` for a worktree that is not
 *   open.
 */
export async function watchWorktree(
  worktree: string,
  registrationsOnly = false,
): Promise<void> {
  await request('worktree.watch', { worktree, registrationsOnly })
}

export async function unwatchWorktree(worktree: string): Promise<void> {
  await request('worktree.unwatch', { worktree })
}

/**
 * Sends the IDE events of `workspace` to this connection, in place of those
 * of the last watch, or with none ends the watch
 * (`docs/architecture/protocol.md`, "IDE actions of agents").
 */
export async function watchIde(workspace: string | undefined): Promise<void> {
  await request('ide.watch', { workspace })
}

export function readStatus(worktree: string): Promise<ChangedPath[]> {
  return request('git.status', { worktree })
}

/**
 * The folders that the app opens at start: the paths of its command line.
 *
 * A second window starts on Welcome, without reopening the last workspace.
 */
export async function startupFolders(): Promise<string[] | null> {
  const parsed = z
    .array(z.string())
    .nullable()
    .safeParse(await invoke('startup_folders'))
  if (!parsed.success)
    throw new EngineRequestError('invalidResponse', parsed.error.message)
  return parsed.data
}

/**
 * Gives this window the workspace `key`, or none, and the workspaces of
 * `continues` that no other window owns (`docs/architecture/workspaces.md`,
 * "Terminals of a workspace").
 *
 * @returns The keys of `continues` that the window owns now, or `undefined`
 *   when another window owns `key`: that window gets the focus.
 */
export async function claimWorkspace(
  key: string | null,
  continues: readonly string[],
): Promise<string[] | undefined> {
  const kept = await command(
    'claim_workspace',
    { key, continues },
    z.array(z.string()).nullable(),
  )
  return kept ?? undefined
}

const workspaceSection = z.object({
  engine: z.string().nullable(),
  /** Whether this window uses the engine. */
  current: z.boolean(),
  error: z.string().nullable(),
  /** Whether the fix of the error is in Settings > Engine. */
  settings: z.boolean(),
  workspaces: z
    .object({
      key: z.string(),
      name: z.string(),
      file: z.string().nullable(),
      drafts: z.number().int().nonnegative().nullable(),
      terminals: z.number().int().nonnegative(),
      window: z.enum(['this', 'other']).nullable(),
    })
    .array(),
})
/**
 * The recent workspaces of one engine, with
 * the running terminals, the unsaved drafts and the window of each
 * (`docs/architecture/workbench.md`, "Workspaces view").
 */
export type WorkspaceSection = z.infer<typeof workspaceSection>

/** Read one live source. The native app resolves the catalog and credentials. */
export function listWorkspaces(
  engine: string | null,
): Promise<WorkspaceSection> {
  return command('list_workspaces', { engine }, workspaceSection)
}

/**
 * Shows the workspace `key` of another engine (`null` for the local one) in
 * this window: the window that owns it gets the focus, or this window loads
 * again on that engine and opens `path`. Write the backup before.
 */
export async function switchWorkspace(
  engine: string | null,
  key: string,
  path: string,
): Promise<void> {
  const moved = await command(
    'switch_workspace',
    { engine, key, path },
    z.boolean(),
  )
  if (moved) window.location.reload()
}

/**
 * Makes the project `name` in the projects root of the engine `engine`
 * (`null` for the local one).
 *
 * @returns The path of the project, which opens it as a workspace. Throws the
 *   refusal of the engine, such as a name that it has already.
 */
export function createEngineWorkspace(
  engine: string | null,
  name: string,
): Promise<string> {
  return command('create_engine_workspace', { engine, name }, z.string())
}

export type FolderListing = z.infer<typeof types.folder_listing>
export type BrowseFolder = z.infer<typeof types.browse_folder>
export interface PickedFolder {
  version: string
  approve: boolean
}

/** Reads a folder on the selected engine, including one with no window. */
export function browseEngineFolder(
  engine: string,
  folder: BrowseFolder,
): Promise<FolderListing> {
  return command(
    'browse_engine_folder',
    { engine, folder },
    types.folder_listing,
  )
}

/**
 * Gives the focus to the other window whose workspace is the folder `path`
 * of the engine `engine`, with no change of this window.
 *
 * @returns Whether a window got the focus.
 */
export function focusEngineFolder(
  engine: string | null,
  path: string,
): Promise<boolean> {
  return command('focus_engine_folder', { engine, path }, z.boolean())
}

/**
 * Opens the folder `path` of the engine `engine` (`null` for the local one)
 * as a workspace: the window that owns it gets the focus, or this window
 * loads again on that engine and opens it. Write the backup before.
 */
export async function openEngineFolder(
  engine: string | null,
  path: string,
  picked?: PickedFolder,
): Promise<void> {
  const moved = await command(
    'open_engine_folder',
    { engine, path, picked },
    z.boolean(),
  )
  if (moved) window.location.reload()
}

/**
 * Gives the focus to the other window that owns the workspace `key` of an
 * engine (`null` for the local one), with no backup before.
 *
 * @returns Whether a window got the focus.
 */
export function focusWorkspace(
  engine: string | null,
  key: string,
): Promise<boolean> {
  return command('focus_workspace', { engine, key }, z.boolean())
}

/**
 * Opens the workspace `key` of an engine (`null` for the local one) in a new
 * window at `path`, or gives the focus to the window that owns it.
 */
export function openWorkspaceWindow(
  engine: string | null,
  key: string,
  path: string,
): Promise<null> {
  return command('open_workspace_window', { engine, key, path }, z.null())
}

/**
 * Takes the workspace `key` out of the recent workspaces of an engine
 * (`null` for the local one). The engine keeps its state.
 *
 * @throws {EngineRequestError} `failedPrecondition` while a terminal of the
 *   workspace runs, while it has unsaved drafts, or while a workbench shows
 *   it.
 */
export function forgetWorkspace(
  engine: string | null,
  key: string,
): Promise<null> {
  return command('forget_workspace', { engine, key }, z.null())
}

/** A binary frame of a terminal session (docs/architecture.md, "Attach, output, and input"). */
export type SessionFrame =
  | { kind: 'output'; session: string; bytes: Uint8Array; passive?: boolean }
  | {
      kind: 'screen'
      session: string
      columns: number
      rows: number
      bytes: Uint8Array
    }

/** One message of the stream of the engine, and its bytes on the stream. */
export type StreamMessage =
  { event: EngineEvent; size: number } | { frame: SessionFrame; size: number }

/**
 * Splits one message of the channel into the messages of the stream: the app
 * core sends them in batches, each message after its length as 4 bytes in
 * big-endian order (`docs/architecture/protocol.md`, rule 11).
 *
 * @returns Each message in its order, and the bytes after the last one that
 *   are no complete message, if any.
 */
export function splitStreamBatch(data: ArrayBuffer): Uint8Array[] {
  const view = new DataView(data)
  const messages: Uint8Array[] = []
  let at = 0
  while (at + 4 <= data.byteLength) {
    const end = at + 4 + view.getUint32(at)
    if (end > data.byteLength) break
    messages.push(new Uint8Array(data, at + 4, end - at - 4))
    at = end
  }
  if (at < data.byteLength) messages.push(new Uint8Array(data, at))
  return messages
}

/**
 * Reads one message of the stream: a JSON event starts with `{`, and a frame
 * starts with its kind, 0 for output and 1 for a screen.
 *
 * @returns The message, or undefined for bytes that are neither.
 */
export function readStreamMessage(
  bytes: Uint8Array,
): StreamMessage | undefined {
  const size = bytes.byteLength
  if (bytes[0] === 0x7b) {
    let value: unknown
    try {
      value = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      return undefined
    }
    const event = types.event.safeParse(value)
    return event.success ? { event: event.data, size } : undefined
  }
  if (size < 17) return undefined
  const session = String.fromCharCode(...bytes.subarray(1, 17))
  if (bytes[0] === 0 || bytes[0] === 2)
    return {
      frame: {
        kind: 'output',
        session,
        bytes: bytes.subarray(17),
        passive: bytes[0] === 2,
      },
      size,
    }
  if (bytes[0] === 1 && size >= 21) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, size)
    return {
      frame: {
        kind: 'screen',
        session,
        columns: view.getUint16(17),
        rows: view.getUint16(19),
        bytes: bytes.subarray(21),
      },
      size,
    }
  }
  return undefined
}

/**
 * Opens the stream of the engine: the app core sends each event and each
 * frame of the connection on it, in order, in batches. A new stream replaces
 * the last one. The caller MUST tell each message that it took with `acknowledge`,
 * or the app core stops to read the engine after 1 MiB.
 *
 * @param onMessage Gets each message; bytes that are no message are taken
 *   at once.
 */
export async function openStream(
  onMessage: (message: StreamMessage) => void,
): Promise<void> {
  const channel = new Channel<ArrayBuffer>()
  channel.onmessage = (data) => {
    for (const bytes of splitStreamBatch(data)) {
      const message = readStreamMessage(bytes)
      if (message) onMessage(message)
      else acknowledge(bytes.byteLength)
    }
  }
  await invoke('stream', { channel })
}

/** The bytes that the web UI took and did not tell yet. */
let untold = 0
let telling: ReturnType<typeof setTimeout> | undefined

/**
 * Tells the app core that the web UI took `bytes` of the stream. The calls
 * of one moment go as one call.
 */
export function acknowledge(bytes: number): void {
  untold += bytes
  telling ??= setTimeout(() => {
    telling = undefined
    const taken = untold
    untold = 0
    void invoke('ack', { bytes: taken }).catch(() => {})
  }, 0)
}

/**
 * Starts a terminal session: the shell of a profile of the engine, or of its
 * default profile, in an open worktree or in the projects root, for the
 * workspace with the key `workspace`.
 *
 * @returns The session. Throws `invalidArgument` for a size outside 2 to 500
 *   columns and 1 to 200 rows or a profile that the engine does not have,
 *   `permissionDenied` for a worktree that is not open, and
 *   `failedPrecondition` when the shell does not start or the engine has 64
 *   sessions.
 */
export function createSession(
  columns: number,
  rows: number,
  worktree?: string,
  profile?: string,
  workspace?: string,
): Promise<SessionInfo> {
  return request('session.create', {
    columns,
    rows,
    worktree,
    profile,
    workspace,
  })
}

/**
 * Opens a workspace: a workspace file, whose name ends with
 * `.vvorkflow-workspace`, or a folder, which is a workspace of one project.
 * The engine makes it the first of its recent workspaces.
 *
 * `approve` tells that the user asked for this open, so that the engine on
 * this computer shares the workspace with the devices that reach it; the
 * restore of the last workspace leaves it out. A remote engine accepts
 * approval only for a picked folder with the terminal permission.
 *
 * @returns The workspace with its projects, its settings, and the state of
 *   its tabs. Throws `invalidArgument` for a path that is not a workspace
 *   file or a folder, `notFound` for a path that does not exist, and
 *   `permissionDenied` for a remote engine and a workspace that its owner
 *   did not share.
 */
export function openWorkspace(
  path: string,
  approve = false,
  pickedFolderVersion?: string,
): Promise<Workspace> {
  return request('workspace.open', {
    path,
    ...(approve && { approve }),
    ...(pickedFolderVersion !== undefined && { pickedFolderVersion }),
  })
}

// The generated schema cannot check the correspondence between the target,
// the ordered projects and their results.
export async function resumeWorkspace(target: ResumeTarget): Promise<Resumed> {
  const result = await request('workspace.resume', { target })
  const { opened } = result
  const projects = opened?.projects
  if (
    opened === undefined ||
    (!opened && target.kind === 'path') ||
    (projects &&
      ('entries' in projects
        ? projects.entries.length !== opened.workspace.projects.length ||
          projects.entries.some(
            (entry) => 'deferred' in entry && !entry.deferred,
          )
        : !projects.deferred))
  )
    throw new EngineRequestError(
      'invalidResponse',
      'Invalid workspace resume result.',
    )
  return result
}

export function watchWorkspace(path: string): Promise<Workspace> {
  return request('workspace.open', { path, watch: true })
}

/**
 * Writes the projects and the settings of a workspace to a workspace file.
 *
 * @returns The workspace of the file. Throws `invalidArgument` for a name
 *   that does not end with `.vvorkflow-workspace`, and `notFound` for a
 *   folder that does not exist.
 */
export function writeWorkspace(
  path: string,
  projects: string[],
  settings: WorkspaceSettings,
  expectedVersion: Workspace['version'],
): Promise<Workspace> {
  return request('workspace.write', {
    path,
    projects,
    settings,
    expectedVersion,
  })
}

/** Lists the recent workspaces of the engine, the last one that opened first. */
export function listRecentWorkspaces(): Promise<RecentWorkspace[]> {
  return request('workspace.recent', {})
}

/**
 * Keeps the state of the tabs of a workspace in the engine.
 *
 * @throws {EngineRequestError} `tooLarge` for a state of more than 1 MiB as
 *   JSON.
 */
export async function saveWorkspaceState(
  key: string,
  state: unknown,
): Promise<void> {
  await request('workspace.saveState', { key, state })
}

/**
 * Lists the terminal profiles of the engine, with the default profile first
 * when the operating system names one.
 */
export function listProfiles(): Promise<TerminalProfile[]> {
  return request('session.profiles', {})
}

/** The live runs and rooms of the engine, without their messages. */
export function readMail() {
  return request('mail.read', {})
}

export type MailHistoryQuery = z.input<typeof types.read_mail_history>
export type MailHistoryTarget = NonNullable<MailHistoryQuery['target']>

/**
 * The index of the mail history of the engine, or one page of the records of
 * an agent or a room, newest first (docs/architecture/workbench.md, "Pager
 * view").
 */
export function readMailHistory(query: MailHistoryQuery) {
  return request('mail.history', query)
}

/** Clears the history of an agent, of a room, or of the whole engine. */
export async function clearMailHistory(target?: MailHistoryTarget) {
  await request('mail.clear', target ? { target } : {})
}

/** The admin connections of the open windows. The base is always local. */
export function pagerEngines() {
  return command('pager_engines', {}, z.array(z.string()))
}

/** Keep the destination with each read and with the confirmed clear. */
export function pagerRequests(engine: string | null) {
  return {
    read: () => request('mail.read', {}, { engine }),
    history: (query: MailHistoryQuery) =>
      request('mail.history', query, { engine }),
    async clear(target?: MailHistoryTarget) {
      await request('mail.clear', target ? { target } : {}, { engine })
    },
  }
}

/** Locate installed programs on the connected engine without running them. */
export function listAgents() {
  return request('agent.list', {})
}

export type AgentLaunchPolicy = z.infer<typeof types.agent_launch_policy>
export type LaunchPolicySaved = z.infer<typeof types.launch_policy_saved>
export type AgentCatalog = z.infer<typeof types.agent_catalog>

/** The launch policy of the engine (`docs/architecture/limits.md`). */
export function readLaunchPolicy() {
  return request('agent.launchPolicy', {})
}

/**
 * Sends a launch policy to the engine, which keeps it or answers why not at
 * its fields.
 */
export function saveLaunchPolicy(policy: AgentLaunchPolicy) {
  return request('agent.setLaunchPolicy', policy)
}

/** The models and the efforts of the agent programs, read again with `refresh`. */
export function readAgentCatalog(refresh?: boolean) {
  return request('agent.catalog', refresh ? { refresh } : {})
}

export function readAgentUsage(
  agent: z.input<typeof types.read_agent_usage>['agent'],
  refresh = false,
) {
  return request('agent.usage', refresh ? { agent, refresh } : { agent })
}

/** Lists the terminal sessions of the engine, in the order of their start. */
export function listSessions(): Promise<SessionInfo[]> {
  return request('session.list', {})
}

/**
 * Attaches the connection to a session: its screen comes on the stream, then
 * its output. Throws `notFound` for a session that ended.
 */
export function attachSession(
  session: string,
  scrollback?: number,
): Promise<SessionInfo> {
  return request('session.attach', {
    session,
    passiveOutput: true,
    ...(scrollback === undefined ? {} : { scrollback }),
  })
}

/** Detaches the connection from a session, which continues. */
export async function detachSession(session: string): Promise<void> {
  await request('session.detach', { session })
}

/**
 * Hides the terminal of the connection for a session until the next attach:
 * the session sends no output, but its full screen before its end, a
 * snapshot before a query that no other terminal answers, and each title of
 * the program. Throws `notFound` when the connection is not attached, for
 * example to a session of an engine of an earlier version.
 */
export async function hideSession(session: string): Promise<void> {
  await request('session.hide', { session })
}

/** The Base64 of bytes, with padding. */
function base64(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/**
 * Sends input to the program of a session: the text of the keyboard as
 * UTF-8, or, for `binary`, each character as one byte, as xterm.js gives an
 * old mouse report. Throws `failedPrecondition` when the input queue of the
 * session is full.
 */
export async function writeSession(
  session: string,
  data: string,
  binary = false,
): Promise<void> {
  const bytes = binary
    ? Uint8Array.from(data, (character) => character.charCodeAt(0) & 0xff)
    : new TextEncoder().encode(data)
  await request('session.write', { session, data: base64(bytes) })
}

/** A part can be a short write. The native client measures the link. */
export function stageSessionImage(
  session: string,
  upload: string | undefined,
  offset: number,
  total: number,
  part: Uint8Array,
) {
  return request('session.stageImage', {
    session,
    upload,
    offset,
    total,
    data: base64(part),
  })
}

/** Without text this only releases an unfinished upload. */
export async function finishSessionImage(
  session: string,
  upload: string,
  text?: string,
): Promise<void> {
  await request('session.finishImage', { session, upload, text })
}

/** Changes the size of a session, for each client. */
export async function resizeSession(
  session: string,
  columns: number,
  rows: number,
  pixels?: TerminalPixels,
): Promise<void> {
  await request('session.resize', { session, columns, rows, pixels })
}

/** Clears the normal screen and scrollback of a session for every client. */
export async function clearSession(session: string): Promise<void> {
  await request('session.clear', { session })
}

/** Ends a session, as the close of a terminal window does. */
export async function killSession(session: string): Promise<void> {
  await request('session.kill', { session })
}

export type GitState = z.infer<typeof types.git_state>
export type GitAction = z.infer<typeof types.git_update>['action']
export type Attribution = z.infer<typeof types.attribution>
export const gitSource = {
  history: (
    worktree: string,
    filter?: Omit<z.infer<typeof types.git_history>, 'worktree'>,
  ) => request('git.history', { worktree, ...filter }),
  commitFiles: (worktree: string, commit: string, base?: string) =>
    request('git.commitFiles', { worktree, commit, base }),
  snapshot: async (worktree: string, path: string, revision: string) => {
    try {
      if (revision === 'disk') return await readFile(worktree, path)
      if (revision === 'HEAD') return await showFile(worktree, path)
      return await request('git.snapshot', { worktree, path, revision })
    } catch (reason) {
      if (reason instanceof EngineRequestError && reason.code === 'notFound')
        return null
      throw reason
    }
  },
  state: (worktree: string) => request('git.state', { worktree }),
  update: async (
    worktree: string,
    action: GitAction,
    value: string,
    expected: string,
    rows?: number[],
  ) => {
    await request('git.update', { worktree, action, value, expected, rows })
  },
  patch: async (worktree: string, path: string, staged: boolean) =>
    request('git.patch', { worktree, path, staged }),
  blame: (
    worktree: string,
    path: string,
    line: number,
    version: string,
    contents?: string,
  ) => request('git.blame', { worktree, path, line, version, contents }),
}
