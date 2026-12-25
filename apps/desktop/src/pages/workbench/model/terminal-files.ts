import { isDocument } from './documents'
import { openWithItem, revealName, type DirectoryItem } from './explorer'
import { pointerGestures } from './pointer-gestures'
import type {
  ExternalEntryApps,
  ExternalAction,
  ExternalTarget,
  Location,
  RemoteFileClass,
} from '@/shared/api'
import {
  displayPath,
  errorText,
  isWindowsPath,
  type Platform,
} from '@/shared/lib'
import type {
  CheckedFileLink,
  FileLinkActions,
  FileLinkItem,
  FileTarget,
} from '@/shared/ui'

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
   * Finds where a path in the home folder of the engine computer, or an
   * absolute path outside the worktrees, is, among `worktrees`. A host with
   * none, such as a story, makes no such link.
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
  /** Whether the program in this terminal currently requests mouse reports. */
  tracksMouse?: () => boolean
  /**
   * Opens a file or a folder of an engine on this computer in another app.
   * A host with none, such as a story, has no such menu items.
   */
  apps?: ExternalEntryApps
  external?: (target: ExternalTarget, action: ExternalAction) => void
  /** Whether the engine runs on another computer. */
  remote?: boolean
  /**
   * Opens a file outside the open worktrees in a tab, after the question of
   * the workbench, at a line and a column from 1. Only a window of the local
   * engine has it; each other host tells why such a file does not open.
   */
  openLoose?: (token: string, line?: number, column?: number) => void
  /**
   * The class of a file of another computer, by its name, its first bytes
   * and its execute bit. A host with none, and a class that the host cannot
   * tell, count as a program, which does not open here.
   */
  classify?: (target: ExternalTarget) => Promise<RemoteFileClass>
  /** The system of this computer, which names the actions. */
  platform: Platform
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
 * Where a path in the home folder, or an absolute path, is, as the engine
 * finds it among the worktrees of the host, or undefined for an error. An
 * entry of a worktree that the host does not have is no link.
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
 * Whether a file of the engine is a program of another computer, which does
 * not open here. A class that the host cannot tell counts as a program.
 */
async function isRemoteProgram(
  host: TerminalFileHost,
  target: ExternalTarget,
): Promise<boolean> {
  if (!host.remote) return false
  const found = await host.classify?.(target).catch(() => undefined)
  return found !== 'other' && found !== 'macroOffice'
}

/**
 * The items of the menu of a link to a file or a folder of the engine
 * computer (docs/architecture/files.md, "External apps and file managers"):
 * for a file, the default app, the chooser of the system where it has one,
 * and the file manager; for a folder, only the file manager. A file of
 * another computer opens as a copy, and has no file manager; a program or a
 * folder of another computer does not open here, and one item tells so.
 */
export function linkMenu(
  kind: 'file' | 'folder',
  target: ExternalTarget,
  host: Pick<TerminalFileHost, 'external' | 'apps' | 'remote' | 'platform'>,
  program = false,
): FileLinkItem[] {
  if (host.remote && kind === 'folder')
    return [{ label: 'This folder is on another computer' }]
  if (host.remote && program)
    return [{ label: 'Programs from another computer do not open here' }]
  const external = host.external
  if (!external) return []
  const item = (label: string, action: ExternalAction) => ({
    label,
    run: () => external(target, action),
  })
  const reveal = item(revealName(host.platform), 'reveal')
  if (kind === 'folder') return [reveal]
  const open = item('Open in default app', 'open')
  const openWith = openWithItem(host.platform, target, host.apps, (action) =>
    external(target, action),
  )
  // Only a local file can be revealed in the file manager.
  if (host.remote) return [open, openWith]
  return [open, openWith, reveal]
}

/** What a path that a terminal names leads to. */
type Resolved =
  | { kind: 'entry'; worktree: string; path: string; entry: 'file' | 'folder' }
  | { kind: 'loose'; token: string; name: string }
  | { kind: 'none'; reason: string }

/**
 * Whether a file outside the open worktrees opens in a tab of the host: a
 * text file, a Markdown file or a media file, never a PDF or an Office
 * document, which opens in another app.
 */
