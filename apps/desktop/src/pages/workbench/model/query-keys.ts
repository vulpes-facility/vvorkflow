import type { QueryKey } from '@tanstack/react-query'
import type { WorktreeChange } from '@/shared/api'
import { baseScope, engineScope, relativeParent } from '@/shared/lib'
import { mediaKind } from './media'

/**
 * The query keys of the workbench (`docs/architecture/workbench.md`, "Query
 * keys"). Each key starts with its scope: the base, for the data of the app
 * core and the base engine, or one engine by its id, for the data that
 * engine supplies. A key with fewer parts names all the keys that start with
 * it, as an invalidation reads them.
 */
export const baseKeys = {
  about: [...baseScope, 'about-app'],
  update: [...baseScope, 'update'],
  externalTerminals: [...baseScope, 'external-terminals'],
  localAccess: [...baseScope, 'local-access'],
  /** The summaries of the engines that the app core keeps, for Engine settings. */
  engineSummaries: [...baseScope, 'engine-summaries'],
  sharing: [...baseScope, 'local-sharing'],
  agentHome: [...baseScope, 'agent-home'],
  pagerHooks: [...baseScope, 'pager-hooks'],
  pagerEngines: [...baseScope, 'pager-engines'],
  statusLine: [...baseScope, 'claude-status-line'],
  engineDrafts: (engine: string | null) =>
    [...baseScope, 'engine-drafts', engine] as const,
  instruction: (path: string) =>
    [...baseScope, 'agent-instruction', path] as const,
} as const

/** The keys of the data of the engine `engine`. */
export const engineKeys = {
  hello: (engine: string, generation: number) =>
    [...engineScope(engine), 'hello', generation] as const,
  projects: (engine: string) => [...engineScope(engine), 'projects'] as const,
  /** Each project that the engine opened. */
  opened: (engine: string) => [...engineScope(engine), 'open'] as const,
  open: (engine: string, project: string) =>
    [...engineKeys.opened(engine), project] as const,
  terminalProfiles: (engine: string) =>
    [...engineScope(engine), 'terminal-profiles'] as const,
  projectSettings: (engine: string, worktree: string) =>
    [...engineScope(engine), 'project-settings', worktree] as const,
  agentPrograms: (engine: string) =>
    [...engineScope(engine), 'agent-programs'] as const,
  /** The usage reports of each agent. */
  agentUsage: (engine: string) =>
    [...engineScope(engine), 'agent-usage'] as const,
  agentUsageOf: (engine: string, agent: string) =>
    [...engineKeys.agentUsage(engine), agent] as const,
  launchPolicy: (engine: string) =>
    [...engineScope(engine), 'agent-launch-policy'] as const,
  agentCatalog: (engine: string) =>
    [...engineScope(engine), 'agent-catalog'] as const,
  /** The Pager runs of the plugin notices in each workspace. */
  pluginSessions: (engine: string) =>
    [...engineScope(engine), 'plugin-sessions'] as const,
  pluginSessionsOf: (engine: string, workspace: string | undefined) =>
    [...engineKeys.pluginSessions(engine), workspace] as const,
  pager: (engine: string, workspace: string | undefined) =>
    [...engineScope(engine), 'pager', workspace] as const,
  /** The folders and the git status that the Explorer source `source` reads. */
  explorer: (engine: string, source: string) =>
    [...engineScope(engine), 'explorer', source] as const,
  directory: (engine: string, source: string, worktree: string, path: string) =>
    [
      ...engineKeys.explorer(engine, source),
      'directory',
      worktree,
      path,
    ] as const,
  status: (engine: string, source: string, worktree: string) =>
    [...engineKeys.explorer(engine, source), 'status', worktree] as const,
  /** The text of the file `file` of a tab, by its key in {@link fileIds}. */
  file: (engine: string, file: readonly string[]) =>
    [...engineScope(engine), 'file', ...file] as const,
  head: (engine: string, file: readonly string[]) =>
    [...engineScope(engine), 'head', ...file] as const,
  media: (engine: string, file: readonly string[]) =>
    [...engineScope(engine), 'media', ...file] as const,
  document: (engine: string, source: string, worktree: string, path: string) =>
    [...engineScope(engine), 'document', source, worktree, path] as const,
  /** The git state, history, patches and reviews of the worktree `tree`. */
  git: (engine: string, tree: string) =>
    [...engineScope(engine), 'git', tree] as const,
  gitState: (engine: string, tree: string) =>
    [...engineKeys.git(engine, tree), 'state'] as const,
  history: (engine: string, tree: string, head: string, filter: object) =>
    [...engineKeys.git(engine, tree), 'history', head, filter] as const,
  patch: (engine: string, tree: string, path: string, staged: boolean) =>
    [...engineKeys.git(engine, tree), 'patch', path, staged] as const,
  /** The two sides of a review of the working tree or of the index. */
  review: (engine: string, tree: string, path: string, comparison: string) =>
    [...engineKeys.git(engine, tree), 'review', path, comparison] as const,
  /** The two sides of a review of commits, which a change does not read again. */
  commitReview: (
    engine: string,
    tree: string,
    path: string,
    comparison: string,
  ) =>
    [
      ...engineScope(engine),
      'commit-review',
      tree,
      'review',
      path,
      comparison,
    ] as const,
  commitFiles: (
    engine: string,
    tree: string,
    commit: string,
    compare: string | undefined,
  ) => [...engineScope(engine), 'commit-files', tree, commit, compare] as const,
  /** Where the images of the document `path` are, before their URLs. */
  imagePlaces: (engine: string, worktree: string | undefined, path: string) =>
    [...engineScope(engine), 'image-places', worktree, path] as const,
} as const

