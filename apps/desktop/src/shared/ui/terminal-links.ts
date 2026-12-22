/**
 * The file references in the output of a terminal program
 * (docs/architecture/terminals.md, "File links"): absolute Windows and Unix
 * paths, paths relative to the current folder of the terminal, and file
 * URLs, each with an optional line and column. One rule set serves every
 * program; the engine decides later if a reference names a file.
 */

/** A file, and a place in it: the line and the column count from 1. */
export interface FileTarget {
  path: string
  line?: number
  column?: number
}

/** A reference in a line of text: its text, its place, and its file. */
export interface FileLink {
  text: string
  /** The first and the end index of the reference in the line. */
  start: number
  end: number
  target: FileTarget
}

// A name in a path: no space, no separator, and none of the characters that
// end a path in text, such as quotes, brackets, and the colon of a line.
const name = String.raw`[^\s\\/:*?"'<>|()[\]{},;]+`
// A reference starts at the start of the text or after a character that
// cannot be part of a path, so a part of a web link is never a reference.
const boundary = String.raw`(?<=^|[\s(\[{'"<>,;=])`
const place = String.raw`(?::(?<line>\d+)(?::(?<column>\d+))?|\((?<pline>\d+)(?:,\s?(?<pcolumn>\d+))?\))?`
const paths = [
  // C:\dir\file and C:/dir/file
  String.raw`[A-Za-z]:[\\/](?:${name}[\\/])*${name}`,
  // \\server\share\file
  String.raw`\\\\${name}\\${name}(?:\\${name})*`,
  // /dir/file
  String.raw`/(?:${name}/)*${name}`,
  // dir/file, ./file, ../dir/file, and dir\file
  String.raw`(?:\.{1,2}[\\/])?(?:${name}[\\/])+${name}`,
  // file.ext, only with a line
  String.raw`${name}\.[A-Za-z0-9]+(?=:\d|\(\d)`,
]
const reference = new RegExp(
  String.raw`${boundary}(?:(?<url>file://[^\s'"<>()]+)|(?<path>${paths.join('|')})${place})`,
  'gu',
)

/** Finds each file reference in a line of terminal output, in order. */
export function findFileLinks(text: string): FileLink[] {
  const links: FileLink[] = []
  for (const match of text.matchAll(reference)) {
    const groups = match.groups ?? {}
    const start = match.index ?? 0
    let link = match[0]
    let target: FileTarget | undefined
    if (groups.url) {
      target = fileUrlTarget(groups.url)
    } else if (groups.path) {
      const line = groups.line ?? groups.pline
      const column = groups.column ?? groups.pcolumn
      let path = groups.path
      // A sentence can end right after a path.
      if (!line) {
        path = path.replace(/\.+$/, '')
        link = path
      }
      const relative = !/^(?:[A-Za-z]:|[\\/])/.test(path)
      // A word with a slash, such as 3/4, is not a path.
      if (!relative || /\p{L}/u.test(path))
        target = {
          path,
          ...(line && { line: Number(line) }),
          ...(column && { column: Number(column) }),
        }
    }
    if (target)
      links.push({ text: link, start, end: start + link.length, target })
  }
  return links
}

/**
 * Reads the file of a file URL, as a hyperlink of a program names it
 * (OSC 8): `file:///C:/dir/file` on Windows and `file://host/dir/file` on
 * Unix. The program runs on the engine computer, so the host does not change
 * the path. A line and a column can follow the path (`:12:4`) or be the
 * fragment (`#L12`, `#L12C4`).
 */
export function fileUrlTarget(uri: string): FileTarget | undefined {
  let path: string
  let hash: string
  try {
    const url = new URL(uri)
    if (url.protocol !== 'file:') return undefined
    path = decodeURIComponent(url.pathname)
    hash = url.hash
  } catch {
    return undefined
  }
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1)
  let place = /^#L?(\d+)(?:[C:,](\d+))?$/i.exec(hash)
  if (!place) {
    place = /:(\d+)(?::(\d+))?$/.exec(path)
    if (place) path = path.slice(0, place.index)
  }
  if (path === '' || path === '/') return undefined
  return {
    path,
    ...(place && { line: Number(place[1]) }),
    ...(place?.[2] && { column: Number(place[2]) }),
  }
}