const opensInTab = (host: TerminalFileHost, name: string) =>
  host.openLoose !== undefined && !isDocument(name)

/** Whether a path names a share of another computer, which a lookup can wait for. */
const isShare = (path: string) => /^[\\/]{2}/.test(path)

/**
 * Where a path that a terminal names leads: an entry of an open worktree, a
 * file outside them that the engine located, or nothing, with the reason.
 */
async function resolve(
  host: TerminalFileHost,
  target: FileTarget,
  folder: string,
): Promise<Resolved> {
  const fromEngine = async (path: string, shown: string): Promise<Resolved> => {
    const location = await located(host, path)
    if (location?.kind === 'worktree')
      return {
        kind: 'entry',
        worktree: location.worktree,
        path: location.path,
        entry: location.entry,
      }
    if (location?.kind === 'loose')
      return { kind: 'loose', token: location.token, name: location.name }
    return {
      kind: 'none',
      reason: `${shown} does not exist on the engine computer, or the engine does not share it.`,
    }
  }
  if (inHome(target.path)) return fromEngine(target.path, target.path)
  const place = placeOf(target.path, folder, host.worktrees)
  if (!place)
    return {
      kind: 'none',
      reason: `${target.path} is relative, and the folder of the terminal is not known.`,
    }
  if ('outside' in place) {
    const shown = displayPath(place.outside)
    // A share of another computer can keep the engine waiting.
    if (!host.locate || isShare(place.outside))
      return {
        kind: 'none',
        reason: `${shown} is not in an open folder of the workspace.`,
      }
    return fromEngine(place.outside, shown)
  }
  return entryAt(host, place).then(
    (entry): Resolved =>
      entry
        ? {
            kind: 'entry',
            worktree: place.worktree,
            path: entry.path,
            entry: entry.kind,
          }
        : { kind: 'none', reason: `${target.path} does not exist.` },
    (error: unknown): Resolved => ({ kind: 'none', reason: errorText(error) }),
  )
}

/**
 * The file links of the terminals (docs/architecture/terminals.md,
 * "Links"). A path in the output is a link when it names an entry of an open
 * worktree, or a file outside them that the engine finds, as it finds a path
 * in its home folder. A click opens a file of a worktree at its line and
 * column, shows a folder in the Explorer, opens a file outside them in a tab
 * after a question in a window of the local engine, and tells why it opens
 * nothing else. The menu of a link opens it in another app, and a file
 * outside the worktrees also in a tab.
 */
export function terminalFileLinks(host: TerminalFileHost): FileLinkActions {
  return {
    async check(target, folder): Promise<CheckedFileLink | undefined> {
      const found = await resolve(host, target, folder)
      if (found.kind === 'entry')
        return {
          menu: linkMenu(
            found.entry,
            { worktree: found.worktree, path: found.path },
            host,
            found.entry === 'file' &&
              (await isRemoteProgram(host, {
                worktree: found.worktree,
                path: found.path,
              })),
          ),
        }
      if (found.kind === 'loose') {
        const menu = linkMenu(
          'file',
          { token: found.token },
          host,
          await isRemoteProgram(host, { token: found.token }),
        )
        if (!opensInTab(host, found.name)) return { menu }
        const inTab = {
          label: 'Open in tab',
          run: () => host.openLoose?.(found.token, target.line, target.column),
        }
        return { menu: [inTab, ...menu] }
      }
      return undefined
    },
    open(target: FileTarget, folder: string) {
      void resolve(host, target, folder).then((found) => {
        if (found.kind === 'none') host.refuse(found.reason)
        else if (found.kind === 'loose' && opensInTab(host, found.name))
          host.openLoose?.(found.token, target.line, target.column)
        else if (found.kind === 'loose') {
          const gesture = host.tracksMouse?.()
            ? pointerGestures.trackedLinkMenu.shortcut
            : pointerGestures.linkMenu.shortcut
          const hint = host.external
            ? ` ${gesture} the link to open it in another app.`
            : ''
          host.refuse(
            `${target.path} is not in an open folder of the workspace.${hint}`,
          )
        } else if (found.entry === 'folder')
          host.showFolder(found.worktree, found.path)
        else
          host.openFile(found.worktree, found.path, target.line, target.column)
      })
    },
  }
}
