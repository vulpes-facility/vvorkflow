// Sample repositories for the stories and the screen capture. It never goes into `src/`.
import {
  entryNodeId,
  repositoryNodeId,
  worktreeNodeId,
  type ChangedItem,
  type DirectoryItem,
  type ExplorerRepository,
  type ExplorerSource,
  type GitStatus,
  type SearchMatch,
  type SearchOptions,
  type FileSource,
} from '../src/pages/workbench'

declare global {
  interface Window {
    /** The time in milliseconds that each answer of `locateEntry` waits. */
    locateDelay?: number
  }
}

/** A sample file or folder: the whole tree at once, as the engine never sends it. */
export type SampleEntry =
  | { kind: 'file'; id: string; name: string; status?: GitStatus }
  | { kind: 'folder'; id: string; name: string; children: SampleEntry[] }

export interface SampleRepository {
  project?: string
  id: string
  name: string
  worktrees: {
    id: string
    branch: string
    path: string
    current?: boolean
    children: SampleEntry[]
  }[]
}

function file(id: string, name: string, status?: GitStatus): SampleEntry {
  return { kind: 'file', id, name, status }
}

function folder(
  id: string,
  name: string,
  children: SampleEntry[],
): SampleEntry {
  return { kind: 'folder', id, name, children }
}

/** A chain of folders, `level-1` to `level-<depth>`, with one file at the end. */
function deepChain(depth: number): SampleEntry {
  let entry = file(`deep/${depth}/leaf`, 'leaf.txt')
  for (let level = depth; level >= 1; level--)
    entry = folder(`deep/${level}`, `level-${level}`, [entry])
  return entry
}

export const repositories: SampleRepository[] = [
  {
    id: 'vvorkflow',
    name: 'vvorkflow',
    worktrees: [
      {
        id: 'vvorkflow/terminal-tabs',
        branch: 'feat/terminal-tabs',
        path: '~/code/vvorkflow.terminal-tabs',
        current: true,
        children: [
          folder('tt/apps', 'apps', [
            folder('tt/apps/desktop', 'desktop', [
              folder('tt/apps/desktop/src', 'src', [
                folder('tt/apps/desktop/src/pages', 'pages', [
                  folder('tt/apps/desktop/src/pages/workbench', 'workbench', [
                    file('tt/terminal-tab.tsx', 'terminal-tab.tsx', 'added'),
                    file('tt/editor-area.tsx', 'editor-area.tsx', 'modified'),
                    file('tt/status-bar.tsx', 'status-bar.tsx'),
                  ]),
                ]),
                file('tt/merge-notes.md', 'merge-notes.md', 'conflict'),
                file('tt/old-shell.tsx', 'old-shell.tsx', 'deleted'),
              ]),
              file('tt/package.json', 'package.json', 'modified'),
            ]),
          ]),
          folder('tt/dist', 'dist', [
            file('tt/dist/index.js', 'index.js', 'ignored'),
          ]),
          file('tt/scratch.md', 'scratch.md', 'untracked'),
          file('tt/README.md', 'README.md'),
        ],
      },
      {
        id: 'vvorkflow/main',
        branch: 'main',
        path: '~/code/vvorkflow',
        children: [file('m/README.md', 'README.md')],
      },
      {
        id: 'vvorkflow/explorer',
        branch: 'feat/explorer',
        path: '~/code/vvorkflow.explorer',
        children: [
          deepChain(30),
          file('ex/explorer-tree.tsx', 'explorer-tree.tsx', 'modified'),
        ],
      },
    ],
  },
  {
    id: 'atlas-api',
    name: 'atlas-api',
    worktrees: [
      {
        id: 'atlas/main',
        branch: 'main',
        path: '~/code/atlas/api',
        children: [file('at/go.mod', 'go.mod')],
      },
      {
        id: 'atlas/orders',
        branch: 'fix/order-cancel',
        path: '~/code/atlas/api.order-cancel',
        children: [file('at/cancel.go', 'cancel.go', 'modified')],
      },
      {
        id: 'atlas/billing',
        branch: 'feat/billing',
        path: '~/code/atlas/api.billing',
        children: [file('at/billing.go', 'billing.go', 'added')],
      },
    ],
  },
]

