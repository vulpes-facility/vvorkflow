import { displayPath } from '@/shared/lib'

export { displayPath }

export function worktreeName(path: string): string {
  const name = displayPath(path)
  const separator = name.startsWith('/') ? '/' : '\\'
  return name.split(separator).at(-1) || name
}

/** Join an engine root and a slash-separated relative path without changing the root's namespace. */
export function childPath(root: string, relative: string): string {
  if (!relative) return root
  if (!root) return relative
  const separator = /^(?:[a-z]:\\|\\\\)/i.test(root) ? '\\' : '/'
  return (
    root +
    (root.endsWith(separator) ? '' : separator) +
    relative.replaceAll('/', separator)
  )
}
