import type { DirectoryItem } from './explorer'
import type { Location } from '@/shared/api'
import { displayPath, errorText, isWindowsPath } from '@/shared/lib'
import type { FileLinkActions, FileTarget } from '@/shared/ui'

/**
 * The place of a path that a terminal names, on the engine computer: an
 * entry of an open worktree, with its path relative to the worktree and
 * separated by `/`, or an absolute path outside the open worktrees.
 */
export type TerminalPlace =
  { worktree: string; path: string } | { outside: string }

/** An absolute path as its root and its names, with `.` and `..` resolved. */
interface Parts {
  root: string
  names: string[]
}

function partsOf(path: string, windows: boolean): Parts {
  const normal = windows ? displayPath(path) : path
  const unc = windows && normal.startsWith('\\\\')
  const root = unc ? '\\\\' : windows ? '' : '/'
  const names: string[] = []
  // The drive of a Windows path, and the server and the share of a UNC path,
  // are the root: `..` never goes above them.
  const fixed = unc ? 2 : windows ? 1 : 0
  for (const name of normal.split(windows ? /[\\/]+/ : /\/+/)) {
    if (name === '' || name === '.') continue
    if (name === '..') {
      if (names.length > fixed) names.pop()
    } else names.push(name)
  }
  return { root, names }
}

/**
 * Finds where a path that a terminal names is: an absolute path, or a path
 * relative to `folder`, the current folder of the terminal. The deepest open
 * worktree that holds it wins. Paths of Windows compare without case. A
 * relative path without a folder has no place.
 */
export function placeOf(
  path: string,
  folder: string,
  worktrees: readonly string[],
): TerminalPlace | undefined {
  const windows = [path, folder, ...worktrees].some(isWindowsPath)
  const absolute = windows ? isWindowsPath(path) : path.startsWith('/')
  if (!absolute && !(windows ? isWindowsPath(folder) : folder.startsWith('/')))
    return undefined
  const full = partsOf(absolute ? path : `${folder}/${path}`, windows)
  const same = windows
    ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    : (a: string, b: string) => a === b
  let found: { worktree: string; length: number } | undefined
  for (const worktree of worktrees) {
    const { root, names } = partsOf(worktree, windows)
    if (
      root === full.root &&
      names.length <= full.names.length &&
      names.every((name, index) => same(name, full.names[index])) &&
      names.length > (found?.length ?? -1)
    )
      found = { worktree, length: names.length }
  }
  if (found)
    return {
      worktree: found.worktree,
      path: full.names.slice(found.length).join('/'),
    }
  return { outside: full.root + full.names.join(windows ? '\\' : '/') }
}

/** What the workbench does with the files that a terminal names. */
export interface TerminalFileHost {
  worktrees: readonly string[]
  /**
   * Finds where a path in the home folder of the engine computer is, among
   * `worktrees`. A host with none, such as a story, makes no such link.
   */
  locate?: (path: string, worktrees: readonly string[]) => Promise<Location>
  listDirectory: (worktree: string, path: string) => Promise<DirectoryItem[]>
  /** Opens a file in an editor tab, at a line and a column from 1. */
  openFile: (
    worktree: string,
    path: string,
    line?: number,
    column?: number,
  ) => void
  /** Shows a folder, or a worktree for an empty path, in the Explorer. */
  showFolder: (worktree: string, path: string) => void
  /** Tells why a link opens nothing. */
  refuse: (reason: string) => void
}

/**
 * The entry of an open worktree at a place, by the names of its folder, or
 * undefined when it is not there. The names of Windows compare without case,
 * and the entry takes the name on the disk.
 */
async function entryAt(
  host: TerminalFileHost,
  place: { worktree: string; path: string },
): Promise<{ path: string; kind: DirectoryItem['kind'] } | undefined> {
  if (place.path === '') return { path: '', kind: 'folder' }
  const slash = place.path.lastIndexOf('/')
  const folder = slash < 0 ? '' : place.path.slice(0, slash)
  const name = place.path.slice(slash + 1)
  const windows = isWindowsPath(place.worktree)
  const items = await host.listDirectory(place.worktree, folder)
  const item =
    items.find((entry) => entry.name === name) ??
    (windows
      ? items.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
      : undefined)
  return (
    item && {
      path: folder ? `${folder}/${item.name}` : item.name,
      kind: item.kind,
    }
  )
}

/** Whether a path names a place in the home folder: `~/` or `~\`. */
export const inHome = (path: string) => /^~[\\/]/.test(path)

/**
 * Where a path in the home folder is, as the engine finds it among the
 * worktrees of the host, or undefined for an error. An entry of a worktree
 * that the host does not have is no link.
 */
async function located(
  host: TerminalFileHost,
  path: string,
): Promise<Location | undefined> {
  if (!host.locate) return undefined
  const location = await host
    .locate(path, host.worktrees)
    .catch(() => undefined)
  if (
    location?.kind === 'worktree' &&
    !host.worktrees.includes(location.worktree)
  )
    return { kind: 'none' }
  return location
}

/**
 * The file links of the terminals (docs/architecture/terminals.md,
 * "Links"). A path in the output is a link when it names an entry of an open
 * worktree; the engine finds a path in its home folder. A click opens a file
 * at its line and column, shows a folder in the Explorer, and tells why it
 * opens nothing else, such as a file outside the open worktrees.
 */
export function terminalFileLinks(host: TerminalFileHost): FileLinkActions {
  return {
    async check(target, folder) {
      if (inHome(target.path))
        return (await located(host, target.path))?.kind === 'worktree'
      const place = placeOf(target.path, folder, host.worktrees)
      if (!place || 'outside' in place) return false
      return (await entryAt(host, place)) !== undefined
    },
    open(target: FileTarget, folder: string) {
      if (inHome(target.path)) {
        void located(host, target.path).then((location) => {
          if (location?.kind !== 'worktree')
            host.refuse(
              location?.kind === 'loose'
                ? `${target.path} is not in an open folder of the workspace.`
                : `${target.path} does not exist on the engine computer, or the engine does not share it.`,
            )
          else if (location.entry === 'folder')
            host.showFolder(location.worktree, location.path)
          else
            host.openFile(
              location.worktree,
              location.path,
              target.line,
              target.column,
            )
        })
        return
      }
      const place = placeOf(target.path, folder, host.worktrees)
      if (!place) {
        host.refuse(
          `${target.path} is relative, and the folder of the terminal is not known.`,
        )
        return
      }
      if ('outside' in place) {
        host.refuse(
          `${displayPath(place.outside)} is not in an open folder of the workspace.`,
        )
        return
      }
      entryAt(host, place).then(
        (entry) => {
          if (!entry) host.refuse(`${target.path} does not exist.`)
          else if (entry.kind === 'folder')
            host.showFolder(place.worktree, entry.path)
          else
            host.openFile(
              place.worktree,
              entry.path,
              target.line,
              target.column,
            )
        },
        (error: unknown) => host.refuse(errorText(error)),
      )
    },
  }
}
