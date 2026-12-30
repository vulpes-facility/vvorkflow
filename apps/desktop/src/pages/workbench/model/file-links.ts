import { isDocument } from './documents'
import { openWithItem, revealName } from './explorer'
import type { NoticeSource } from './notices'
import { pointerGestures } from './pointer-gestures'
import { DEFAULT_SETTINGS } from './settings'
import {
  locateLink,
  type ExternalEntryApps,
  type ExternalAction,
  type ExternalTarget,
  type LinkBase,
  type LocateLinks,
  type Location,
  type RemoteFileClass,
} from '@/shared/api'
import { errorText, type Platform } from '@/shared/lib'
import type {
  CheckedFileLink,
  FileLinkActions,
  FileLinkItem,
  FileTarget,
  LinkFolders,
} from '@/shared/ui'

/** Finds the file of an absolute path, as a link of a terminal finds it. */
export const locatePath = (
  locate: LocateLinks,
  path: string,
  worktrees: readonly string[],
) =>
  locateLink(locate, {
    base: { kind: 'terminal' },
    path,
    worktrees,
    outside: true,
  })

/** What the workbench does with the files that a link names. */
export interface FileLinkHost {
  worktrees: readonly string[]
  /** Last extensions that a terminal click opens in the default app. */
  defaultAppExtensions?: readonly string[]
  /** The one resolver of paths, in the engine. */
  locate: LocateLinks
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
  refuse: (source: NoticeSource, reason: string) => void
  /**
   * Opens a local entry or a checked copy of a remote file in another app.
   * A host with none, such as a story, has no such menu items.
   */
  apps?: ExternalEntryApps
  external?: (target: ExternalTarget, action: ExternalAction) => void
  /** Whether the engine runs on another computer. */
  remote?: boolean
  /**
   * Opens a file outside the open worktrees in a tab, at a line and a column
   * from 1: after the question of the workbench in a window of the local
   * engine, and only to read in a window of a remote one. A host with none,
   * such as a story, tells why such a file does not open.
   */
  openLoose?: (token: string, line?: number, column?: number) => void
  /**
   * The class of a file on the engine, by its name, its first bytes
   * and its execute bit. A host with none, and a class that the host cannot
   * tell, count as a program, which does not open here.
   */
  classify?: (target: ExternalTarget) => Promise<RemoteFileClass>
  /** The system of this computer, which names the actions. */
  platform: Platform
}

/**
 * The remote menu and a default-app click on either engine require a
 * successful probe. A click checks again even if a hover checked the file.
 */
