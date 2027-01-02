import { queryOptions } from '@tanstack/react-query'
import type { FileLinkItem } from '@/shared/ui'
import type {
  ExternalEntryApps,
  ExternalAction,
  ExternalTarget,
} from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type { ChangeSource } from './changes'
import { displayPath } from './display-path'
import { engineKeys } from './query-keys'
import type { SearchOptions, SearchResult } from './search'
import { pathStatus, type GitStatus } from '@/shared/git'
import { absoluteName, relativeParent } from '@/shared/lib'
export { gitStatusNames, pathStatus, type GitStatus } from '@/shared/git'

/** One checkout under its project. Different checkouts can share a branch name. */
export interface ExplorerWorktree {
  /** The absolute path of the worktree on the machine of the engine. */
  path: string
  /** The checked-out branch; none for a detached HEAD or a plain folder. */
  branch?: string | null
  /** Only the Explorer presentation can set this flag. */
  hidden?: boolean
  /** Whether the window works on this worktree now. */
  current?: boolean
  /** Whether this is the main worktree of its repository; the others are linked. */
  main?: boolean
}

/** An open folder: a repository and its worktrees, or a plain folder. */
export interface ExplorerRepository {
  repositoryId?: string | null
  name: string
  /** The path of the project of the workspace that opened it. */
  project?: string
  /** Other projects that open this same repository. */
  alsoOpened?: string[]
  /** False for a plain folder, which has no git status. */
  git: boolean
  worktrees: ExplorerWorktree[]
}

export interface DirectoryItem {
  name: string
  kind: 'file' | 'folder'
}

/**
 * The query of the entries of a folder, which the Explorer, the Agents view,
 * and the file links of the terminals share. Start the first read and
 * the watch together so the folder can show before its git status.
 */
export function directoryQuery(
  engine: string,
  source: Pick<ExplorerSource, 'id' | 'listDirectory'>,
  changes: ChangeSource | undefined,
  worktree: string,
  path: string,
) {
  return queryOptions({
    queryKey: engineKeys.directory(engine, source.id, worktree, path),
    queryFn: ({ client, queryKey, signal }) => {
      void changes?.watch(worktree, async () => {
        // Invalidation during the first fetch would only join that fetch.
        // Wait for its result before asking for the watched listing.
        const query = client.getQueryCache().find({ queryKey })
        await query?.promise?.catch(() => {})
        if (!signal.aborted)
          await client.invalidateQueries({ queryKey, exact: true })
      })
      return source.listDirectory(worktree, path)
    },
  })
}

/** The query of the git status of a worktree in the Explorer, after its watch. */
export function statusQuery(
  engine: string,
  source: Pick<ExplorerSource, 'id' | 'readStatus'>,
  changes: ChangeSource | undefined,
  worktree: string,
) {
  return queryOptions({
    queryKey: engineKeys.status(engine, source.id, worktree),
    queryFn: async () => {
      await changes?.watch(worktree)
      return source.readStatus(worktree)
    },
  })
}

/**
 * A path with a git status, relative to its worktree. A folder that git
 * reports as a whole, such as an ignored folder, ends with `/`.
 */
export interface ChangedItem {
  path: string
  status: GitStatus
}

/**
 * Where the Explorer reads the folders and the git status: the engine in the
 * app, or sample data in the stories. Queries keep their answers under `id`,
 * so a new source with a new id reads everything again.
 */
export interface ExplorerSource {
  id: string
  listDirectory: (worktree: string, path: string) => Promise<DirectoryItem[]>
  /**
   * Finds where the paths of links are (docs/architecture/files.md, "Paths
   * of links").
   */
  locateLinks: import('@/shared/api').LocateLinks
  replaceMatches?: import('./search').ReplaceMatches
  /**
   * The best files of the worktrees for the text of Quick Open, the best
   * first, each with its worktree.
   */
  searchFiles?: (
    worktrees: string[],
    query: string,
  ) => Promise<{ files: { worktree: string; path: string }[] }>
  readStatus: (worktree: string) => Promise<ChangedItem[]>
  /**
   * Finds a text in the files of a worktree that git does not ignore, and
   * gives each page of its matches as it comes. A caller that leaves before
   * the last page stops the search. Rejects a query that is not a valid
   * expression, with the reason.
   */
  searchText?: (
    worktree: string,
    query: string,
    options: SearchOptions,
  ) => AsyncIterable<SearchResult>
  /**
   * The changes of the entries, which the menu of the Explorer shows when
   * they are there. Each one rejects with an error whose message tells why,
   * such as a name that is there.
   */
  createFile?: (worktree: string, path: string) => Promise<void>
  createDirectory?: (worktree: string, path: string) => Promise<void>
  copyEntry?: (worktree: string, from: string, to: string) => Promise<void>
  renameEntry?: (worktree: string, from: string, to: string) => Promise<void>
  /** Moves an entry to the trash of the machine of the engine. */
  deleteEntry?: (worktree: string, path: string) => Promise<void>
}

