import { isWindowsPath } from './display-path'

// The names of the paths of an engine (docs/conventions/engineering.md,
// "Normalize paths at each boundary"). A path in a worktree is relative, with
// `/` between its names. An absolute path keeps the exact text of its
// engine: a path of Windows has `\` or `/` between its names, and a path of
// macOS or Linux has `/`, so a name there can hold a `\`.

/** The last name of a path in a worktree: `src/main.rs` gives `main.rs`. */
export function relativeName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** The folder of a path in a worktree, or `''` for an entry at its top. */
export function relativeParent(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

/** The position of the last separator of an absolute path, or -1. */
function lastSeparator(path: string): number {
  return isWindowsPath(path)
    ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    : path.lastIndexOf('/')
}

/** The path with no separator at its end, unless it is a root, such as `/` or `C:\`. */
function trimEnd(path: string): string {
  if (/^[a-z]:[/\\]$/i.test(path)) return path
  return path.replace(isWindowsPath(path) ? /(?<=.)[/\\]+$/ : /(?<=.)\/+$/, '')
}

/**
 * The last name of an absolute path of an engine, also with a separator at
 * its end. A root, such as `/` or `C:\`, is its own name. A path in a
 * worktree, which has no root, gives its last name too.
 */
export function absoluteName(path: string): string {
  const trimmed = trimEnd(path)
  return trimmed.slice(lastSeparator(trimmed) + 1) || trimmed
}

/**
 * The folder of an absolute path of an engine, with the separator of the
 * path: `/` and `C:\` for an entry at a root. A root is its own folder.
 */
export function absoluteParent(path: string): string {
  const trimmed = trimEnd(path)
  const cut = lastSeparator(trimmed)
  if (cut < 0) return trimmed
  const folder = trimmed.slice(0, cut)
  if (/^[a-z]:$/i.test(folder)) return folder + trimmed[cut]
  return folder || trimmed.slice(0, 1)
}
