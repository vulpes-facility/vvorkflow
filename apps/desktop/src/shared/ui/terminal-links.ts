import type { ILink, IMarker, Terminal } from '@xterm/xterm'
import { webUrl } from '../lib/paths/web-address'
import { primaryModifier } from '../lib/platform'
import { focusForTyping } from './terminal-input'

/**
 * The links in the output of a terminal program
 * (docs/architecture/terminals.md, "Links"): web addresses, and the names of
 * files: absolute Windows and Unix paths, paths in the home folder (`~/` and
 * `~\`), relative paths, names with an extension, and file URLs, each with an
 * optional line and column. One rule set serves every program; the engine
 * decides later if a text names a file.
 */

/** A file, and a place in it: the line and the column count from 1. */
export interface FileTarget {
  path: string
  line?: number
  column?: number
}

/** A part of a line of text: its text and its place. */
export interface TextSpan {
  text: string
  /** The first and the end index of the part in the line. */
  start: number
  end: number
}

/** A text that can name a file in a line, and that file. */
export interface FileLink extends TextSpan {
  target: FileTarget
}

/** A web address in a line of text, and the URL that it opens. */
export interface WebLink extends TextSpan {
  url: string
}

// A web address starts with its scheme after a character that cannot be part
// of a scheme, so `myhttp://` is not one, and runs to a space, an angle
// bracket, a double quote, a backtick, or a control character.
const webAddress = /(?<![A-Za-z0-9+.-])https?:[^\s<>"`\p{Cc}]+/giu
// The opening bracket of each closing bracket.
const opening: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/**
 * The end of a web address in text, without the characters that end the
 * text around it: a sentence can end right after the address, and quotes
 * or brackets can enclose it. A closing bracket stays while it closes a
 * bracket of the address, as in
 * `https://en.wikipedia.org/wiki/Rust_(programming_language)` and
 * `http://[::1]:8080/`. Each character counts once, so a long line takes
 * linear time.
 */
function webAddressEnd(text: string): number {
  const counts = new Map<string, number>()
  for (const char of text)
    if ("()[]{}'".includes(char)) counts.set(char, (counts.get(char) ?? 0) + 1)
  const count = (char: string) => counts.get(char) ?? 0
  let end = text.length
  while (end > 0) {
    const last = text[end - 1]
    const open = opening[last]
    const trailing =
      '.,:;!?'.includes(last) ||
      (last === "'" && (count(last) % 2 === 1 || text[end - 2] === "'")) ||
      (open !== undefined && count(last) > count(open))
    if (!trailing) break
    if (counts.has(last)) counts.set(last, count(last) - 1)
    end--
  }
  return end
}

/** Keep even a refused address out of the file links, including its query. */
function webSpans(text: string): TextSpan[] {
  const spans: TextSpan[] = []
  for (const match of text.matchAll(webAddress)) {
    const start = match.index
    const link = match[0].slice(0, webAddressEnd(match[0]))
    spans.push({ text: link, start, end: start + link.length })
  }
  return spans
}

/**
 * Finds each web address in a line of terminal output, in order: an `http:`
 * or `https:` URL with a host, as Windows Terminal, GNOME Terminal and
 * Terminal.app find them.
 */
export function findWebLinks(text: string): WebLink[] {
  const links: WebLink[] = []
  for (const span of webSpans(text)) {
    const url = webUrl(span.text)
    if (url) links.push({ ...span, url })
  }
  return links
}

// The quotes and the brackets that have an opening and a closing character.
const curly = '“”‘’'
const wide = '「」『』《》〈〉【】（）［］｛｝，、。；！？'
// The characters that end a path in text: a space, a quote, a bracket, and
// the punctuation of a sentence.
const ends = String.raw`\s"'\x60<>|()[\]{},;*?${curly}${wide}`
const name = String.raw`[^${ends}\\/:：]+`
// A path starts at the start of the text or after a character that cannot be
// part of it, so a part of a URL, such as `ftp://host/path`, is never a path.
const boundary = String.raw`(?<=^|[\s(\[{'"\x60<>,;=:：${curly}${wide}])`
const place = String.raw`(?::\d+(?::\d+)?|\(\d+(?:,\s?\d+)?\))?`
const paths = [
  // C:\dir\file and C:/dir/file
  String.raw`[A-Za-z]:[\\/](?:${name}[\\/])*${name}`,
  // \\server\share\file
  String.raw`\\\\${name}\\${name}(?:\\${name})*`,
  // /dir/file
  String.raw`/(?:${name}/)*${name}`,
  // ~/dir/file and ~\dir\file, in the home folder
  String.raw`~[\\/](?:${name}[\\/])*${name}`,
  // dir/file, ./file, ../dir/file, and dir\file
  String.raw`(?:\.{1,2}[\\/])?(?:${name}[\\/])+${name}`,
  // file.ext
  name,
]
const plainPath = new RegExp(
  String.raw`${boundary}(?:file://[^\s'"\x60<>()${curly}${wide}]+|(?:${paths.join('|')})${place})`,
  'gu',
)
// The text in a pair of quotes, which can have spaces. An apostrophe in a
// word is no quote.
const quotedTexts = ['""', "''", '``', '“”', '‘’', '「」', '『』', '《》'].map(
  ([open, close]) =>
    new RegExp(
      `(?<=(?<![A-Za-z0-9])${open})[^${open}${close}\\p{Cc}]+(?=${close}(?![A-Za-z0-9]))`,
      'gu',
    ),
)
// The rules for the end of a text read a long run of characters only once, so
// a run in the middle of a text takes linear time.
const lastDots = /(?<!\.)\.+$/
// An extension has a letter, so `1.2.3` is no name.
const extension = /\.(?![\d_-]*$)[\w-]+$/
// The word that Korean, Japanese and Chinese write right after a path, as in
// `src/app.ts에서`: it starts after an ASCII character.
const attachedWord =
  /(?<=[A-Za-z0-9_])[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]+$/u
const placed =
  /^(?<path>.+?)(?::(?<line>\d+)(?::(?<column>\d+))?|\((?<pline>\d+)(?:,\s?(?<pcolumn>\d+))?\))?$/u
/** The longest path that the terminal asks for, as `PATH_BYTES` of the engine. */
const PATH_LENGTH = 4096
/** The most candidates of a row, which are the paths of one request. */
const ROW_CANDIDATES = 128

/**
 * The file that `text` names, with its line and its column: a file URL, an
 * absolute path, a path in the home folder, a relative path with a letter, so
 * that `3/4` is none, or a name with an extension.
 */
function targetOf(text: string): FileTarget | undefined {
  if (text.length > PATH_LENGTH || text !== text.trim()) return undefined
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(text)) return fileUrlTarget(text)
  const groups = placed.exec(text)?.groups
  if (!groups) return undefined
  const { path } = groups
  const isPath = /^(?:[A-Za-z]:|~)?[\\/]/.test(path)
    ? /^(?:[A-Za-z]:|~)?[\\/]+[^\\/]/
    : /[\\/]/.test(path)
      ? /\p{L}/u
      : extension
  if (!isPath.test(path)) return undefined
  const line = groups.line ?? groups.pline
  const column = groups.column ?? groups.pcolumn
  return {
    path,
    ...(line && { line: Number(line) }),
    ...(column && { column: Number(column) }),
  }
}

