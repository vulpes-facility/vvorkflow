import { Terminal } from '@xterm/xterm'
import {
  SessionHub,
  type SessionShell,
  type TerminalSession,
  type TerminalSink,
} from '../src/shared/api'
import { childPath } from '../src/shared/lib'

declare global {
  interface Window {
    onTerminalOpen?: (terminal: Terminal) => void
    /** Each profile that New terminal started, for the tests. */
    startedProfiles?: string[]
    /** The viewed worktree of each start of a terminal, for the tests. */
    startedIn?: (string | null)[]
    /** Each folder that Open in external terminal opened, for the tests. */
    openedFolders?: string[]
    /** Each size that a terminal asked its session for, for the tests. */
    sizeRequests?: [number, number, { width: number; height: number }?][]
    /** A test can share one size across the attached terminals of two pages. */
    shareTerminalSize?: (columns: number, rows: number) => Promise<void>
    terminalResized?: (columns: number, rows: number) => void
    beforeTerminalWrite?: () => Promise<void>
    beforeTerminalImage?: () => Promise<void>
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
    /** Sends a screen frame of the session, as the engine does on a restore. */
    terminalScreen?: (
      columns: number,
      rows: number,
      data: string,
    ) => Promise<void>
  }
}

// Only the row lifetime test observes xterm instances.
if (globalThis.window?.onTerminalOpen) {
  const open = Terminal.prototype.open
  Terminal.prototype.open = function (parent) {
    open.call(this, parent)
    window.onTerminalOpen?.(this)
  }
}

/** The terminal profiles of a sample engine. */
export const terminalProfiles = ['zsh', 'bash', 'sh']

/** The profile that the operating system of the sample engine names. */
export const defaultTerminalProfile = 'zsh'

/** The terminal apps of a sample computer, as its operating system names them. */
export const externalTerminals = [
  { id: 'com.googlecode.iterm2', name: 'iTerm', default: true },
  { id: 'com.apple.Terminal', name: 'Terminal', default: false },
]

/**
 * Opens a folder in the external terminal: the stories only record it, with
 * an empty text for the folder of a new terminal.
 */
export function openInTerminal(worktree?: string, path = '') {
  ;(window.openedFolders ??= []).push(worktree ? childPath(worktree, path) : '')
}

/** Starts a terminal with a profile: the stories only record it. */
export function startProfile(
  start: string | { command: string },
  viewed?: string,
) {
  if (typeof start === 'string') (window.startedProfiles ??= []).push(start)
  else (window.terminalInput ??= []).push(start.command)
  ;(window.startedIn ??= []).push(viewed ?? null)
}

const esc = '\u001b['
const reset = `${esc}0m`
const color = (code: number, text: string) => `${esc}${code}m${text}${reset}`
const bold = (text: string) => `${esc}1m${text}${reset}`
const dim = (text: string) => color(90, text)
/** A hyperlink that a program writes (OSC 8). */
const link = (url: string, text: string) =>
  `\u001b]8;;${url}\u001b\\${text}\u001b]8;;\u001b\\`

/** A shell prompt with the worktree path and the branch. */
const prompt = (path: string, branch: string) =>
  `${color(34, path)} ${color(35, branch)}\r\n${color(32, '❯')} `

declare global {
  interface Window {
    /** Each input that a terminal sent to its program, for the tests. */
    terminalInput?: string[]
    /** Each change of a terminal that starts or stops to show, for the tests. */
    terminalShown?: string[]
  }
}

/**
 * A session that writes a fixed transcript, as a running process would, and
 * ends at the line `exit`, as a shell does. Its engine tells `shell`.
 */
function transcript(
  id: string,
  title: string,
  lines: string[],
  shell: SessionShell = 'posix',
): TerminalSession {
  const sinks = new Set<TerminalSink>()
  let line = ''
  return {
    id,
    title,
    shell,
    subscribe(sink) {
      sinks.add(sink)
      sink.output(lines.join('\r\n'), () => {})
      return () => {
        sinks.delete(sink)
      }
    },
    clear() {
      for (const sink of sinks) sink.clear?.()
    },
    write(data) {
      ;(window.terminalInput ??= []).push(data)
      if (data !== '\r') line += data
      else if (line === 'exit') for (const sink of sinks) sink.end(0, null)
      else line = ''
    },
    setShown(_sink, shown) {
      ;(window.terminalShown ??= []).push(`${id} ${shown}`)
    },
  }
}