/** Where a row of the Explorer is: its worktree, and its path in it. */
export interface RowPlace {
  kind: 'worktree' | 'folder' | 'file'
  worktree: string
  /** The path relative to the worktree; empty for the worktree itself. */
  path: string
}

/** A local file in its default app, or an entry in the file manager. */
export type OpenExternalEntry = (
  target: ExternalTarget,
  action: ExternalAction,
) => Promise<void>

/** Every desktop offers Open with. Linux checks the portal on menu open. */
export function openWithItem(
  platform: Platform,
  target: ExternalTarget,
  list: ExternalEntryApps | undefined,
  open: (action: ExternalAction) => void,
): FileLinkItem {
  const item = {
    label: platform === 'macos' ? 'Open with' : 'Open with…',
    run: () => open('openWith'),
  }
  if (platform === 'windows') return item
  return {
    ...item,
    chooser: {
      key: JSON.stringify(target),
      submenu: platform === 'macos',
      load: async () => {
        if (!list) throw new Error('No app chooser.')
        return (await list(target)).map(({ name, app }) => ({
          label: name,
          key: app,
          run: () => open({ openWithApp: { app } }),
        }))
      },
    },
  }
}

/**
 * The name of the action that shows a file or a folder in the file manager
 * of a system, as the system names it.
 */
export function revealName(platform: Platform): string {
  return platform === 'macos'
    ? 'Reveal in Finder'
    : platform === 'windows'
      ? 'Show in File Explorer'
      : 'Show in File Manager'
}

/** The place of a row, or none for the row of a repository. */
export function placeOf(
  node: Pick<TreeNode, 'id' | 'kind' | 'hidden'>,
): RowPlace | undefined {
  if (node.hidden) return undefined
  if (node.kind === 'worktree') {
    const worktree = node.id.split('\0')[1]
    return worktree === undefined
      ? undefined
      : { kind: 'worktree', worktree, path: '' }
  }
  if (node.kind === 'repository') return undefined
  const entry = entryOfNodeId(node.id)
  return entry && { kind: node.kind, ...entry }
}

/** The folder of a place where a new entry goes: a folder or a worktree itself, or the folder of a file. */
export function folderOf(place: RowPlace): string {
  return place.kind === 'file' ? relativeParent(place.path) : place.path
}

/** A path in a folder of a worktree. */
export function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name
}

/** One row of the Explorer tree. */
export interface TreeNode {
  id: string
  kind: 'repository' | 'worktree' | 'folder' | 'file'
  label: string
  /** A second, muted text, for example the path of a worktree. */
  detail?: string
  /** The status of a file, or the most important status in a folder or a worktree. */
  status?: GitStatus
  current?: boolean
  /**
   * The kind of the checkout of a worktree, when its project has a main
   * worktree and a linked one to tell apart.
   */
  checkout?: 'main' | 'linked'
  /** Hidden worktrees can be shown for individual restore, without children. */
  hidden?: boolean
  hiddenCount?: number
  showingHidden?: boolean
  /** Whether the row can open; a folder that is not read yet can. */
  expandable: boolean
  /** The rows in it, when they are known. */
  children?: TreeNode[]
}

// The ids of the rows name the kind of the row, and join their parts with
// NUL, which no path holds. So a folder and a nested repository at the same
// path have different ids.

/**
 * Keeps one repository for each main worktree, so that two folders of one
 * repository, such as a project and its sibling worktree, show as one group.
 *
 * @returns The repositories in the order that they opened; the first one of a
 *   main worktree stays.
 */