/**
 * The path as the program wrote it, and then in the composed and the
 * decomposed form of Unicode: a file that came from macOS can have the other
 * form of its name, which looks the same.
 */
const unicodeForms = (path: string) => [
  ...new Set([path, path.normalize('NFC'), path.normalize('NFD')]),
]

/**
 * Finds each text of a line of terminal output that can name a file, in the
 * order of their places. Two of them can overlap: the engine tells which
 * ones name a file, and {@link longestLinks} takes the longest one. A part
 * of a web address, such as a path in its query, is none.
 */
export function fileCandidates(text: string): FileLink[] {
  const web = webSpans(text)
  // Quotes and the rules of a plain path can give the same candidate.
  const found = new Map<string, FileLink>()
  /** Adds the candidates of texts that come in their order. */
  function add(spans: Iterable<TextSpan>) {
    let next = 0
    for (const { text: link, start, end } of spans) {
      // Both lists are in order. Skip each web span at most once.
      while (next < web.length && web[next].end <= start) next++
      if (next < web.length && web[next].start < end) continue
      const target = targetOf(link)
      if (!target) continue
      for (const path of unicodeForms(target.path))
        found.set(JSON.stringify([start, end, path]), {
          text: link,
          start,
          end,
          target: { ...target, path },
        })
    }
  }
  add(plainSpans(text))
  for (const quoted of quotedTexts)
    add(
      Array.from(text.matchAll(quoted), ({ 0: link, index }) => ({
        text: link,
        start: index,
        end: index + link.length,
      })),
    )
  return [...found.values()].sort((a, b) => a.start - b.start)
}

