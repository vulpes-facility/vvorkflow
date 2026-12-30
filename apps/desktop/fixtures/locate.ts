// The places of links for the stories. It never goes into `src/`.
import type { LocateLinks, Location } from '../src/shared/api'
import type { SampleEntry } from './repositories'

declare global {
  interface Window {
    /** The time in milliseconds that each answer of `sampleLocate` waits. */
    locateDelay?: number
  }
}

/** The files outside the worktrees, by their tokens in `loose-files.ts`. */
const looseFiles: Record<string, { token: string; name: string }> = {
  '~/notes/plan.md': { token: 'plan', name: 'plan.md' },
  '/etc/hosts': { token: 'hosts', name: 'hosts' },
  '/tmp/shot.png': { token: 'shot', name: 'shot.png' },
  '/tmp/report.htm': { token: 'report', name: 'report.htm' },
  'c:/windows/win.ini': { token: 'win', name: 'win.ini' },
}

const isAbsolute = (path: string) => /^(?:[a-z]:|~)?[\\/]/i.test(path)

/** An absolute path with `/`, with no `.` and no `..`. */
function normal(path: string): string {
  const names: string[] = []
  for (const name of path.split(/[\\/]+/))
    if (name === '..') names.pop()
    else if (name !== '.') names.push(name)
  return names.join('/')
}

/** The tree of the files at `paths`. */
export function treeOf(paths: readonly string[]): SampleEntry[] {
  const folders = new Map<string, string[]>()
  const files: SampleEntry[] = []
  for (const path of paths) {
    const [name = '', ...rest] = path.split('/')
    if (rest.length === 0) files.push({ kind: 'file', id: path, name })
    else folders.set(name, [...(folders.get(name) ?? []), rest.join('/')])
  }
  const tree = [...folders].map(([name, inside]): SampleEntry => {
    return { kind: 'folder', id: name, name, children: treeOf(inside) }
  })
  return [...tree, ...files]
}

/**
 * Finds the paths of links as the engine does, in the sample worktrees and
 * in the few files outside them.
 */
export function sampleLocate(
  entries: (worktree: string) => readonly SampleEntry[] | undefined,
): LocateLinks {
  function place(full: string, worktrees: readonly string[]): Location {
    // Windows compares names without case.
    const fold = (text: string) =>
      /^[a-z]:/i.test(full) ? text.toLowerCase() : text
    const path = normal(full)
    const worktree = worktrees
      .filter((root) => fold(`${path}/`).startsWith(fold(`${normal(root)}/`)))
      .toSorted((a, b) => b.length - a.length)[0]
    if (worktree === undefined) {
      const loose = looseFiles[fold(path)]
      return loose ? { kind: 'loose', ...loose } : { kind: 'none' }
    }
    const names = path.slice(normal(worktree).length).split('/').filter(Boolean)
    let folder = entries(worktree)
    let entry: 'file' | 'folder' = 'folder'
    const found: string[] = []
    for (const name of names) {
      const next = folder?.find((other) => fold(other.name) === fold(name))
      if (!next) return { kind: 'missing', worktree, path: names.join('/') }
      entry = next.kind
      folder = next.kind === 'folder' ? next.children : undefined
      found.push(next.name)
    }
    return { kind: 'worktree', worktree, path: found.join('/'), entry }
  }
  return async ({ base, paths, worktrees, outside }) => {
    if (window.locateDelay)
      await new Promise((done) => setTimeout(done, window.locateDelay))
    const starts = (path: string) => {
      if (base.kind === 'document')
        return [
          path.startsWith('/')
            ? base.worktree
            : `${base.worktree}/${base.path}/..`,
        ]
      if (isAbsolute(path)) return ['']
      return [base.reported, base.started].filter(
        (folder) => folder !== undefined && isAbsolute(folder),
      )
    }
    return paths.map((path) => {
      const found = starts(path).map((start) =>
        place(start ? `${start}/${path}` : path, worktrees),
      )
      const best =
        found.find(({ kind }) => kind === 'worktree' || kind === 'loose') ??
        found.find(({ kind }) => kind === 'missing')
      if (!best || (best.kind === 'loose' && !outside)) return { kind: 'none' }
      return best
    })
  }
}