export function uniqueRepositories(
  opened: (ExplorerRepository | undefined)[],
): ExplorerRepository[] {
  const groups = new Map<string, ExplorerRepository>()
  const repositories: ExplorerRepository[] = []
  for (const data of opened) {
    const key = data?.repositoryId ?? data?.worktrees[0]?.path
    if (!data || !key) continue
    const previous = groups.get(key)
    if (!previous) {
      const group = { ...data }
      repositories.push(group)
      groups.set(key, group)
      continue
    }
    if (data.project && data.project !== previous.project)
      previous.alsoOpened = [...(previous.alsoOpened ?? []), data.project]
    // Two explicitly opened projects can each admit a different checkout.
    const paths = new Set(previous.worktrees.map((tree) => tree.path))
    for (const tree of data.worktrees) {
      if (paths.has(tree.path)) continue
      previous.worktrees = [...previous.worktrees, { ...tree, current: false }]
      paths.add(tree.path)
    }
  }
  return repositories
}

export const repositoryKey = (repo: ExplorerRepository) =>
  repo.repositoryId ?? repo.worktrees[0]?.path ?? repo.name

/** The id of the row of a repository. */
export function repositoryNodeId(repository: ExplorerRepository): string {
  return `repository\0${repositoryKey(repository)}`
}

/** The id of the row of a worktree. */
export function worktreeNodeId(worktree: string): string {
  return `worktree\0${worktree}`
}

/** The id of the row of a folder or a file of a worktree. */
export function entryNodeId(worktree: string, relative: string): string {
  return `entry\0${worktree}\0${relative}`
}

/** The worktree and the relative path of the row of an entry, or none for another row. */
export function entryOfNodeId(
  id: string,
): { worktree: string; path: string } | undefined {
  const [kind, worktree, path] = id.split('\0')
  return kind === 'entry' && worktree !== undefined && path
    ? { worktree, path }
    : undefined
}

/**
 * The worktree of a row: the worktree of its entry, the worktree itself, or
 * the current worktree of a repository.
 */
export function worktreeOfNode(
  id: string,
  repositories: readonly ExplorerRepository[],
): string | undefined {
  const entry = entryOfNodeId(id)
  if (entry) return entry.worktree
  const [kind, path] = id.split('\0')
  if (kind === 'worktree')
    return repositories.some((repo) =>
      repo.worktrees.some((tree) => tree.path === path && tree.hidden),
    )
      ? undefined
      : path
  const trees =
    repositories
      .find((repository) => repositoryNodeId(repository) === id)
      ?.worktrees.filter((tree) => !tree.hidden) ?? []
  return (trees.find((tree) => tree.current) ?? trees[0])?.path
}

/** A folder that the tree shows open, and that it has to read. */
export interface FolderToRead {
  worktree: string
  path: string
}

/**
 * Builds the rows of the Explorer from what is read so far.
 *
 * @param folders Gives the entries of a folder, or undefined when it is not
 * read yet.
 * @param changes Gives the changed paths of a worktree, or undefined when they
 * are not read yet, or for a plain folder.
 * @returns The tree, and each open folder that is not read yet. A folder is
 * read only when it is open and each folder above it is open, so a large
 * folder costs nothing until the user opens it.
 */