/**
 * The texts of a line with no space that can be a path, and each one also
 * without the word attached to its end.
 */
function* plainSpans(text: string): Generator<TextSpan> {
  for (const { 0: match, index: start } of text.matchAll(plainPath)) {
    // A sentence can end right after a path.
    const whole = match.replace(lastDots, '')
    for (const link of new Set([whole, whole.replace(attachedWord, '')]))
      yield { text: link, start, end: start + link.length }
  }
}

/**
 * The links of a line, of the candidates that name a file: the longest one at
 * each place, and the first one of the same length.
 */
export function longestLinks<Link extends TextSpan>(
  named: readonly Link[],
): Link[] {
  const links: Link[] = []
  const length = ({ start, end }: TextSpan) => end - start
  for (const link of [...named].sort((a, b) => length(b) - length(a)))
    if (links.every(({ start, end }) => link.end <= start || end <= link.start))
      links.push(link)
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

/**
 * Consume a refused OSC 8 target before xterm.js gives its label a pointer
 * and an underline. Only the first semicolon separates parameters from the
 * URI. An empty URI ends a hyperlink and MUST reach xterm.js.
 */
export function blockHyperlink(data: string): boolean {
  const separator = data.indexOf(';')
  if (separator === -1) return false
  const uri = data.slice(separator + 1)
  return uri !== '' && !webUrl(uri) && !fileUrlTarget(uri)
}

/**
 * An item of the menu of a file link, such as an open in another app. An
 * item with no `run` is off, and its label tells why.
 */
export interface FileLinkItem {
  chooser?: {
    key: string
    submenu: boolean
    load: () => Promise<{ label: string; key: string; run: () => void }[]>
  }
  label: string
  run?: () => void
}

/** A path in the output that names a file or a folder to open. */
export interface CheckedFileLink {
  /** The items that the menu of the terminal shows first for this link. */
  menu: readonly FileLinkItem[]
}

/** The folders where a relative path of the output can start. */
export interface LinkFolders {
  /** The one that the shell reported last. */
  reported?: string
  /** The one where the session started. */
  started?: string
}

/** What a terminal does with the files that its program names. */
export interface FileLinkActions {
  /** A change here invalidates the menus cached for the current line. */
  menuKey?: readonly string[]
  /**
   * The links of the paths of a line, in their order: none for a path that
   * names nothing, and null for one with no answer in time.
   */
  check: (
    targets: readonly FileTarget[],
    folders: LinkFolders,
  ) => Promise<(CheckedFileLink | null | undefined)[]>
  /** Opens a file or a folder, or tells why it cannot. */
  open: (target: FileTarget, folders: LinkFolders) => void
}

/** The menu items of the file link under the pointer of each terminal. */
const pointed = new WeakMap<Terminal, readonly FileLinkItem[]>()

/**
 * The menu items of the file link under the pointer, for a menu that the
 * pointer opens, or none.
 */
export function pointedFileLink(
  terminal: Terminal,
): readonly FileLinkItem[] | undefined {
  return pointed.get(terminal)
}

/**
 * Keeps the menu items of a link while the pointer is on it, as xterm.js
 * tells with the hover and the leave of the link.
 */
export function pointAt(
  terminal: Terminal,
  menu: readonly FileLinkItem[] | undefined,
) {
  if (menu) pointed.set(terminal, menu)
  else pointed.delete(terminal)
}

/**
 * Decides for each click on a link if it belongs to the app or to the
 * program (docs/architecture/terminals.md, "Links", rule 12). The press
 * decides: with Command on macOS or Ctrl elsewhere, on a link that shows its
 * pointer, the app takes the whole click, and a program that asks for mouse
 * reports gets no part of it. The program could open the link too, on the
 * computer of the engine.
 */
export function linkClicks(terminal: Terminal, mac: boolean) {
  let taken = false
  /** Keeps a press from the program, and gives the terminal the focus. */
  function keep(event: MouseEvent) {
    // xterm.js selects text with Shift, except on macOS, and reports nothing.
    if (terminal.modes.mouseTrackingMode === 'none' || (event.shiftKey && !mac))
      return
    // xterm.js finds the link on the screen element, and reports from its
    // parent, which adds the listeners of the drag and the release only
    // after a press that it reports.
    event.stopPropagation()
    event.preventDefault()
    terminal.focus()
  }
  return {
    /** Whether the release of a click opens its link. */
    opens: (event: MouseEvent) => taken && event.button === 0,
    /** Watches the presses, after the terminal opens. */
    watch(signal: AbortSignal) {
      const screen = terminal.screenElement!
      screen.addEventListener(
        'mousedown',
        (event) => {
          // Another button during the click is a part of the click.
          if (event.button !== 0) {
            if (taken && event.buttons & 1) keep(event)
            return
          }
          // The program knows a button that was down before this press, and
          // gets the release of each button then.
          taken =
            !(event.buttons & ~1) &&
            primaryModifier(event, mac) &&
            screen.classList.contains('xterm-cursor-pointer')
          if (taken) keep(event)
        },
        { signal },
      )
      // After the link of the release opens, or for a release elsewhere.
      screen.ownerDocument.addEventListener(
        'mouseup',
        (event) => {
          if (event.button === 0) taken = false
        },
        { signal },
      )
    },
  }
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
 *
 * The empty cells at the end of a row that wraps are not text: a wide
 * character that does not fit at the end of a row goes to the next row and
 * leaves one, and a terminal that grows without a reflow of the line, such
 * as the line of the cursor, leaves the rest of the row. A space that the
 * program writes is text.
 */
export function lineAt(terminal: Pick<Terminal, 'buffer'>, y: number) {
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
    let end = line.length
    while (row < last && end > 0) {
      line.getCell(end - 1, cell)
      if (cell.getWidth() !== 1 || cell.getChars()) break
      end--
    }
    for (let x = 0; x < end; x++) {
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

/** Tells if a part of the text of `lineAt` has a cell on the buffer row `y`. */
const onRow =
  (cells: Cell[], y: number) =>
  ({ start, end }: TextSpan) =>
    cells[start].y <= y && cells[end - 1].y >= y

/**
 * The link of a part of the text of `lineAt`, with the pointer cursor and an
 * underline: a click that `opens` accepts calls `open`.
 */
function outputLink(
  cells: Cell[],
  { text, start, end }: TextSpan,
  opens: (event: MouseEvent) => boolean,
  open: () => void,
  point?: (on: boolean) => void,
): ILink {
  const last = cells[end - 1]
  return {
    range: {
      start: { x: cells[start].x, y: cells[start].y },
      end: { x: last.x + last.width - 1, y: last.y },
    },
    text,
    decorations: { pointerCursor: true, underline: true },
    activate(event) {
      if (opens(event)) open()
    },
    ...(point && {
      hover: () => point(true),
      leave: () => point(false),
    }),
  }
}

/**
 * Makes the web addresses in the output links of the terminal
 * (docs/architecture/terminals.md, "Links"): a click that `opens` accepts
 * gives the URL to the function of `opener`, which opens it outside the app.
 * Without that function, a web address is no link.
 */
export function linkWebAddresses(
  terminal: Terminal,
  opener: () => ((url: string) => void) | undefined,
  opens: (event: MouseEvent) => boolean,
) {
  return terminal.registerLinkProvider({
    provideLinks(y, callback) {
      if (!opener()) return callback(undefined)
      const { text, cells } = lineAt(terminal, y)
      const links = findWebLinks(text)
        .filter(onRow(cells, y))
        .map((link) =>
          outputLink(cells, link, opens, () => opener()?.(link.url)),
        )
      callback(links.length > 0 ? links : undefined)
    },
  })
}

/**
 * The URL of the web address on a cell of the terminal: the cell of the
 * column `x` on the buffer row `y`, both from 1. A wide character covers
 * both of its cells.
 */
export function webLinkAt(
  terminal: Pick<Terminal, 'buffer'>,
  x: number,
  y: number,
): string | undefined {
  const { text, cells } = lineAt(terminal, y)
  return findWebLinks(text).find(({ start, end }) =>
    cells
      .slice(start, end)
      .some((cell) => cell.y === y && cell.x <= x && x < cell.x + cell.width),
  )?.url
}

/** The position in cells from the top left of the visible screen. */
export function screenPoint(
  terminal: Terminal,
  clientX: number,
  clientY: number,
) {
  const screen = terminal.element?.querySelector('.xterm-screen')
  if (!screen) return
  const box = screen.getBoundingClientRect()
  if (!box.width || !box.height) return
  const column = (clientX - box.left) / (box.width / terminal.cols)
  const row = (clientY - box.top) / (box.height / terminal.rows)
  if (column < 0 || column >= terminal.cols || row < 0 || row >= terminal.rows)
    return
  return { screen, column, row }
}

/** Keep the target next to the hovered cell, on the side with more room. */
export function hyperlinkPreview(
  terminal: Terminal,
  event: MouseEvent,
  uri: string,
) {
  const url = webUrl(uri)
  if (!url) return
  const cell = screenPoint(terminal, event.clientX, event.clientY)
  if (!cell) return
  // xterm.js gives a point on the boundary to the row above it.
  const row = Math.max(1, Math.ceil(cell.row))
  const column = Math.floor(cell.column)
  const below = row <= terminal.rows / 2
  const offset = ((below ? row : terminal.rows - row + 1) / terminal.rows) * 100
  return {
    screen: cell.screen,
    url,
    style: {
      ...(column < terminal.cols / 2
        ? { left: `${(column / terminal.cols) * 100}%` }
        : {
            right: `${((terminal.cols - column - 1) / terminal.cols) * 100}%`,
          }),
      ...(below ? { top: `${offset}%` } : { bottom: `${offset}%` }),
    },
  }
}

/**
 * On a touch screen, give the tapped web address to the opener or focus
 * the terminal for typing. Without an opener, leave touch handling to
 * xterm.js. Keep its long press delay, but use the touch slop of the device.
 */
export function tapWebLinks(
  terminal: Terminal,
  element: HTMLElement,
  slop: number,
  opener: () => ((url: string) => void) | undefined,
  signal: AbortSignal,
) {
  let tap:
    | {
        id: number
        x: number
        y: number
        time: number
        url?: string
        top?: IMarker
      }
    | undefined
  const linkAt = (x: number, y: number) => {
    const cell = screenPoint(terminal, x, y)
    if (!cell) return
    return webLinkAt(
      terminal,
      Math.floor(cell.column) + 1,
      terminal.buffer.active.viewportY + Math.floor(cell.row) + 1,
    )
  }
  const listen = <K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ) => element.addEventListener(type, listener, { capture: true, signal })
  const cancel = () => {
    tap?.top?.dispose()
    tap = undefined
  }
  // xterm.js also reports a scroll when a program prints. Let the view
  // follow the bottom or keep its first row as the scrollback trims.
  // A scroll away and back before release still cancels the tap.
  const scroll = terminal.onScroll(() => {
    if (!tap) return
    const { viewportY, baseY } = terminal.buffer.active
    if (viewportY !== (tap.top?.line ?? baseY)) cancel()
  })
  signal.addEventListener(
    'abort',
    () => {
      cancel()
      scroll.dispose()
    },
    { once: true },
  )
  // Cancel before the terminal starts a new tap. A second finger can land
  // outside the terminal and lift after the first one.
  element.ownerDocument.addEventListener('pointerdown', cancel, {
    capture: true,
    signal,
  })
  listen('pointercancel', cancel)
  listen('pointerdown', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary || !opener()) return
    const url = linkAt(event.clientX, event.clientY)
    // Suppress mouse events that could focus the terminal behind the link sheet.
    if (url) event.preventDefault()
    const { viewportY, baseY, cursorY } = terminal.buffer.active
    tap = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      url,
      top:
        viewportY === baseY
          ? undefined
          : terminal.registerMarker(viewportY - baseY - cursorY),
    }
  })
  const moved = (event: PointerEvent) =>
    tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) >= slop
  listen('pointermove', (event) => {
    if (tap?.id !== event.pointerId) return
    if (moved(event) || event.getCoalescedEvents?.().some(moved)) cancel()
  })
  listen('pointerup', (event) => {
    // A fast swipe can end without a pointermove.
    if (moved(event)) cancel()
    const start = tap
    cancel()
    if (start?.id !== event.pointerId || event.timeStamp - start.time >= 700)
      return
    const open = opener()
    if (!open) return
    if (start.url) return open(start.url)
    // xterm.js consumes touchstart, so there is no mousedown to focus the
    // input. Android needs the focus in this gesture to open the keyboard.
    if (!terminal.options.disableStdin) focusForTyping(terminal)
  })
}