/**
 * A repository with a folder of 2,000 files, as many as the engine sends for
 * a large folder, for the Explorer that renders only the rows near its
 * scroll area.
 */
const largePath = '~/code/large'
export const largeRepositories: SampleRepository[] = [
  {
    id: 'large',
    name: 'large',
    worktrees: [
      {
        id: 'large/main',
        branch: 'main',
        path: largePath,
        current: true,
        children: [
          folder(
            'large/big',
            'big',
            Array.from({ length: 2000 }, (_, index) =>
              file(
                `large/big/${index}`,
                `file-${String(index + 1).padStart(4, '0')}.ts`,
              ),
            ),
          ),
          file('large/readme', 'README.md'),
        ],
      },
    ],
  },
]

/** The nodes that the large story shows open: the repository and its worktree. */
export const largeExpandedPaths = [
  repositoryNodeId({
    name: 'large',
    git: true,
    worktrees: [{ path: largePath }],
  }),
  worktreeNodeId(largePath),
]

/** The nodes that the Explorer story shows open: the current worktree, down to the deep folder. */
const current = '~/code/vvorkflow.terminal-tabs'
export const expandedPaths = [
  repositoryNodeId({
    name: 'vvorkflow',
    git: true,
    worktrees: [{ path: current }],
  }),
  worktreeNodeId(current),
  ...[
    'apps',
    'apps/desktop',
    'apps/desktop/src',
    'apps/desktop/src/pages',
    'apps/desktop/src/pages/workbench',
    'dist',
  ].map((folder) => entryNodeId(current, folder)),
  repositoryNodeId({
    name: 'atlas-api',
    git: true,
    worktrees: [{ path: '~/code/atlas/api' }],
  }),
]

/** The repositories of the samples, as the engine sends them when it opens a folder. */
export function sampleRepositories(
  samples: SampleRepository[],
): ExplorerRepository[] {
  return samples.map((sample) => ({
    name: sample.name,
    project: sample.project,
    repositoryId: sample.project,
    git: true,
    worktrees: sample.worktrees.map(({ path, branch, current }) => ({
      path,
      branch,
      current,
    })),
  }))
}

/**
 * A source that serves the samples as the engine would: one folder at a time,
 * and the changed paths of a worktree. A folder whose files are all ignored is
 * one ignored path that ends with `/`, as git reports it. It changes the
 * entries of a copy of the samples, and refuses a name that is there, as the
 * engine does.
 *
 * The id stays the same for new samples, so the queries keep their answers
 * until they read again.
 */
/**
 * Whether a sample file has the letters of the text of Quick Open in order.
 * The engine ranks the files for the app.
 */
function hasLetters(path: string, query: string) {
  let at = 0
  for (const letter of query.trim().toLowerCase()) {
    at = path.toLowerCase().indexOf(letter, at)
    if (at < 0) return false
    at += letter.length
  }
  return true
}