export function buildTree(
  repositories: readonly ExplorerRepository[],
  expanded: ReadonlySet<string>,
  folders: (worktree: string, path: string) => DirectoryItem[] | undefined,
  changes: (worktree: string) => readonly ChangedItem[] | undefined,
  revealed?: ReadonlySet<string>,
): { nodes: TreeNode[]; toRead: FolderToRead[] } {
  const toRead: FolderToRead[] = []

  function entries(worktree: string, path: string): TreeNode[] | undefined {
    const items = folders(worktree, path)
    if (!items) {
      toRead.push({ worktree, path })
      return undefined
    }
    const changed = changes(worktree)
    return items.map((item) => {
      const relative = path === '' ? item.name : `${path}/${item.name}`
      const id = entryNodeId(worktree, relative)
      const folder = item.kind === 'folder'
      const children =
        folder && expanded.has(id) ? entries(worktree, relative) : undefined
      return {
        id,
        kind: item.kind,
        label: item.name,
        status: pathStatus(changed, relative, folder),
        expandable: folder && (children === undefined || children.length > 0),
        children,
      }
    })
  }

  const nodes = repositories.map((repository): TreeNode => {
    const id = repositoryNodeId(repository)
    const showingHidden = expanded.has(id) && !!revealed?.has(id)
    const hiddenCount = repository.worktrees.filter(
      (tree) => tree.hidden,
    ).length
    // Hidden worktrees count, so that a hide changes no other row.
    const marked =
      repository.worktrees.length > 1 &&
      repository.worktrees.some((tree) => tree.main)
    const displayed = showingHidden
      ? repository.worktrees
      : repository.worktrees.filter((tree) => !tree.hidden)
    const worktrees = expanded.has(id)
      ? displayed.map((worktree): TreeNode => {
          const id = worktreeNodeId(worktree.path)
          const children =
            !worktree.hidden && expanded.has(id)
              ? entries(worktree.path, '')
              : undefined
          return {
            id,
            kind: 'worktree',
            // A detached HEAD or a plain folder has no branch: show its folder.
            label: worktree.branch ?? absoluteName(worktree.path),
            detail: displayPath(worktree.path),
            current: worktree.current,
            ...(marked && { checkout: worktree.main ? 'main' : 'linked' }),
            ...(worktree.hidden && { hidden: true }),
            status: worktree.hidden
              ? undefined
              : pathStatus(changes(worktree.path), '', true),
            expandable:
              !worktree.hidden &&
              (children === undefined || children.length > 0),
            children,
          }
        })
      : undefined
    return {
      id,
      kind: 'repository',
      label: repository.name,
      ...(hiddenCount > 0 && { hiddenCount, showingHidden }),
      expandable: displayed.length > 0,
      children: worktrees,
    }
  })
  return { nodes, toRead }
}

/** A row that the tree shows now, with its place in the tree. */
export interface VisibleRow {
  node: TreeNode
  level: number
  parentId?: string
  /** The place of the row among its siblings, from 1. */
  position: number
  /** The number of siblings, the row included. */
  siblings: number
}

/** Lists the rows that the tree shows, in order: the children of a collapsed node stay hidden. */
export function visibleRows(
  nodes: TreeNode[],
  expanded: ReadonlySet<string>,
  level = 1,
  parentId?: string,
): VisibleRow[] {
  return nodes.flatMap((node, index) => [
    { node, level, parentId, position: index + 1, siblings: nodes.length },
    ...(node.expandable && node.children && expanded.has(node.id)
      ? visibleRows(node.children, expanded, level + 1, node.id)
      : []),
  ])
}

/**
 * Finds the row that takes the focus when the focused row leaves the tree,
 * for example when its file is deleted or an update collapses its folder.
 * It is the next sibling that is still visible, or else the previous one, or
 * else the nearest ancestor that is still visible.
 *
 * @param previous The rows before the change.
 * @param next The rows after the change.
 * @param id The id of the row that left.
 */
export function survivingRow(
  previous: VisibleRow[],
  next: VisibleRow[],
  id: string,
): string | undefined {
  const visible = new Set(next.map((row) => row.node.id))
  const byId = new Map(previous.map((row) => [row.node.id, row]))
  const removed = byId.get(id)
  if (!removed) return next[0]?.node.id
  const siblings = previous.filter((row) => row.parentId === removed.parentId)
  const at = siblings.indexOf(removed)
  const sibling =
    siblings.slice(at + 1).find((row) => visible.has(row.node.id)) ??
    siblings
      .slice(0, at)
      .reverse()
      .find((row) => visible.has(row.node.id))
  if (sibling) return sibling.node.id
  for (
    let parentId = removed.parentId;
    parentId;
    parentId = byId.get(parentId)?.parentId
  ) {
    if (visible.has(parentId)) return parentId
  }
  return next[Math.min(previous.indexOf(removed), next.length - 1)]?.node.id
}

/** Internal transfers are confined to one worktree. A file targets its parent on paste. */
export function canTransfer(from: RowPlace, to: RowPlace, move: boolean) {
  if (!from.path || from.worktree !== to.worktree || from.kind === 'worktree')
    return false
  const folder = folderOf(to)
  if (
    move &&
    (to.kind === 'file' || folderOf({ ...from, kind: 'file' }) === folder)
  )
    return false
  return (
    from.kind !== 'folder' ||
    (folder !== from.path && !folder.startsWith(from.path + '/'))
  )
}