/** The links of the paths by their keys: none for one that names nothing. */
type FileAnswers = ReadonlyMap<string, CheckedFileLink | undefined>

/**
 * Makes the files that the program names links of the terminal
 * (docs/architecture/terminals.md, "Links"): each candidate in the
 * output that `actions` accepts, for a session that started in the folder
 * `started`. A click that `opens` accepts opens it.
 * Answers the current folders, for the hyperlinks of the program.
 *
 * xterm.js asks the providers again each time the rows of the link under
 * the pointer render, also when a program such as Claude Code draws the same
 * text again, and it has no link until the providers answer. A check waits
 * for the engine, so the links of each terminal, and thus of its engine,
 * keep the answers of the paths of the last line that xterm.js asked for, by
 * the current folders and the path: the next question for the same paths
 * answers at once, and the link stays with its underline and its pointer.
 * Another line, another folder or a failed check asks the engine again, and
 * a click always looks for the file again. xterm.js itself keeps the answer
 * of a provider while the pointer stays on the row, so after a failed check
 * the next question comes when the pointer is back from another row.
 */
export function linkFiles(
  terminal: Terminal,
  started: string | undefined,
  actions: () => FileLinkActions | undefined,
  opens: (event: MouseEvent) => boolean,
) {
  let current: LinkFolders = { started }
  const reports = ([7, 9] as const).map((code) =>
    terminal.parser.registerOscHandler(code, (data) => {
      const reported = reportedFolder(code, data)
      if (reported) current = { reported, started }
      return reported !== undefined
    }),
  )
  let answers: FileAnswers = new Map()
  let asked = 0
  const provider = terminal.registerLinkProvider({
    provideLinks(y, callback) {
      const act = actions()
      if (!act) return callback(undefined)
      const { text, cells } = lineAt(terminal, y)
      const found = fileCandidates(text)
        .filter(onRow(cells, y))
        .slice(0, ROW_CANDIDATES)
      if (found.length === 0) {
        // The pointer is on another line: drop the answers, also of a
        // question that has not ended.
        answers = new Map()
        asked++
        return callback(undefined)
      }
      const place = current
      const keys = found.map(({ target }) =>
        JSON.stringify([place, target, act.menuKey]),
      )
      const answer = (checked: FileAnswers) => {
        const named = found.flatMap((link, index) => {
          const key = keys[index]!
          const accepted = checked.get(key)
          return accepted || !checked.has(key) ? [{ ...link, accepted }] : []
        })
        // A name with no answer yet is no link, and neither is a shorter name
        // in it, which can be another file.
        const links = longestLinks(named).flatMap(({ accepted, ...link }) =>
          accepted
            ? outputLink(
                cells,
                link,
                opens,
                () => actions()?.open(link.target, place),
                (on) => pointAt(terminal, on ? accepted.menu : undefined),
              )
            : [],
        )
        callback(links.length > 0 ? links : undefined)
      }
      if (keys.every((key) => answers.has(key))) return answer(answers)
      // Only the answers of the last question stay, also when an earlier
      // one comes later. A path with no answer, because its check was late or
      // failed, is asked again.
      const question = ++asked
      const kept = new Map(answers)
      const open = found.filter((_, index) => !kept.has(keys[index]!))
      const openKeys = keys.filter((key) => !kept.has(key))
      void act
        .check(
          open.map(({ target }) => target),
          place,
        )
        .then(
          (results) =>
            results.forEach((result, index) => {
              if (result !== null) kept.set(openKeys[index]!, result)
            }),
          () => {},
        )
        .then(() => {
          if (question === asked)
            answers = new Map(
              keys
                .filter((key) => kept.has(key))
                .map((key) => [key, kept.get(key)]),
            )
          answer(kept)
        })
    },
  })
  return {
    folders: () => current,
    dispose() {
      for (const report of reports) report.dispose()
      provider.dispose()
    },
  }
}