const shellLines = [
  `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}pnpm test`,
  '',
  ` ${color(46, color(30, ' RUN '))} ${color(36, link('https://vitest.dev/', 'v5.1.0'))} ${dim('~/code/vvorkflow.terminal-tabs/apps/desktop')}`,
  '',
  ` ${color(32, '✓')} tests/design-tokens.test.ts ${dim('(176 tests)')} ${color(33, '41ms')}`,
  ` ${color(32, '✓')} tests/explorer-model.test.ts ${dim('(8 tests)')} ${color(33, '6ms')}`,
  ` ${color(31, '✗')} tests/terminal-tabs.test.ts ${dim('>')} keeps the order of the tabs`,
  '',
  `   ${color(91, 'AssertionError')}: expected ${color(32, "[ 'codex', 'claude' ]")} to equal ${color(31, "[ 'claude', 'codex' ]")}`,
  `   ${color(36, '❯')} tests/terminal-tabs.test.ts${dim(':24:31')}`,
  '',
  ` ${dim('Test Files')}  ${color(91, bold('1 failed'))} ${dim('|')} ${color(92, bold('2 passed'))} ${dim('(3)')}`,
  `      ${dim('Tests')}  ${color(91, bold('1 failed'))} ${dim('|')} ${color(92, bold('184 passed'))} ${dim('(185)')}`,
  '',
  `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}git log --oneline -3`,
  `${color(33, 'a41c9e2')} feat(desktop): 터미널 탭의 순서를 지킨다`,
  `${color(33, '94331de')} feat(desktop): add the Explorer tree (#5)`,
  `${color(33, 'c05388e')} fix(desktop): keep the focus when the side bar opens or closes (#4)`,
  '',
  `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}git status --short`,
  ` ${color(33, 'M')} apps/desktop/src/pages/workbench/ui/editor-area/editor-area.tsx`,
  `${color(32, 'A')}  apps/desktop/src/pages/workbench/ui/terminal/terminal-tab.tsx`,
  `${color(31, '??')} scratch.md`,
  '',
  `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}`,
]

/**
 * Lets the tests write the output and the screens of a session to `sink`
 * (`window.terminalOutput` and `window.terminalScreen`), until the returned
 * function stops it.
 */
function exposeSink(sink: TerminalSink) {
  window.terminalOutput = (data, passive) =>
    new Promise((done) =>
      sink.output(new TextEncoder().encode(data), done, passive),
    )
  window.terminalScreen = (columns, rows, data) =>
    new Promise((done) =>
      sink.screen(columns, rows, new TextEncoder().encode(data), done),
    )
  return () => {
    delete window.terminalOutput
    delete window.terminalScreen
  }
}

/**
 * A session that changes its size late, as the engine does. With each
 * change, it writes a mark at the right edge for the size before the change
 * on the first row, and for the new size on the second row.
 */
export const lateSizeTerminal: TerminalSession = (() => {
  let sink: TerminalSink | undefined
  const session = new SessionHub({
    attach: async () => {},
    detach: async () => {},
    hide: async () => {},
    acknowledge: () => {},
    kill: async () => {},
    clear: async () => {},
    resize: async () => {},
    write: async (_, data) => {
      await window.beforeTerminalWrite?.()
      ;(window.terminalInput ??= []).push(data)
    },
  }).session({
    id: '0000000000000001',
    title: 'zsh late size',
    folder: '/code',
    columns: 80,
    rows: 24,
    shell: 'posix',
  })
  return {
    ...session,
    subscribe(next) {
      const stop = session.subscribe(next)
      sink = next
      window.terminalResized = (columns, rows) => next.resize(columns, rows)
      const hide = exposeSink(next)
      return () => {
        stop()
        sink = undefined
        delete window.terminalResized
        hide()
      }
    },
    resize(columns, rows, pixels) {
      ;(window.sizeRequests ??= []).push([columns, rows, pixels])
      if (window.shareTerminalSize) {
        void window.shareTerminalSize(columns, rows)
        return
      }
      setTimeout(() => {
        sink?.output(`${esc}1;1H${esc}2K${esc}999CB`, () => {})
        sink?.resize(columns, rows)
        sink?.output(`${esc}2;1H${esc}2K${esc}999CA`, () => {})
      }, 300)
    },
  }
})()

/** Let the test hold the engine's answer while the user continues typing. */
export const imageTerminals: TerminalSession[] = [
  {
    ...lateSizeTerminal,
    title: 'Image reader',
    async pasteImage(_image, { signal, progress, confirm }) {
      progress(50)
      await window.beforeTerminalImage?.()
      signal.throwIfAborted()
      const word = confirm('/remote/photo.png', 'linux')
      ;(window.terminalInput ??= []).push(`\x1b[200~${word}\x1b[201~`)
    },
  },
  transcript('0000000000000002', 'Unknown program', [`${esc}?2004h`], 'other'),
]

/**
 * A shell of an engine on Windows. It starts as ConPTY starts: it asks for
 * the win32 input mode (DECSET 9001) and the focus reports (DECSET 1004).
 */
export const windowsTerminal: TerminalSession = (() => {
  const session = new SessionHub({
    attach: async () => {},
    detach: async () => {},
    hide: async () => {},
    acknowledge: () => {},
    kill: async () => {},
    clear: async () => {},
    resize: async () => {},
    write: async (_, data) => {
      ;(window.terminalInput ??= []).push(data)
    },
  }).session({
    id: '0000000000000002',
    title: 'pwsh',
    folder: 'C:\\code',
    columns: 80,
    rows: 24,
    shell: 'powershell',
  })
  return {
    ...session,
    subscribe(next) {
      const stop = session.subscribe(next)
      next.output(`${esc}?9001h${esc}?1004hPS C:\\code> `, () => {})
      const hide = exposeSink(next)
      return () => {
        stop()
        hide()
      }
    },
  }
})()