/** The key of the file of a tab, after `file`, `head` or `media`. */
export const fileIds = {
  worktree: (source: string, worktree: string, path: string) =>
    [source, worktree, path] as const,
  loose: (token: string) => ['loose', token] as const,
}

/** The parts of `key` after the scope of the engine `engine`, if it has that scope. */
function inEngine(engine: string, key: QueryKey) {
  const [scope, id] = engineScope(engine)
  return key[0] === scope && key[1] === id ? key.slice(2) : undefined
}

/**
 * Whether a change of a worktree of the engine `engine` makes the query of
 * `key` read again: a folder whose entries can have changed, an open file or
 * document with a changed path, and, when each path can be new, each folder,
 * each file, each text of `HEAD` of the worktree, and the places of the images
 * of its documents. The git status and the images read again later ({@link readsStatusAgain}, {@link readsImageAgain}).
 */
export function readsAgain(
  engine: string,
  change: WorktreeChange,
  key: QueryKey,
) {
  const { worktree, paths } = change
  const rest = inEngine(engine, key)
  if (!rest) return false
  const [kind] = rest
  if (kind === 'explorer' && rest[2] === 'directory')
    return (
      rest[3] === worktree &&
      (paths === null ||
        (!change.listingUnchanged &&
          paths.some((path) => relativeParent(path) === rest[4])))
    )
  if (kind === 'file' || kind === 'document')
    return (
      rest[2] === worktree &&
      (paths === null || paths.includes(rest[3] as string))
    )
  if (kind === 'head') return rest[2] === worktree && paths === null
  if (kind === 'image-places') return rest[1] === worktree && paths === null
  return false
}

/**
 * Whether a change of a worktree of the engine `engine` can give the image of
 * `key` a new state: an image at a changed path, or each image of the
 * worktree when each path can be new. A video or a sound that plays keeps its
 * state until the window gets the focus or its tab shows again.
 */
export function readsImageAgain(
  engine: string,
  { worktree, paths }: WorktreeChange,
  key: QueryKey,
) {
  const rest = inEngine(engine, key)
  if (rest?.[0] !== 'media' || rest[2] !== worktree) return false
  const path = rest[3] as string
  return mediaKind(path) === 'image' && (paths === null || paths.includes(path))
}

/** Whether `key` is a git query or the git status of the Explorer of `worktree`. */
export function readsStatusAgain(
  engine: string,
  worktree: string,
  key: QueryKey,
) {
  const rest = inEngine(engine, key)
  return (
    !!rest &&
    ((rest[0] === 'git' && rest[1] === worktree) ||
      (rest[0] === 'explorer' && rest[2] === 'status' && rest[3] === worktree))
  )
}

/** Whether `key` is a folder or the git status of `worktree` in the Explorer. */
export function inExplorer(engine: string, worktree: string, key: QueryKey) {
  const rest = inEngine(engine, key)
  return !!rest && rest[0] === 'explorer' && rest[3] === worktree
}