async function defaultAppRefusal(
  host: FileLinkHost,
  target: ExternalTarget,
): Promise<string | undefined> {
  const found = await host.classify?.(target).catch(() => undefined)
  if (found === 'other' || found === 'macroOffice') return undefined
  return found === 'executable'
    ? 'A terminal link cannot run a program or shortcut.'
    : 'The file type could not be checked. The link cannot open it in the default app.'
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
  host: Pick<FileLinkHost, 'external' | 'apps' | 'remote' | 'platform'>,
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

/** A file or a folder that a link leads to. */
type Found = Extract<Location, { kind: 'worktree' | 'loose' }>

/**
 * Whether a file outside the open worktrees opens in a tab of the host: a
 * text file, a Markdown file or a media file, never a PDF or an Office
 * document, which opens in another app.
 */
const opensInTab = (host: FileLinkHost, name: string) =>
  host.openLoose !== undefined && !isDocument(name)

/** Only the last extension of the resolved file name counts. */
export function opensInDefaultApp(path: string, extensions: readonly string[]) {
  const suffix = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase()
  return (
    !!suffix &&
    extensions.some((extension) => extension.toLowerCase() === suffix)
  )
}

/**
 * A click and the menu use the same resolved target. Only an entry in a
 * worktree or a loose file with a local editor can offer a tab.
 */
function fileActions(
  host: FileLinkHost,
  found: Found,
  { line, column }: FileTarget,
) {
  const entry: ExternalTarget =
    found.kind === 'loose'
      ? { token: found.token }
      : { worktree: found.worktree, path: found.path }
  const name = found.kind === 'loose' ? found.name : found.path
  const inTab =
    found.kind === 'worktree'
      ? () => host.openFile(found.worktree, found.path, line, column)
      : opensInTab(host, name)
        ? () => host.openLoose?.(found.token, line, column)
        : undefined
  const defaultApp = opensInDefaultApp(
    name,
    host.defaultAppExtensions ?? DEFAULT_SETTINGS.terminalDefaultAppExtensions,
  )
  return { entry, inTab, defaultApp }
}

/**
 * The link of a path in the output that leads to `found`, with its menu, or
 * null for a path with no answer in time.
 */
async function checkedLink(
  host: FileLinkHost,
  target: FileTarget,
  found: Location | undefined,
): Promise<CheckedFileLink | null | undefined> {
  if (found?.kind === 'late') return null
  if (found?.kind !== 'worktree' && found?.kind !== 'loose') return undefined
  const { entry, inTab, defaultApp } = fileActions(host, found, target)
  if (found.kind === 'worktree' && found.entry === 'folder')
    return { menu: linkMenu('folder', entry, host) }
  const menu = linkMenu(
    'file',
    entry,
    host,
    host.remote && !!(await defaultAppRefusal(host, entry)),
  )
  if (inTab && (defaultApp || found.kind === 'loose'))
    menu.unshift({ label: 'Open in tab', run: inTab })
  return { menu }
}

/**
 * Follows a link by a click, which always looks for its file again: a folder
 * shows in the Explorer, and a file opens in a tab or, with an extension of
 * the host, in its default app. A notice tells why a link opens nothing.
 *
 * @param hint How to open a file that has no tab, or an empty text.
 */
async function follow(
  host: FileLinkHost,
  source: NoticeSource,
  base: LinkBase,
  target: FileTarget,
  hint = () => '',
) {
  const refuse = (reason: string) => host.refuse(source, reason)
  const { path } = target
  const { locate, worktrees } = host
  let found: Awaited<ReturnType<typeof locateLink>>
  try {
    found = await locateLink(locate, { base, path, worktrees, outside: true })
  } catch (error) {
    return refuse(errorText(error))
  }
  if (found.kind === 'missing') return refuse(`${path} does not exist.`)
  if (found.kind === 'none')
    return refuse(
      `${path} does not exist on the engine computer, or this window cannot open it.`,
    )
  if (found.kind === 'worktree' && found.entry === 'folder')
    return host.showFolder(found.worktree, found.path)
  const { entry, inTab, defaultApp } = fileActions(host, found, target)
  if (defaultApp && host.external) {
    const reason = await defaultAppRefusal(host, entry)
    return reason ? refuse(reason) : host.external(entry, 'open')
  }
  if (inTab) return inTab()
  refuse(`${path} is not in an open folder of the workspace.${hint()}`)
}

/**
 * The file links of a terminal (docs/architecture/terminals.md, "Links",
 * rules 11 and 16). The menu keeps the editor action for a file whose
 * click uses the default app.
 *
 * @param tracksMouse Whether the program of the terminal now asks for mouse
 *   reports.
 */
export function terminalFileLinks(
  host: FileLinkHost,
  session?: string,
  tracksMouse?: () => boolean,
): FileLinkActions {
  const base = (folders: LinkFolders): LinkBase => ({
    kind: 'terminal',
    session,
    ...folders,
  })
  return {
    menuKey: host.defaultAppExtensions,
    async check(targets, folders) {
      const found = await host.locate({
        base: base(folders),
        paths: targets.map(({ path }) => path),
        worktrees: host.worktrees,
        outside: true,
      })
      return Promise.all(
        targets.map((target, index) => checkedLink(host, target, found[index])),
      )
    },
    open(target, folders) {
      void follow(host, 'Terminal', base(folders), target, () => {
        if (!host.external) return ''
        const gesture = tracksMouse?.()
          ? pointerGestures.trackedLinkMenu.shortcut
          : pointerGestures.linkMenu.shortcut
        return ` ${gesture} the link to open it in another app.`
      })
    },
  }
}

/**
 * Follows the path of a link of a Markdown document of a worktree
 * (docs/architecture/files.md, "Paths of links"). It opens no default app,
 * because the text of the link can show another name than its file has.
 */
export function openDocumentLink(
  host: FileLinkHost,
  document: { worktree: string; path: string },
  path: string,
) {
  const { worktree } = document
  const base: LinkBase = { kind: 'document', worktree, path: document.path }
  void follow({ ...host, defaultAppExtensions: [] }, 'Files', base, { path })
}
