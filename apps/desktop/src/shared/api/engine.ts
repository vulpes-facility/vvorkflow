import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import { protocol } from './protocol.gen.ts'

// The types come from `protocol.gen.ts`, which `pnpm generate:protocol` makes
// from the JSON Schema of the Rust crate `vvorkflow-protocol`.
const types = protocol.shape

/** The protocol version of this client, which `hello` sends to the engine. */
export const PROTOCOL_VERSION = 3

/**
 * The params and the value of each method of the engine. The generator types
 * the request union as `any`, so this map gives the types, and a test checks
 * that its methods are those of the schema.
 */
export const methods = {
  hello: { params: types.hello, result: types.welcome },
  'project.list': {
    params: types.list_projects,
    result: types.project.array(),
  },
  'project.create': { params: types.create_project, result: types.project },
  'folder.open': { params: types.open_folder, result: types.repository },
  'directory.list': {
    params: types.list_directory,
    result: types.directory_entry.array(),
  },
  'git.status': {
    params: types.read_status,
    result: types.changed_path.array(),
  },
  'file.read': { params: types.read_file, result: types.file_text },
  'file.write': { params: types.write_file, result: types.file_version },
  'git.show': { params: types.show_file, result: types.file_text },
  'file.readRange': { params: types.read_range, result: types.file_range },
  'directory.create': { params: types.create_directory, result: types.done },
  'entry.rename': { params: types.rename_entry, result: types.done },
  'entry.delete': { params: types.delete_entry, result: types.done },
  shutdown: { params: types.shutdown, result: types.done },
} as const

type Method = keyof typeof methods

export type Welcome = z.infer<typeof types.welcome>
export type Project = z.infer<typeof types.project>
export type Repository = z.infer<typeof types.repository>
export type DirectoryEntry = z.infer<typeof types.directory_entry>
export type ChangedPath = z.infer<typeof types.changed_path>
export type FileText = z.infer<typeof types.file_text>
export type EngineErrorCode = z.infer<typeof types.engine_error>['code']

/** A request that the engine refused or could not do. */
export class EngineRequestError extends Error {
  readonly code: EngineErrorCode | 'invalidResponse'

  constructor(code: EngineErrorCode | 'invalidResponse', message: string) {
    super(message)
    this.name = 'EngineRequestError'
    this.code = code
  }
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
): Promise<z.output<(typeof methods)[M]['result']>> {
  let value: unknown
  try {
    value = await invoke('request', { request: { method, params } })
  } catch (thrown) {
    const refused = types.engine_error.safeParse(thrown)
    if (refused.success)
      throw new EngineRequestError(refused.data.code, refused.data.message)
    throw new EngineRequestError('invalidResponse', String(thrown))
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
 *   `failedPrecondition` when the engine uses another protocol, or did not
 *   start, for example because the projects root is not a folder.
 */
export function hello(): Promise<Welcome> {
  return request('hello', { protocol: PROTOCOL_VERSION })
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
 * and each worktree of its repository.
 *
 * @returns The repository and its worktrees; a plain folder has `git: false`.
 */
export function openFolder(path: string): Promise<Repository> {
  return request('folder.open', { path })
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
 * Makes the URL of an image, a video, or a sound of an open worktree, for
 * one state of the file (`docs/architecture.md`, "Files", "Ranges", rule 3):
 * it reads the revision first, and the app core then answers the URL with
 * the parts of that revision only.
 *
 * @returns The URL of the scheme `vvfile`. A file that changes later ends
 *   the load of this URL with an error; make a new URL then.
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
  return `${convertFileSrc('', 'vvfile')}?${query}`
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
export function readStatus(worktree: string): Promise<ChangedPath[]> {
  return request('git.status', { worktree })
}

/**
 * The folders that the app opens at start: the paths of its command line.
 *
 * @returns Absolute paths, or none.
 */
export async function startupFolders(): Promise<string[]> {
  const parsed = z.array(z.string()).safeParse(await invoke('startup_folders'))
  if (!parsed.success)
    throw new EngineRequestError('invalidResponse', parsed.error.message)
  return parsed.data
}