export function sampleSource(
  original: SampleRepository[],
  read?: FileSource['read'],
  write?: FileSource['write'],
): ExplorerSource {
  const samples = structuredClone(original)
  const worktree = (path: string) =>
    samples
      .flatMap((sample) => sample.worktrees)
      .find((candidate) => candidate.path === path)
  /** The entries of a folder, or none for a folder that is not there. */
  const entriesOf = (path: string, relative: string) => {
    let entries = worktree(path)?.children
    for (const name of relative.split('/').filter(Boolean)) {
      const next = entries?.find((entry) => entry.name === name)
      entries = next?.kind === 'folder' ? next.children : undefined
    }
    return entries
  }
  const split = (relative: string) => {
    const slash = relative.lastIndexOf('/')
    return slash < 0
      ? { parent: '', name: relative }
      : { parent: relative.slice(0, slash), name: relative.slice(slash + 1) }
  }
  /** The folder of a new entry, which has no entry of that name. */
  const place = (path: string, relative: string) => {
    const { parent, name } = split(relative)
    const entries = entriesOf(path, parent)
    if (!entries) throw new Error(`${parent} does not exist.`)
    if (entries.some((entry) => entry.name === name))
      throw Object.assign(new Error(`${relative} is there already.`), {
        code: 'conflict',
      })
    return { entries, name }
  }
  const take = (path: string, relative: string) => {
    const { parent, name } = split(relative)
    const entries = entriesOf(path, parent)
    const index = entries?.findIndex((entry) => entry.name === name) ?? -1
    if (!entries || index < 0) throw new Error(`${relative} does not exist.`)
    return entries.splice(index, 1)[0]!
  }
  const change = (action: () => void) =>
    new Promise<void>((resolve) => {
      action()
      resolve()
    })
  /** The paths of the files of a worktree, in the order of the tree. */
  const filesOf = (entries: SampleEntry[], prefix = ''): string[] =>
    entries.flatMap((entry) =>
      entry.kind === 'file'
        ? [prefix + entry.name]
        : filesOf(entry.children, `${prefix}${entry.name}/`),
    )
  /**
   * The search of the engine, on the texts of `read`, with no limit: one
   * page for each file with matches.
   */
  const matcherOf = (
    query: string,
    { matchCase, wholeWord, regex }: SearchOptions,
  ) => {
    let pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (wholeWord) pattern = `\\b(?:${pattern})\\b`
    try {
      return new RegExp(pattern, matchCase ? 'g' : 'gi')
    } catch (error) {
      throw new Error(`The query is not a valid expression: ${String(error)}`)
    }
  }
  /** The matches of the text of a file, as the engine gives them. */
  const matchesOf = (
    file: string,
    { text, version }: { text: string; version: string },
    matcher: RegExp,
  ) => {
    const matches: SearchMatch[] = []
    for (const found of text.matchAll(matcher)) {
      if (!found[0]) continue
      const before = text.slice(0, found.index).split('\n')
      const column = before.at(-1)!.length
      matches.push({
        version,
        path: file,
        line: before.length,
        column,
        preview: text.slice(found.index - column).split('\n')[0]!,
        start: column,
        length: found[0].length,
      })
    }
    return matches
  }
  const searchText: ExplorerSource['searchText'] = async function* (
    path,
    query,
    options,
  ) {
    const { folder, include, exclude } = options
    const matcher = matcherOf(query, options)
    for (const file of filesOf(worktree(path)?.children ?? [])) {
      const fits = (glob: string) =>
        glob.split(',').some((part) => {
          const pattern = part
            .trim()
            .replaceAll('.', '\\.')
            .replaceAll('**/', '')
            .replaceAll('*', '.*')
          return new RegExp('(^|/)' + pattern + '($|/)').test(file)
        })
      if (
        (folder && !file.startsWith(folder + '/')) ||
        (include && !fits(include)) ||
        (exclude && fits(exclude))
      )
        continue
      const snapshot = await read!(path, file).catch(() => undefined)
      if (!snapshot) continue
      const matches = matchesOf(file, snapshot, matcher)
      if (matches.length) yield { matches, truncated: false }
    }
  }
  return {
    id: 'sample',
    // The file hyperlink outside the worktrees in the terminal link story,
    // and a file of the home folder that a test prints. A test can make
    // each answer wait as long as a request to the engine.
    locateEntry: async (path) => {
      if (window.locateDelay)
        await new Promise((done) => setTimeout(done, window.locateDelay))
      if (path === '~/notes/plan.md')
        return { kind: 'loose', token: 'plan', name: 'plan.md' }
      if (path === '/etc/hosts')
        return { kind: 'loose', token: 'hosts', name: 'hosts' }
      if (path === '/tmp/shot.png')
        return { kind: 'loose', token: 'shot', name: 'shot.png' }
      if (path === '/tmp/report.htm')
        return { kind: 'loose', token: 'report', name: 'report.htm' }
      if (path === 'C:\\Windows\\win.ini')
        return { kind: 'loose', token: 'win', name: 'win.ini' }
      return { kind: 'none' }
    },
    searchFiles:
      read &&
      (async (paths, query) => ({
        files: paths
          .flatMap((path) =>
            filesOf(worktree(path)?.children ?? []).map((file) => ({
              worktree: path,
              path: file,
            })),
          )
          .filter(({ path }) => hasLetters(path, query))
          // The shorter paths first, as most of the best ones are.
          .sort((a, b) => a.path.length - b.path.length)
          .slice(0, 100),
      })),
    replaceMatches:
      read &&
      write &&
      (async ({ search, path, expected, replacement, count, index }) => {
        const { text } = await read(search.worktree, path)
        const matcher = matcherOf(search.query, search)
        if (matchesOf(path, { text, version: '' }, matcher).length !== count)
          throw new Error('The results changed. Search again.')
        // Each match, or only the match `index`, as the engine replaces.
        let seen = -1
        const written = text.replace(matcher, (...found: string[]) => {
          seen += 1
          if (index !== undefined && seen !== index) return found[0]!
          return search.regex
            ? found[0]!.replace(matcherOf(search.query, search), replacement)
            : replacement
        })
        const result = await write(search.worktree, path, written, expected)
        if ('conflict' in result) throw new Error('File changed.')
        return {
          matches: matchesOf(
            path,
            await read(search.worktree, path),
            matcherOf(search.query, search),
          ),
          truncated: false,
        }
      }),
    searchText: read && searchText,
    listDirectory: (path, relative) =>
      Promise.resolve(
        (entriesOf(path, relative) ?? []).map(
          ({ name, kind }): DirectoryItem => ({
            name,
            kind,
          }),
        ),
      ),
    createFile: (path, relative) =>
      change(() => {
        const { entries, name } = place(path, relative)
        entries.push(file(`${path}/${relative}`, name, 'untracked'))
      }),
    createDirectory: (path, relative) =>
      change(() => {
        const { entries, name } = place(path, relative)
        entries.push(folder(`${path}/${relative}`, name, []))
      }),
    copyEntry: (path, from, to) =>
      change(() => {
        const { parent, name } = split(from)
        const original = entriesOf(path, parent)?.find(
          (item) => item.name === name,
        )
        if (!original) throw new Error('The source no longer exists.')
        const dest = place(path, to)
        dest.entries.push({ ...structuredClone(original), name: dest.name })
      }),
    renameEntry: (path, from, to) =>
      change(() => {
        const { entries, name } = place(path, to)
        entries.push({ ...take(path, from), name })
      }),
    deleteEntry: (path, relative) =>
      change(() => {
        take(path, relative)
      }),
    readStatus: (path) => {
      const changes: ChangedItem[] = []
      const walk = (entries: SampleEntry[], prefix: string) => {
        for (const entry of entries) {
          const relative = prefix + entry.name
          if (entry.kind === 'file') {
            if (entry.status)
              changes.push({ path: relative, status: entry.status })
          } else if (
            entry.children.length > 0 &&
            entry.children.every(
              (child) => child.kind === 'file' && child.status === 'ignored',
            )
          ) {
            changes.push({ path: `${relative}/`, status: 'ignored' })
          } else {
            walk(entry.children, `${relative}/`)
          }
        }
      }
      walk(worktree(path)?.children ?? [], '')
      return Promise.resolve(changes)
    },
  }
}
