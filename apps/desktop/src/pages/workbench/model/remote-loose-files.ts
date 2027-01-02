import { locatePath } from './file-links'
import type { LooseFileSource } from './files'
import type { LocateLinks } from '@/shared/api'

/** What a remote window reads the files outside the worktrees with. */
export interface RemoteLooseReads extends Omit<LooseFileSource, 'local'> {
  /** Finds where a path is, as for a terminal link. */
  locate: LocateLinks
  /** Whether an error says that the engine no longer has the token. */
  gone: (error: unknown) => boolean
}

/** The file of a tab: its path, and its token on the connection of now. */
interface Kept {
  readonly path: string
  token: string
  /** The search for a new token, which the reads of the tab share. */
  search?: Promise<void>
}

/**
 * The files outside the open worktrees in a window of a remote engine, which
 * only reads them (`docs/architecture/files.md`, "Files outside the
 * worktrees"). The tokens of the engine end with their connection, so a read
 * that finds no token looks up the path of the tab again, with each check of
 * a new link, and shows the file that is there then. A path that now leads
 * to another place ends the tab, because the tab shows its real path. A tab
 * keeps the token of its open as its name.
 */
export function remoteLooseFiles({
  locate,
  gone,
  readRange,
  ...engine
}: RemoteLooseReads): LooseFileSource {
  const tabs = new Map<string, Kept>()

  async function find(name: string, tab: Kept, reason: unknown) {
    const found = await locatePath(locate, tab.path, [])
    if (found.kind !== 'loose') throw reason
    const path = await engine.open(found.token)
    // The tab can close during the search, and then nobody ends this token.
    if (path !== tab.path || tabs.get(name) !== tab) {
      void engine.close(found.token).catch(() => {})
      throw reason
    }
    tab.token = found.token
  }

  async function withToken<T>(
    name: string,
    ask: (token: string) => Promise<T>,
  ): Promise<T> {
    const tab = tabs.get(name)
    if (!tab) return ask(name)
    const { token } = tab
    try {
      return await ask(token)
    } catch (error) {
      if (!gone(error)) throw error
      if (tab.token === token) {
        tab.search ??= find(name, tab, error).finally(() => {
          tab.search = undefined
        })
        await tab.search
      }
      return ask(tab.token)
    }
  }

  return {
    async open(token) {
      const path = await engine.open(token)
      tabs.set(token, { path, token })
      return path
    },
    async close(name) {
      const token = tabs.get(name)?.token ?? name
      tabs.delete(name)
      await engine.close(token)
    },
    read: (name) => withToken(name, engine.read),
    readRange:
      readRange &&
      ((name, range) => withToken(name, (token) => readRange(token, range))),
    mediaUrl: (name, file) =>
      withToken(name, (token) => engine.mediaUrl(token, file)),
  }
}
