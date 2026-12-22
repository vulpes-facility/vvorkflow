import type { ILink, Terminal } from '@xterm/xterm'

/**
 * The file references in the output of a terminal program
 * (docs/architecture/terminals.md, "Links"): absolute Windows and Unix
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
 * The decoded path of a file URL and its fragment: `file:///C:/dir` on
 * Windows and `file://host/dir` on Unix. The program runs on the engine
 * computer, so the host does not change the path.
 */
function fileUrl(uri: string): { path: string; hash: string } | undefined {
  try {
    const url = new URL(uri)
    if (url.protocol !== 'file:') return undefined
    const path = decodeURIComponent(url.pathname)
    return {
      path: /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path,
      hash: url.hash,
    }
  } catch {
    return undefined
  }
}

/**
 * Reads the file of a file URL, as a hyperlink of a program names it
 * (OSC 8). A line and a column can follow the path (`:12:4`) or be the
 * fragment (`#L12`, `#L12C4`).
 */
export function fileUrlTarget(uri: string): FileTarget | undefined {
  const url = fileUrl(uri)
  if (!url) return undefined
  let { path } = url
  let place = /^#L?(\d+)(?:[C:,](\d+))?$/i.exec(url.hash)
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

/** What a terminal does with the files that its program names. */
export interface FileLinkActions {
  /** Tells whether a path in the output names a file or a folder to open. */
  check: (target: FileTarget, folder: string) => Promise<boolean>
  /** Opens a file or a folder, or tells why it cannot. */
  open: (target: FileTarget, folder: string) => void
}

interface Cell {
  x: number
  y: number
  width: number
}

/**
 * The text of the line of the buffer row `y` (from 1), with the rows that
 * wrap into it, and the cell of each UTF-16 unit, so that a wide character
 * takes its two cells.
 */
function lineAt(terminal: Terminal, y: number) {
  const buffer = terminal.buffer.active
  let first = y - 1
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--
  let last = y - 1
  while (buffer.getLine(last + 1)?.isWrapped) last++
  let text = ''
  const cells: Cell[] = []
  const cell = buffer.getNullCell()
  for (let row = first; row <= last; row++) {
    const line = buffer.getLine(row)
    if (!line) break
    for (let x = 0; x < line.length; x++) {
      line.getCell(x, cell)
      const width = cell.getWidth()
      if (width === 0) continue
      const chars = cell.getChars() || ' '
      for (let unit = 0; unit < chars.length; unit++)
        cells.push({ x: x + 1, y: row + 1, width })
      text += chars
    }
  }
  return { text, cells }
}

/**
 * The current folder that the shell reports: OSC 7 (`file://host/path`), as
 * in Terminal.app and GNOME Terminal, or OSC 9;9 (`path`), as in Windows
 * Terminal. A folder has no line, so its whole path counts, also the root.
 */
export function reportedFolder(code: 7 | 9, data: string): string | undefined {
  if (code === 7) return fileUrl(data)?.path || undefined
  const path = /^9;(.+)$/.exec(data)?.[1]
  return path?.replace(/^"(.*)"$/, '$1')
}

/**
 * Makes the files that the program names links of the terminal
 * (docs/architecture/terminals.md, "Links"): each reference in the
 * output that `actions` accepts, relative to the current folder, which
 * starts at `folder`. A click with the modifier of `activates` opens it.
 * Answers the current folder, for the hyperlinks of the program.
 */
export function linkFiles(
  terminal: Terminal,
  folder: string,
  actions: () => FileLinkActions | undefined,
  activates: (event: MouseEvent) => boolean,
) {
  let current = folder
  const reports = ([7, 9] as const).map((code) =>
    terminal.parser.registerOscHandler(code, (data) => {
      const reported = reportedFolder(code, data)
      if (reported) current = reported
      return reported !== undefined
    }),
  )
  const provider = terminal.registerLinkProvider({
    provideLinks(y, callback) {
      const act = actions()
      if (!act) return callback(undefined)
      const { text, cells } = lineAt(terminal, y)
      const found = findFileLinks(text).filter(
        ({ start, end }) => cells[start].y <= y && cells[end - 1].y >= y,
      )
      if (found.length === 0) return callback(undefined)
      const place = current
      void Promise.all(
        found.map(({ target }) => act.check(target, place).catch(() => false)),
      ).then((accepted) => {
        const links: ILink[] = found
          .filter((_, index) => accepted[index])
          .map(({ text: link, start, end, target }) => {
            const last = cells[end - 1]
            return {
              range: {
                start: { x: cells[start].x, y: cells[start].y },
                end: { x: last.x + last.width - 1, y: last.y },
              },
              text: link,
              decorations: { pointerCursor: true, underline: true },
              activate(event) {
                if (activates(event)) act.open(target, place)
              },
            }
          })
        callback(links.length > 0 ? links : undefined)
      })
    },
  })
  return {
    folder: () => current,
    dispose() {
      for (const report of reports) report.dispose()
      provider.dispose()
    },
  }
}