/** A transcript to which the test can add program output. */
function liveTranscript(
  ...args: Parameters<typeof transcript>
): TerminalSession {
  const session = transcript(...args)
  return {
    ...session,
    subscribe(sink) {
      const stop = session.subscribe(sink)
      const hide = exposeSink(sink)
      return () => {
        stop()
        hide()
      }
    },
  }
}

/**
 * A shell after a test run of 120 cases with an error in three of them,
 * for the find of a terminal, which also takes the output of the tests
 * (`window.terminalOutput`).
 */
export const findTerminal: TerminalSession = liveTranscript(
  'find',
  'zsh find',
  [
    `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}pnpm test`,
    ...Array.from({ length: 120 }, (_, index) =>
      index % 40 === 39
        ? ` ${color(31, '✗')} case-${index + 1} Error: timeout`
        : ` ${color(32, '✓')} case-${index + 1}`,
    ),
    `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}`,
  ],
)

/** A session with a title that is longer than the widest tab. */
export const longTitleTerminal: TerminalSession = transcript(
  'agent-long-title',
  'claude ~/code/vvorkflow.terminal-tabs feat/workbench-tab-maximum-width',
  [
    `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/workbench-tab-maximum-width')}claude`,
  ],
  'agent',
)

/** Twenty shells, more than the 16 WebGL contexts of a Chromium page. */
export const twentyTerminals: TerminalSession[] = Array.from(
  { length: 20 },
  (_, index) =>
    transcript(`shell-${index + 1}`, `zsh ${index + 1}`, [
      `${prompt('~/code/vvorkflow', 'develop')}echo shell ${index + 1}`,
      `shell ${index + 1}`,
    ]),
)

/**
 * A shell in a worktree whose program names files and web addresses, as
 * Claude Code and Codex do: each line holds one reference, a path with a
 * line and a column, a file hyperlink (OSC 8), a folder, a file outside the
 * open folders, a file that is not there, a web address at the end of a
 * sentence, and a web address that wraps.
 */
export function linkTerminal(windows: boolean): TerminalSession {
  const root = windows
    ? 'C:\\code\\vvorkflow.terminal-tabs'
    : '/code/vvorkflow.terminal-tabs'
  const path = (relative: string) =>
    windows ? relative.replaceAll('/', '\\') : relative
  const url = (relative: string) =>
    `file://${windows ? '/' : ''}${root.replaceAll('\\', '/')}/${relative}`
  return {
    ...liveTranscript(
      'file-links',
      windows ? 'pwsh' : 'zsh',
      [
        `${windows ? '> ' : prompt(root, 'feat/terminal-tabs')}pnpm test`,
        path('apps/desktop/src/pages/workbench/editor-area.tsx:3:5'),
        link(url('scratch.md'), 'scratch.md'),
        `${root}${path('/apps/desktop/src')}`,
        link(
          windows ? 'file:///C:/Windows/win.ini' : 'file:///etc/hosts',
          'hosts',
        ),
        path('apps/desktop/src/gone.tsx:1'),
        'https://en.wikipedia.org/wiki/Rust_(programming_language).',
        'https://user:secret@example.com',
        link('https://user@example.com', 'Private report'),
        link('http:foo', 'Missing slashes'),
        link('HTTPS://Example.com/a b', 'Public report'),
        link(
          'HTTPS://bücher.example:443/a b?part=1#top',
          'https://good.example',
        ),
        // Longer than a row of the terminal, so it wraps.
        `https://example.com/${'a'.repeat(300)}/end`,
      ],
      windows ? 'powershell' : 'posix',
    ),
    folder: root,
  }
}

/** Two terminal sessions; the last one is the active tab. */
export const terminals: TerminalSession[] = [
  transcript(
    'agent-explorer',
    'codex feat/explorer',
    [`${prompt('~/code/vvorkflow.explorer', 'feat/explorer')}codex`],
    'agent',
  ),
  transcript('shell-terminal-tabs', 'zsh feat/terminal-tabs', shellLines),
]

/**
 * A terminal that the engine of an earlier release still runs after an
 * update of the app.
 */
export const earlierTerminal: TerminalSession = {
  ...transcript('earlier-release', 'zsh feat/explorer', [
    `${prompt('~/code/vvorkflow.explorer', 'feat/explorer')}pnpm dev`,
  ]),
  engineVersion: '0.19.0',
}

/** A terminal that an agent launched, which opens behind the active tab. */
export const launchedTerminal: TerminalSession = {
  ...transcript(
    'launched-claude',
    'claude',
    [
      `${prompt('~/code/vvorkflow.terminal-tabs', 'feat/terminal-tabs')}claude --model sonnet`,
    ],
    'agent',
  ),
  fromAgent: true,
}
