// The engine can be on another OS. Keep its exact paths as keys and request
// arguments. Only shorten Windows drive and UNC names at the point of display.
export function displayPath(path: string): string {
  const normal = path
    .replace(/^[/\\]{2}\?[/\\](?=[a-z]:[/\\])/i, '')
    .replace(/^[/\\]{2}\?[/\\]UNC[/\\]/i, '\\\\')
  return /^(?:[a-z]:[/\\]|\\\\[^?.\\])/i.test(normal)
    ? normal.replaceAll('/', '\\')
    : path
}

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
