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

/**
 * Whether an absolute path of an engine is a path of Windows: a drive, a UNC
 * name, or a device namespace. A path of macOS or Linux starts with one `/`.
 * So the folder of a terminal session tells the system that runs it.
 */
export function isWindowsPath(path: string): boolean {
  return /^(?:[a-z]:[/\\]|\\\\|\/\/[?.]\/)/i.test(path)
}
