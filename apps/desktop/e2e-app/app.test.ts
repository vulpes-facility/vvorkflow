// The real app through `tauri-driver`, with the real engine
// (docs/conventions/tooling.md): what the screen stories cannot show. CI
// uses a release build on Linux for the update from a packaged app and
// a debug build on Windows. Linux uses Xvfb with WebKitWebDriver through
// `tauri-driver`. Windows uses the WebDriver of Edge for WebView2, whose path is in
// `VVORKFLOW_NATIVE_DRIVER`. Without `VVORKFLOW_APP`, the tests do nothing.
import assert from 'node:assert/strict'
import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcess,
} from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createWebServer } from 'node:http'
import { createServer, connect, type Socket, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, toNamespacedPath } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  engineIds,
  engineLogFacts,
  engineLogs,
  running,
  runEnvironment,
  stopRun,
} from './profile.ts'
import {
  activePanel,
  activeTitle,
  newTerminal,
  newTerminalByCommand,
  screen,
  typeInTerminal,
} from './terminal.ts'
import {
  closeApp,
  type Element,
  exited,
  Key,
  listens,
  Session,
  startDriver,
  stopDriver,
  startApp,
  until,
  warmWebView,
  windowShown,
} from './webdriver.ts'

/** The app of this commit, built without a bundle. */
const app = process.env.VVORKFLOW_APP
/** The app of the last release, with its engine next to it. */
const earlierApp = process.env.VVORKFLOW_EARLIER_APP
/** The release of that app, such as `0.19.0`. */
const earlierVersion = process.env.VVORKFLOW_EARLIER_VERSION
/** A video of more than one part of 1 MiB. */
const video = process.env.VVORKFLOW_LONG_VIDEO
const driver = 'http://127.0.0.1:4444'

// A temporary folder only when the tests run.
const base = app ? mkdtempSync(join(tmpdir(), 'vv-app-')) : ''
const root = join(base, 'projects')
/** The run folder of the warm start of the app on Windows (`warmWebView`). */
const warm = join(base, 'warm')
let tauriDriver: ChildProcess | undefined

/**
 * The folder of a fake agy for the window test of the Agents view, first on
 * PATH of the apps and their engines, only on a runner of CI that observes
 * the windows.
 */
const shapes =
  base && process.platform === 'win32' && process.env.VVORKFLOW_OBSERVE_WINDOWS
    ? join(base, 'shapes')
    : ''

/**
 * The fake agy: only while the file `active` is in its folder, it runs
 * Windows PowerShell in `for /f` and then a console program, as the
 * launcher of an agent can.
 */
const fakeAgy = `@echo off
if not exist "%~dp0active" goto done
for /f "delims=" %%I in ('powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Write-Output launcher"') do set "SHAPE=%%I"
ping -n 2 127.0.0.1 >nul
:done
echo {}
`
/** The name of PATH in the environment of this process. */
const pathKey =
  Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'

/**
 * The environment of the apps and their engines of this run, with its own
 * folders (`profile.ts`), and the fake agy first on PATH where the window
 * test runs. On Linux, the apps get it from the driver; on Windows, from the
 * test.
 */
const environment = () => ({
  ...runEnvironment(base),
  ...(shapes && { [pathKey]: `${shapes};${process.env[pathKey]}` }),
})

/** A new project in the projects root, with a file. */
function project(name: string, projects = root): string {
  const folder = join(projects, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'notes.md'), `# ${name}\n`)
  return folder
}

before(async () => {
  if (!app) return
  if (shapes) {
    mkdirSync(shapes)
    writeFileSync(join(shapes, 'agy.cmd'), fakeAgy.replaceAll('\n', '\r\n'))
  }
  if (process.platform === 'win32') {
    // The first start of WebView2 and of the new build on a computer takes
    // much longer than a later start, so it happens here, in a folder of its
    // own, and not in the time of the first test. Each run tells its time.
    const took = await warmWebView(app, runEnvironment(warm))
    console.log(`# The warm start of WebView2 took ${Math.round(took)} ms.`)
    stopRun([], warm, app)
  }
  // The apps and their engines get these folders from the driver.
  tauriDriver = await startDriver(driver, environment())
})

after(() => {
  if (!app) return
  stopDriver(tauriDriver)
  stopRun([], base, app)
  if (process.platform === 'win32') stopRun([], warm, app)
})

/** The titles of the tabs and the text of the Welcome tab, for an error. */
const describe = (session: Session) =>
  session.run<string>(
    `return JSON.stringify({
      tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
      welcome: document.querySelector('[role="region"][aria-label="Welcome"]')?.textContent ?? null,
    })`,
  )

/** The longest time of one test, with the starts of the apps. */
const timeout = 180_000

/** Waits until the editor area of the app shows its tabs. */
const ready = (session: Session) => session.wait('.dv-tab')

/**
 * Waits until the folder of a project shows in the Explorer: its workspace
 * is then current, and its change no longer closes the tabs that open after.
 */
const opened = (session: Session, name: string, timeout?: number) =>
  until(
    () => session.findText('[role="treeitem"]', name),
    `the folder ${name} shows in the Explorer`,
    timeout,
  )

/**
 * A line for each shell of each system that prints `<6 × 7><tail>`, a text
 * that is not in the line itself.
 */
const printLine = (tail: string) => `node -e "console.log(6*7+'${tail}')"`

/**
 * Starts a terminal with the shortcut, and runs `line` in it.
 *
 * @returns The title of its tab when `shows` shows, and the panel id of the
 *   tab, which stays when the program changes the title.
 */
async function runInNewTerminal(
  session: Session,
  line: string,
  shows: string,
  start: (session: Session) => Promise<void> = newTerminal,
): Promise<{ title: string; panel: string }> {
  await ready(session)
  const before = await activePanel(session)
  await start(session)
  // The tab of the new terminal is active before the line runs.
  const panel = await until(async () => {
    const id = await activePanel(session)
    return id.startsWith('terminal:') && id !== before ? id : undefined
  }, 'the new terminal is active')
  await typeInTerminal(session, line)
  await until(
    async () => (await screen(session)).includes(shows),
    `${shows} shows`,
  )
  return { title: await activeTitle(session), panel }
}

/**
 * Points at the link that starts a line of the terminal, until it shows. The
 * pointer stays on the line for the answer of the engine, because the terminal
 * drops the answer when the pointer reaches a line with no path.
 */
async function pointAtLink(session: Session, text: string) {
  await until(async () => {
    // Each time that the terminal shows, WebGL draws its text again.
    await screen(session)
    const at = await session.run<{ x: number; y: number } | null>(
      `const row = [...document.querySelectorAll('.dv-active-group .xterm-rows > div')].find((row) => row.textContent.startsWith(arguments[0]))
       const box = row?.getBoundingClientRect()
       return box?.width ? { x: box.x + 12, y: box.y + box.height / 2 } : null`,
      text,
    )
    if (!at) throw new Error('No line starts with the path.')
    await session.pointAt(at.x, at.y + 60)
    await session.pointAt(at.x, at.y)
    return until(
      () => session.find('.xterm-screen.xterm-cursor-pointer'),
      'the link takes the pointer',
      2_000,
    )
  }, `the link ${text} shows`)
}

/** Opens a file of the Explorer with the keyboard. */
async function openFile(session: Session, name: string) {
  await ready(session)
  const row = await until(
    () => session.findText('[role="treeitem"]', name),
    `${name} shows in the Explorer`,
  )
  await row.click()
  await session.keys([Key.enter])
  await until(
    () => session.findText('[role="tab"][aria-selected="true"]', name),
    `the tab of ${name} is active`,
  )
}

// Run before any other test starts this version's engine. It stays alive
// after the app closes, and the earlier version cannot take over from it.
test(
  'the session of the app of the last release stays after an update',
  { skip: !app || !earlierApp, timeout },
  async () => {
    const folder = project('update')
    let session = await Session.start(
      driver,
      earlierApp!,
      [folder],
      environment(),
    )
    try {
      // A new terminal starts in the first open folder, once it is open.
      await opened(session, 'update')
      // The key of New terminal of the last release can differ.
      await runInNewTerminal(
        session,
        printLine('-old'),
        '42-old',
        newTerminalByCommand,
      )
    } finally {
      await session.close()
    }

    session = await Session.start(driver, app!, [folder], environment())
    try {
      const terminal = await until(
        () => session.findText('[role="tab"]', 'update'),
        'the terminal of the last release has a tab',
      ).catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${await describe(session)}`)
      })
      await terminal.click()
      await until(
        async () => (await screen(session)).includes('42-old'),
        'its screen comes back',
      )
      // The engine of the last release runs the terminal of the active tab,
      // so the engine in the status bar shows its release
      // (docs/architecture/workbench.md, "Workspaces view", rule 11).
      if (earlierVersion) {
        const label = await until(
          () =>
            session.run<string | null>(
              'return [...document.querySelectorAll("[data-status-item]")].find((item) => item.title === arguments[0])?.textContent ?? null',
              `Engine v${earlierVersion}`,
            ),
          'the engine in the status bar names the last release',
        )
        assert.ok(label.includes(`· v${earlierVersion}`), label)
      }
    } finally {
      await session.close()
    }
  },
)

/** What the observer of the windows saw (window-probe.ps1). */
interface Seen {
  kind: 'process' | 'window' | 'mark' | 'setting'
  /** The ms since the observer started when it saw the entry. */
  t: number
  pid: number
  ppid?: number
  name?: string
  /** The start of a process in ms since the observer started. */
  created?: number
  command?: string
  class?: string
  title?: string
}

/** The observer of the windows of this desktop, until `stop`. */
interface Observer {
  /** Writes a mark, which the observer records with its time. */
  mark(name: string): Promise<void>
  /** Stops the observer, and returns what it saw. */
  stop(): Promise<Seen[]>
}

/** Waits for `ms` milliseconds. */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits until `child` ends, for at most `ms` milliseconds, and stops it with
 * its children after them. It returns whether the child ended by itself.
 */
async function ended(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true
  const exit = new Promise<boolean>((resolve) =>
    child.once('exit', () => resolve(true)),
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  const done = await Promise.race([exit, late])
  clearTimeout(timer)
  if (!done && child.pid)
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)])
  return done
}

/**
 * Starts the passive observer of the windows of this desktop. It stops by
 * itself after 10 minutes, and `stop` stops it at the latest 10 seconds
 * after it asks.
 */
async function observeWindows(): Promise<Observer> {
  const folder = mkdtempSync(join(tmpdir(), 'vv-windows-'))
  const [out, ready, stop, marks] = [
    'seen.jsonl',
    'ready',
    'stop',
    'marks',
  ].map((name) => join(folder, name))
  mkdirSync(marks)
  const probe = join(
    dirname(fileURLToPath(import.meta.url)),
    'window-probe.ps1',
  )
  const observer = spawn(
    'pwsh',
    [
      '-NoProfile',
      '-File',
      probe,
      '-Out',
      out,
      '-Ready',
      ready,
      '-Stop',
      stop,
      '-Marks',
      marks,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  )
  const lines = () =>
    existsSync(out)
      ? readFileSync(out, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Seen)
      : []
  // The observer compiles its C# with Add-Type before it observes, which
  // can take longer than the other steps on a busy runner. An observer that
  // ends before it is ready fails the test at once.
  const exited = new Promise<never>((_, reject) =>
    observer.once('exit', (code, signal) =>
      reject(
        new Error(
          `The observer of the windows ended with ${code ?? signal} before it was ready.`,
        ),
      ),
    ),
  )
  const started = until(
    async () => existsSync(ready),
    'the observer of the windows starts',
    60_000,
  )
  // The promise that loses the race fails later with no one to wait for it.
  for (const late of [exited, started]) late.catch(() => {})
  try {
    await Promise.race([started, exited])
  } catch (thrown) {
    await ended(observer, 0)
    throw thrown
  }
  return {
    async mark(name) {
      writeFileSync(join(marks, name), '')
      await until(
        async () => lines().some((e) => e.kind === 'mark' && e.name === name),
        `the observer records the mark ${name}`,
      )
    },
    async stop() {
      writeFileSync(stop, '')
      await ended(observer, 10_000)
      return lines()
    },
  }
}

/** The classes of a window of a console: conhost, and Windows Terminal. */
const consoleWindows = ['ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS']

/** The processes that the observer saw, and the chain of each one. */
function processTree(seen: Seen[]) {
  const processes = new Map<number, Seen>()
  for (const entry of seen)
    if (entry.kind === 'process') processes.set(entry.pid, entry)
  /**
   * The process `pid` and its parents, up to a process that the observer
   * did not see, a process seen before in the chain, or a parent that
   * started after its child, whose id belongs to another process by now.
   */
  const chain = (pid: number): Seen[] => {
    const found: Seen[] = []
    for (let p = processes.get(pid); p && !found.includes(p);) {
      found.push(p)
      const parent = p.ppid ? processes.get(p.ppid) : undefined
      if (
        parent?.created !== undefined &&
        p.created !== undefined &&
        parent.created > p.created
      )
        break
      p = parent
    }
    return found
  }
  const describe = (process: Seen) =>
    chain(process.pid)
      .map((p) => `${p.name} ${p.pid}${p.command ? ` (${p.command})` : ''}`)
      .join(' < ')
  return { processes, chain, describe }
}

// A helper program of the app or of the engine, such as the usage of an
// agent that the Agents view reads, never shows a window
// (docs/architecture/engine.md, "Child processes"). It runs only on a runner
// of CI with `VVORKFLOW_OBSERVE_WINDOWS`: its check of the observer shows a
// console window, and the Codex CLI of the runner is a real helper.
test(
  'the helper programs of the Agents view show no window on Windows',
  {
    skip:
      !app ||
      process.platform !== 'win32' ||
      !process.env.VVORKFLOW_OBSERVE_WINDOWS,
    timeout,
  },
  async (t) => {
    const observer = await observeWindows()
    let seen: Seen[] = []
    let check: ChildProcess | undefined
    let session: Session | undefined
    try {
      // A check of the observer: a console program of a process without a
      // console gets a new console, which the default terminal shows.
      await observer.mark('check')
      check = spawn('cmd.exe', ['/d', '/c', 'ping -n 3 127.0.0.1 >nul'], {
        detached: true,
        stdio: 'ignore',
      })
      await ended(check, 20_000)
      // The window of the check closes after its program.
      await pause(3_000)
      await observer.mark('agents')
      // The fake agy runs its launcher while the Agents view reads the usage.
      writeFileSync(join(shapes, 'active'), '')
      try {
        session = await Session.start(
          driver,
          app!,
          [project('agents-view')],
          environment(),
        )
        await opened(session, 'agents-view')
        await (
          await session.wait('button[role="tab"][aria-label="Agents"]')
        ).click()
        // The view reads the usage when it opens, and Refresh is off until
        // the read ends: the usage of Codex starts its app server, which
        // ends without an account, and agy runs its launcher.
        await session.wait(
          'button[aria-label="Refresh Agents"]:not([disabled])',
          90_000,
        )
        await pause(5_000)
      } finally {
        await session?.close()
        rmSync(join(shapes, 'active'), { force: true })
      }
      await observer.mark('end')
    } finally {
      if (check) await ended(check, 0)
      seen = await observer.stop()
    }
    const { processes, chain, describe } = processTree(seen)
    // Each time belongs to the last mark before it.
    const marks = seen
      .filter((e) => e.kind === 'mark')
      .sort((a, b) => a.t - b.t)
    const period = (time: number) =>
      marks.filter((m) => m.t <= time).at(-1)?.name ?? 'before'
    const setting = seen.find((e) => e.kind === 'setting')?.name
    t.diagnostic(`the default terminal of this user: ${setting}`)
    // Each new console: the process that conhost started for, its parent.
    const consoles = [...processes.values()].filter(
      (p) => p.name?.toLowerCase() === 'conhost.exe' && (p.created ?? -1) >= 0,
    )
    for (const host of consoles)
      t.diagnostic(
        `${period(host.created!)}: console ${host.pid} (${host.command}) of ${describe(processes.get(host.ppid!) ?? host)}`,
      )
    const windows = seen.filter((e) => e.kind === 'window')
    for (const window of windows)
      t.diagnostic(
        `${period(window.t)}: ${window.class} "${window.title}" of ${describe(processes.get(window.pid) ?? window)}`,
      )
    // For each period, whether a console window showed in it.
    for (const mark of marks) {
      const shown = windows
        .filter(
          (w) => period(w.t) === mark.name && consoleWindows.includes(w.class!),
        )
        .map((w) => w.class)
      t.diagnostic(
        `summary ${mark.name}: ${shown.length ? shown.join(', ') : 'no console window'}`,
      )
    }
    const under = (pid: number | undefined, root: (p: Seen) => boolean) =>
      pid !== undefined && chain(pid).some(root)
    const ofApp = (p: Seen) =>
      p.pid === session?.app?.pid || p.name === 'vvorkflow-server.exe'
    const own = ['vvorkflow-desktop.exe', 'msedgewebview2.exe']
    // Each program that the app or its engine started while the Agents view
    // read the usage.
    for (const p of processes.values())
      if (
        period(p.created ?? -1) === 'agents' &&
        !own.includes(p.name ?? '') &&
        under(p.pid, ofApp)
      )
        t.diagnostic(`agents: ${describe(p)}`)
    // The check shows a new console of its own.
    assert.ok(
      windows.some(
        (w) => period(w.t) === 'check' && consoleWindows.includes(w.class!),
      ),
      'the observer sees the new console of its check',
    )
    // No console window, and no window of a process under the app or its
    // engine, except the windows of the app and of its WebView2.
    const shown = windows
      .filter((w) => period(w.t) === 'agents')
      .filter(
        (w) =>
          consoleWindows.includes(w.class!) ||
          (under(w.pid, ofApp) &&
            !own.includes(processes.get(w.pid)?.name ?? '')),
      )
      .map(
        (w) =>
          `${w.class} "${w.title}" of ${describe(processes.get(w.pid) ?? w)}`,
      )
    const helperConsoles = consoles
      .filter((c) => period(c.created!) === 'agents' && under(c.ppid, ofApp))
      .map((c) => describe(processes.get(c.ppid!)!))
    assert.deepEqual(
      shown,
      [],
      `a helper program showed a window; the consoles of the helpers: ${JSON.stringify(helperConsoles)}`,
    )
  },
)

test(
  'a later run of the tests on Windows has its own settings and engine',
  { skip: !app || process.platform !== 'win32', timeout },
  async () => {
    // A run of this file starts the engine of its own folders. A later run on
    // the same computer, such as a later step of CI or a run of a developer,
    // must not meet the settings or the engine of this run.
    let session = await Session.start(
      driver,
      app!,
      [project('this-run')],
      environment(),
    )
    try {
      await opened(session, 'this-run')
    } finally {
      await session.close()
    }
    const later = mkdtempSync(join(tmpdir(), 'vv-app-'))
    const folder = join(later, 'projects', 'later-run')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# later run\n')
    session = await Session.start(driver, app!, [folder], runEnvironment(later))
    try {
      // The first start of a new profile makes its WebView2 data and starts
      // its engine, which has 10 s to listen and 10 s to answer.
      await opened(session, 'later-run', 60_000).catch(
        async (thrown: unknown) => {
          throw new Error(
            `${String(thrown)}: ${await describe(session)}\n${engineLogs(later)}`,
          )
        },
      )
    } finally {
      await session.close()
    }
    // The later run has its own engine, which wrote its process id in the
    // folders of the later run. The end of a run stops that engine by its
    // process id, and no other engine.
    const programs = [join(dirname(app!), 'vvorkflow-server.exe')]
    assert.equal(running(engineIds(later), programs).length, 1)
    stopRun([], later, app!)
    await until(
      async () => running(engineIds(later), programs).length === 0,
      'the engine of the later run stops',
    )
    assert.equal(running(engineIds(base), programs).length, 1)
  },
)

test(
  'Windows shows native paths and installed shells in Terminal settings',
  { skip: !app || process.platform !== 'win32', timeout },
  async () => {
    const name = 'Windows 경로'
    const folder = project(name)
    // TEMP can use a short name such as RUNNER~1. The engine resolves the
    // folder before returning its path, so compare with the full native name.
    const expected = realpathSync.native(folder)
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await opened(session, 'notes.md')
      const rows = await session.run<string[]>(
        `return [...document.querySelectorAll('[role="treeitem"]')].map(row => row.textContent)`,
      )
      assert.ok(
        rows.some((row) => row.includes(expected)),
        `Explorer should show ${expected} in ${JSON.stringify(rows)}`,
      )
      const text = await session.run<string>('return document.body.innerText')
      assert.ok(!text.includes('\\\\?\\' + expected))
      await (await session.wait('button[aria-label="Settings"]')).click()
      // Narrow windows hide the category sidebar. Search works at both widths.
      const search = await session.wait('input[aria-label="Search settings"]')
      await search.type('Terminal')
      // Hidden editor overrides also start with the project name. Only the
      // shell picker says "Not set". The two defaults can include a name.
      for (const picker of [
        '[aria-label^="App Default"]',
        `[aria-label="Project ${name} Not set"]`,
        '[aria-label^="External terminal Default"]',
      ]) {
        const button = await session.wait(
          `button[aria-haspopup="dialog"]${picker}`,
        )
        await button.click()
        await until(
          () => session.findText('[role="option"]', 'Windows PowerShell'),
          `${picker} offers Windows PowerShell`,
        )
        await session.keys([Key.escape])
      }
    } finally {
      await session.close()
    }
  },
)

test(
  'a zoom key outside a terminal zooms the window, and the next start keeps the zoom',
  { skip: !app || process.platform === 'darwin', timeout },
  async () => {
    const folder = project('window-zoom')
    // The zoom of the webview makes the CSS pixels of the page larger.
    const zoomOf = async (session: Session, width: number) =>
      width / (await session.run<number>('return window.innerWidth'))
    const zoomed = (session: Session, width: number, zoom: number) =>
      until(
        async () => Math.abs((await zoomOf(session, width)) - zoom) < 0.02,
        `the window shows at ${zoom}`,
      )
    let session = await Session.start(driver, app!, [folder], environment())
    let width = 0
    try {
      await opened(session, 'window-zoom')
      width = await session.run<number>('return window.innerWidth')
      await (await session.wait('[role="tab"][aria-label="Explorer"]')).click()
      await session.keys([Key.control, '='])
      await zoomed(session, width, 1.2)
      await until(
        () => session.findText('footer[aria-label="Status"] button', '120%'),
        'the status bar shows the zoom',
      )
    } finally {
      await session.close()
    }
    session = await Session.start(driver, app!, [folder], environment())
    try {
      await opened(session, 'window-zoom')
      await zoomed(session, width, 1.2)
      // The other tests start at the default zoom.
      await (await session.wait('[role="tab"][aria-label="Explorer"]')).click()
      await session.keys([Key.control, '0'])
      await zoomed(session, width, 1)
    } finally {
      await session.close()
    }
  },
)

test(
  'Windows passes SIXEL, iTerm2 and Kitty output through ConPTY to WebView2',
  { skip: !app || process.platform !== 'win32', timeout },
  async () => {
    const folder = project('terminal-images')
    const png = readFileSync(
      new URL('../fixtures/media/transparent.png', import.meta.url),
    )
    // One write from the shell. Neither the image bytes nor the completion
    // marker can appear in the command that the shell echoes.
    writeFileSync(
      join(folder, 'images.bin'),
      '\x1b[2J\x1b[H\x1bPq"1;1;24;12#1;2;100;0;0#1!24~-!24~\x1b\\' +
        `\x1b[4;1H\x1b]1337;File=inline=1;size=${png.length}:` +
        png.toString('base64') +
        '\x07\x1b[9;1H\x1b_Ga=T,t=d,f=100,i=49408,q=2,C=1;' +
        png.toString('base64') +
        '\x1b\\\x1b[14;1Himages-complete\r\n',
    )
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await opened(session, 'notes.md')
      try {
        await runInNewTerminal(
          session,
          `node -e "process.stdout.write(require('fs').readFileSync('images.bin'))"`,
          'images-complete',
        )
        const pixels = () =>
          session.run<{
            sixel: string
            pngAlpha: number
            kittyAlpha: number
          } | null>(`
            const term = document.querySelector('.dv-active-group .xterm-screen')
            const canvas = term?.querySelector('canvas.xterm-image-layer-top')
            if (!canvas) return null
            const ctx = canvas.getContext('2d')
            const cell = canvas.height / term.querySelector('.xterm-rows').childElementCount
            return {
              sixel: ctx.getImageData(4, 4, 1, 1).data.join(','),
              pngAlpha: ctx.getImageData(14, 3 * cell + 32, 1, 1).data[3],
              kittyAlpha: ctx.getImageData(14, 8 * cell + 32, 1, 1).data[3]
            }
          `)
        await until(async () => {
          const sample = await pixels()
          return (
            sample?.sixel === '255,0,0,255' &&
            sample.pngAlpha > 0 &&
            sample.kittyAlpha > 0
          )
        }, 'SIXEL, iTerm2 and Kitty pixels').catch(async (error: unknown) => {
          throw new Error(`${String(error)}: ${JSON.stringify(await pixels())}`)
        })
      } finally {
        const selector =
          '.dv-active-group textarea[aria-label="Terminal input"]'
        const input = await session.find(selector)
        if (input) {
          await input.type(`exit${Key.enter}`)
          await until(
            async () => !(await session.find(selector)),
            'the test shell exits',
          )
        }
      }
    } finally {
      await session.close()
    }
  },
)

test(
  'Windows gives Shift+Enter to a reader of key records and to a Kitty program',
  { skip: !app || process.platform !== 'win32', timeout },
  async () => {
    // As in Windows Terminal 1.25 (docs/architecture/terminals.md, "Keys on
    // Windows"): ConPTY asks for win32 input records, so a reader of key
    // records, such as PSReadLine, gets Shift; a program that pushes Kitty
    // flags, such as Claude Code, gets the Kitty key; plain Enter is CR.
    const folder = project('terminal-keys')
    writeFileSync(
      join(folder, 'records.ps1'),
      [
        "Write-Host 'records-ready'",
        'do {',
        '  $key = [Console]::ReadKey($true)',
        "  Write-Host ('key {0} {1} {2}' -f $key.Key, [int]$key.KeyChar, $key.Modifiers)",
        "} until ($key.Key -eq 'Q')",
      ].join('\r\n'),
    )
    writeFileSync(
      join(folder, 'kitty.js'),
      // Prints each key of the input, by its bytes and not by its reads: one
      // read can hold more than one key.
      `process.stdin.setRawMode(true)
process.stdout.write('\\x1b[>1ukitty-ready\\r\\n')
let pending = ''
process.stdin.on('data', (data) => {
  pending += data.toString('latin1')
  for (;;) {
    const sequence = /^\\x1b\\[[0-?]*[ -\\/]*[@-~]/.exec(pending)
    const key = sequence ? sequence[0] : pending.startsWith('\\x1b') ? '' : pending[0]
    if (!key) break
    pending = pending.slice(key.length)
    process.stdout.write('key ' + JSON.stringify(key) + '\\r\\n')
    if (key === 'q') {
      process.stdout.write('\\x1b[<u')
      process.exit(0)
    }
  }
})
`,
    )
    const session = await Session.start(driver, app!, [folder], environment())
    const shows = (text: string) =>
      until(async () => (await screen(session)).includes(text), `${text} shows`)
    try {
      await opened(session, 'notes.md')
      await runInNewTerminal(
        session,
        'powershell -NoProfile -ExecutionPolicy Bypass -File records.ps1',
        'records-ready',
      )
      await session.keys([Key.return])
      await session.keys([Key.shift, Key.return])
      await session.keys([Key.control, Key.return])
      await session.keys(['q'])
      await shows('key Enter 13 0')
      await shows('key Enter 13 Shift')
      await shows('key Enter 10 Control')
      await typeInTerminal(session, 'node kitty.js')
      await shows('kitty-ready')
      await session.keys([Key.shift, Key.return])
      await session.keys([Key.return])
      // The Enter of the keypad is KP_ENTER of the Kitty keys.
      await session.keys([Key.shift, Key.enter])
      await session.keys(['q'])
      await shows('key "\\u001b[13;2u"')
      await shows('key "\\r"')
      await shows('key "\\u001b[57414;2u"')
    } catch (thrown) {
      throw new Error(`${String(thrown)}: ${await screen(session)}`)
    } finally {
      const selector = '.dv-active-group textarea[aria-label="Terminal input"]'
      const input = await session.find(selector)
      if (input) {
        await input.type(`exit${Key.enter}`)
        await until(
          async () => !(await session.find(selector)),
          'the test shell exits',
        )
      }
      await session.close()
    }
  },
)

test(
  'a program gets both mouse releases and no part of a Ctrl+click on a link that the app opens',
  { skip: !app || process.platform === 'darwin', timeout },
  async (t) => {
    const folder = project('terminal-mouse')
    // The program keeps the bytes of its input, as Claude Code gets them.
    writeFileSync(
      join(folder, 'mouse.js'),
      `const { appendFileSync } = require('node:fs')
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => {
  appendFileSync('mouse.log', data)
  if (!data.includes('q')) return
  process.stdout.write('\\x1b[?1002l\\x1b[?1006l')
  process.exit(0)
})
process.stdout.write(
  '\\x1b[2J\\x1b[H\\x1b[?1002h\\x1b[?1006h' +
    'notes.md:1 is a link\\r\\nmouse-ready\\r\\n',
)
`,
    )
    const log = join(folder, 'mouse.log')
    writeFileSync(log, '')
    const received = () => readFileSync(log, 'latin1')
    const reports = () => received().match(/<\d+;\d+;\d+[Mm]/g) ?? []
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await opened(session, 'notes.md')
      const { panel } = await runInNewTerminal(
        session,
        'node mouse.js',
        'mouse-ready',
      )
      await pointAtLink(session, 'notes.md:1')
      await session.clickThere([Key.control])
      await until(
        () =>
          session.findText('[role="tab"][aria-selected="true"]', 'notes.md'),
        'the link opens in a tab',
      )
      await (await session.wait(`[data-tab-panel-id="${panel}"]`)).click()
      await pointAtLink(session, 'notes.md:1')
      await session.clickThere()
      // The first reports are of the click without a modifier.
      await until(
        async () => reports().length >= 2,
        'the program gets a click without a modifier',
      )
      assert.match(reports().join(''), /^<0;\d+;\d+M<0;\d+;\d+m$/)
      // WebKitWebDriver omits the right mouseup after contextmenu. Only
      // send system input to the disposable X11 display in CI.
      const linux = process.platform === 'linux'
      if (
        linux &&
        (process.env.GITHUB_ACTIONS !== 'true' ||
          process.env.VVORKFLOW_X11_INPUT !== '1')
      ) {
        t.diagnostic('The two-button check on Linux needs the CI display.')
        return
      }
      const at = await session.run<{
        x: number
        y: number
        left: number
        top: number
      }>(
        `const box = document.querySelector('.dv-active-group .xterm-screen').getBoundingClientRect()
         return {x: box.x + box.width / 2, y: box.y + box.height / 2, left: screenX, top: screenY}`,
      )
      if (linux) {
        const sent = spawnSync(
          'xdotool',
          [
            'mousemove',
            String(Math.round(at.left + at.x)),
            String(Math.round(at.top + at.y)),
            'mousedown',
            '1',
            'mousedown',
            '3',
            'mouseup',
            '3',
            'mouseup',
            '1',
            'click',
            '1',
          ],
          { encoding: 'utf8', timeout: 10000 },
        )
        assert.equal(sent.status, 0, String(sent.error ?? sent.stderr))
      } else {
        await session.pointAt(at.x, at.y)
        await session.pressBoth()
        await session.clickThere()
      }
      await (
        await session.wait(
          '.dv-active-group textarea[aria-label="Terminal input"]',
        )
      ).type('x')
      await until(
        async () => received().includes('x'),
        'the following key reaches the program',
      )
      assert.deepEqual(
        reports()
          .slice(2)
          .map((report) => report.replace(/<([0-9]+);\d+;\d+/, '$1')),
        ['0M', '2M', '2m', '0m', '0M', '0m'],
      )
    } catch (thrown) {
      throw new Error(
        `${String(thrown)}: ${JSON.stringify(received())} ${await screen(session)}`,
      )
    } finally {
      const selector = '.dv-active-group textarea[aria-label="Terminal input"]'
      const input = await session.find(selector)
      if (input) {
        await input.type('q')
        await until(async () => received().includes('q'), 'the program ends')
        await input.type(`exit${Key.enter}`)
        await until(
          async () => !(await session.find(selector)),
          'the test shell exits',
        )
      }
      await session.close()
    }
  },
)

test(
  'clear keeps the terminal usable and the cleared lines stay gone after reattach',
  { skip: !app, timeout },
  async () => {
    const session = await Session.start(
      driver,
      app!,
      [project('terminal-clear')],
      environment(),
    )
    try {
      await openFile(session, 'notes.md')
      const { panel } = await runInNewTerminal(
        session,
        printLine('-before-clear'),
        '42-before-clear',
      )
      await session.keys([Key.control, Key.shift, 'p'])
      await (
        await session.wait('[role="dialog"] input')
      ).type(`Clear terminal${Key.enter}`)
      await until(async () => {
        const text = await screen(session)
        return text.trim().length > 0 && !text.includes('42-before-clear')
      }, 'only the prompt remains')
      await typeInTerminal(session, printLine('-after-clear'))
      const printed = async () =>
        (await screen(session)).includes('42-after-clear')
      await until(printed, 'the shell still accepts input')
      const file = await until(
        () => session.findText('[role="tab"]', 'notes.md'),
        'the file tab shows',
      )
      await file.click()
      await until(
        async () => (await activePanel(session)) !== panel,
        'the terminal hides',
      )
      await (await session.wait(`[data-tab-panel-id="${panel}"]`)).click()
      await until(printed, 'the terminal shows the new output again')
      assert.ok(!(await screen(session)).includes('42-before-clear'))
    } finally {
      await session.close()
    }
  },
)

test(
  'a terminal and the tabs of a workspace stay when the app starts again',
  { skip: !app, timeout },
  async () => {
    const folder = project('restart')
    let session = await Session.start(driver, app!, [folder], environment())
    let title = ''
    try {
      await openFile(session, 'notes.md')
      title = (await runInNewTerminal(session, printLine('-vv'), '42-vv')).title
      // The state of the tabs goes to the engine at most once a second.
      await new Promise((resolve) => setTimeout(resolve, 1500))
    } finally {
      await session.close()
    }

    session = await Session.start(driver, app!, [folder], environment())
    try {
      await until(
        () => session.findText('[role="tab"]', 'notes.md'),
        'the file tab comes back',
      )
      const terminal = await until(
        () => session.findText('[role="tab"]', title),
        `the terminal tab ${title} comes back`,
      ).catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${await describe(session)}`)
      })
      await terminal.click()
      await until(
        async () => (await screen(session)).includes('42-vv'),
        'the screen of the session comes back',
      )
    } finally {
      await session.close()
    }
  },
)

test(
  'a recent workspace keeps the edits of a folder that moved away',
  { skip: !app, timeout },
  async (t) => {
    // Windows holds a directory handle for each open worktree until the
    // engine exits. Only that case gets a separate, disposable profile.
    const windows = process.platform === 'win32'
    const profile = windows ? join(base, 'recovery') : base
    const env = runEnvironment(profile)
    if (windows) {
      t.after(() => stopRun([], profile, app!))
      // Save As starts in a known folder of the disposable user profile.
      // A missing folder puts a location warning in front of the picker.
      for (const name of ['Desktop', 'Documents'])
        mkdirSync(join(env.USERPROFILE!, name), { recursive: true })
    }
    const folder = project('recover-folder', env.VVORKFLOW_ROOT)
    writeFileSync(join(folder, 'empty.txt'), 'remove this line')
    const moved = join(profile, 'moved-folder')
    const other = project('recover-from', env.VVORKFLOW_ROOT)
    let session = await Session.start(driver, app!, [other], env)
    try {
      await opened(session, 'recover-from')
    } finally {
      await session.close()
    }
    session = await Session.start(driver, app!, [folder], env)
    let terminal: string | undefined
    try {
      await openFile(session, 'notes.md')
      const editor = await session.wait('.cm-content')
      await editor.type('keep my draft')
      await until(
        () => session.findText('.cm-content', 'keep my draft'),
        'the edit shows in the file',
      )
      await openFile(session, 'empty.txt')
      const empty = await until(
        () => session.findText('.cm-content', 'remove this line'),
        'the second file opens',
      )
      await empty.click()
      await session.keys([Key.control, 'a'])
      await session.keys([Key.backspace])
      await until(
        async () =>
          !(await session.findText('.cm-content', 'remove this line')),
        'the second edit leaves no text',
      )
      // Unix can move an open working directory. Keep a shell in it
      // while the editor and engine leave this workspace.
      if (!windows) {
        terminal = (
          await runInNewTerminal(session, printLine('-kept'), '42-kept')
        ).panel
        const notes = await until(
          () => session.findText('.dv-tab', 'notes.md'),
          'the draft tab',
        )
        await notes.click()
      }
      // The switch waits for the edit to reach the backup.
      await switchWorkspace(session, 'recover-from')
      await opened(session, 'recover-from')
    } finally {
      await session.close()
    }
    if (windows) stopRun([], profile, app!)
    await until(async () => {
      renameSync(folder, moved)
      return true
    }, 'the engine releases the folder')
    session = await Session.start(driver, app!, [other], env)
    try {
      await opened(session, 'recover-from')
      await (await session.wait(workspaceTab)).click()
      // The first list can be the saved display from before the backup.
      // Wait for the facts of the live row, even if its path is clipped.
      const recent = await until(
        () =>
          session.findText(
            localRows + '[data-key$="recover-folder"]',
            '2 unsaved edits',
          ),
        'the recent folder shows its unsaved edit',
      ).catch(async (error: unknown) => {
        const rows = await session.run<string[]>(
          'return Array.from(document.querySelectorAll(arguments[0]), row => [row.dataset.key, row.textContent])',
          localRows,
        )
        throw new Error(`${String(error)}: ${JSON.stringify(rows)}`)
      })
      await recent.click()
      const action = async (
        name: string,
        selector = '[role="dialog"][data-open] button',
      ) => {
        const item = await until(
          () => session.findText(selector, name),
          `the window offers ${name}`,
        ).catch(async (error: unknown) => {
          const body = await session.run<string>(
            'return document.body.textContent',
          )
          throw new Error(`${String(error)}: ${body.slice(0, 1800)}`)
        })
        await item.click()
      }
      const dialog = '[role="dialog"][data-open]'
      const draft = () =>
        session.run<string>(
          'return document.querySelector(\'[data-open] textarea[aria-label="Draft text"]\').value',
        )
      const checkEmpty = async () => {
        await until(
          () => session.findText(dialog, 'This edit leaves the file empty.'),
          'the empty draft still counts as an edit',
        )
        assert.equal(await draft(), '')
        assert.ok(
          await session.findText(dialog + ' button:disabled', 'Copy text'),
        )
      }
      const review = async () => {
        await action('Review drafts', '[data-slot="status-notice"] button')
        await session.wait('textarea[aria-label="Draft text"]')
        const first = await session.findText(dialog, 'notes.md')
        if (first) await action('Next')
        await checkEmpty()
        await action(first ? 'Previous' : 'Next')
        await until(
          () => session.findText(dialog, 'notes.md'),
          'the name of the draft',
        )
        assert.match(await draft(), /keep my draft/)
      }
      const dismissed = () =>
        until(
          async () => !(await session.find('[role="dialog"]')),
          'the dialog releases the window',
        )
      await review()
      if (
        windows &&
        process.env.GITHUB_ACTIONS === 'true' &&
        process.env.VVORKFLOW_SYSTEM_INPUT === '1'
      ) {
        const expected = await draft()
        await action('Copy text')
        await until(
          () => session.findText('[role="dialog"] button', 'Copied'),
          'the clipboard takes the draft',
        )
        const run = (...args: string[]) => {
          const result = spawnSync('pwsh', ['-NoProfile', '-Sta', ...args], {
            encoding: 'utf8',
            timeout: 30_000,
          })
          assert.equal(result.status, 0, String(result.error ?? result.stderr))
          return result.stdout.replaceAll('\r\n', '\n')
        }
        assert.equal(
          run('-Command', '[Console]::Write((Get-Clipboard -Raw))'),
          expected,
        )
        const save = async (...args: string[]) => {
          await action('Save a copy…')
          run(
            '-File',
            fileURLToPath(new URL('./save-copy.ps1', import.meta.url)),
            '-App',
            String(session.app!.pid),
            ...args,
          )
          await until(
            () =>
              session.findText(
                '[role="dialog"] button:enabled',
                'Save a copy…',
              ),
            'the picker returns control to the draft',
          )
        }
        const path = join(profile, 'recovered copy.md')
        await save()
        assert.equal(existsSync(path), false)
        assert.equal(await draft(), expected)
        assert.equal(
          await session.find('[role="dialog"] [role="status"]'),
          undefined,
        )
        await save('-Destination', path)
        await until(
          () =>
            session.findText(
              '[role="dialog"] [role="status"]',
              'recovered copy.md',
            ),
          'the dialog shows the path of the copy',
        )
        assert.equal(readFileSync(path, 'utf8'), expected)
      }
      await action('Discard…')
      await action('Keep draft')
      await action('Close')
      await dismissed()
      if (terminal) {
        const tab = '.dv-tab[data-tab-panel-id="' + terminal + '"]'
        await (await session.wait(tab)).click()
        await until(
          async () => (await screen(session)).includes('42-kept'),
          'the original shell is still open with its screen',
        )
        const close = async () =>
          (await session.wait(tab + ' [title^="Close "]')).click()
        await close()
        await action('Cancel')
        await dismissed()
        await session.wait(tab)
        await close()
        await action('End terminal')
        await dismissed()
        await until(
          async () => !(await session.find(tab)),
          'the recovered shell ends',
        )
      }
      const showTab = async (selector: string) => {
        const tab = await session.wait(selector)
        const selected = selector + '[aria-selected="true"]'
        if (!(await session.find(selected))) await tab.click()
        await session.wait(selected)
      }
      // The recent row left Workspaces selected. A switch keeps that view.
      await showTab('[role="tab"][aria-label="Explorer"]')
      // A switch writes the backup. It still has the same draft.
      await switchWorkspace(session, 'recover-from')
      await opened(session, 'recover-from')
      await switchWorkspace(session, 'recover-folder')
      await review()
      await action('Discard…')
      await action('Discard draft')
      await checkEmpty()
      await action('Discard…')
      await action('Discard draft')
      await dismissed()
      await until(
        async () =>
          !(await session.findText(
            '[data-slot="status-notice"] button',
            'Review drafts',
          )),
        'the confirmed discard reaches the backup',
      )
      await switchWorkspace(session, 'recover-from')
      await opened(session, 'recover-from')
      await showTab(workspaceTab)
      await until(async () => {
        const row = await session.find(
          localRows + '[data-key$="recover-folder"]',
        )
        return (
          row &&
          !(await session.findText(
            localRows + '[data-key$="recover-folder"]',
            'unsaved edit',
          ))
        )
      }, 'the folder can leave the recent workspaces')
      assert.equal(existsSync(folder), false)
      assert.equal(
        readFileSync(join(moved, 'empty.txt'), 'utf8'),
        'remove this line',
      )
      assert.equal(
        readFileSync(join(moved, 'notes.md'), 'utf8'),
        '# recover-folder\n',
      )
    } finally {
      await session.close()
      if (existsSync(moved)) renameSync(moved, folder)
    }
  },
)

test(
  'Open folder restores a draft in the same window before the file opens again',
  { skip: !app || process.platform !== 'win32', timeout },
  async (t) => {
    // Use a private engine so the test can release the directory before
    // moving it. Only the native picker is outside WebDriver.
    const profile = join(base, 'same-window')
    const env = runEnvironment(profile)
    t.after(() => stopRun([], profile, app!))
    // The picker needs a start folder in the disposable profile.
    for (const name of ['Desktop', 'Documents'])
      mkdirSync(join(env.USERPROFILE!, name), { recursive: true })
    const folder = project('return-here', env.VVORKFLOW_ROOT)
    const other = project('return-from', env.VVORKFLOW_ROOT)
    const moved = join(profile, 'moved-folder')
    const edit = 'unsaved in the original window'
    const text = () => session.findText('.dv-active-group .cm-content', edit)
    let session = await Session.start(driver, app!, [folder], env)
    try {
      await openFile(session, 'notes.md')
      await (await session.wait('.cm-content')).type(edit)
      await until(text, 'the editor shows the unsaved change')
    } finally {
      await session.close()
    }
    stopRun([], profile, app!)
    await until(async () => {
      renameSync(folder, moved)
      return true
    }, 'the first engine releases the folder')

    session = await Session.start(driver, app!, [other], env)
    try {
      await opened(session, 'return-from')
      await switchWorkspace(session, 'return-here')
      const review = () =>
        session.findText('[data-slot="status-notice"] button', 'Review drafts')
      await until(review, 'the draft is in the backup of the missing folder')
      renameSync(moved, folder)
      const file = await until(
        () => session.findText('[role="menubar"] [role="menuitem"]', 'File'),
        'the menu bar shows',
      )
      await file.click()
      const item = await until(
        () =>
          session.findText('[role="menu"] [role="menuitem"]', 'Open folder…'),
        'the File menu offers Open folder',
      )
      await item.click()
      const picker = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          fileURLToPath(new URL('./open-folder.ps1', import.meta.url)),
          '-Application',
          String(session.app!.pid),
          '-Folder',
          folder,
        ],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true },
      )
      assert.equal(picker.status, 0, String(picker.error ?? picker.stderr))
      await opened(session, 'return-here')
      await until(text, 'the draft returns before the Explorer opens a preview')
      assert.equal(await review(), undefined)
      const row = await until(
        () => session.findText('[role="treeitem"]', 'notes.md'),
        'the original file is in the Explorer',
      )
      await row.click()
      await until(text, 'the preview leaves the draft intact')
      await switchWorkspace(session, 'return-from')
      await opened(session, 'return-from')
      await switchWorkspace(session, 'return-here')
      await until(text, 'the backup keeps the draft after a switch')
      assert.equal(
        await session.run<number>(
          `return [...document.querySelectorAll('.dv-tab')].filter(tab => tab.textContent.includes('notes.md')).length`,
        ),
        1,
      )
      assert.equal(
        readFileSync(join(folder, 'notes.md'), 'utf8'),
        '# return-here\n',
      )
    } finally {
      await session.close()
      if (existsSync(moved)) renameSync(moved, folder)
    }
  },
)

test(
  'a restored draft survives an earlier preview and a second edit remains available for review',
  { skip: !app, timeout },
  async () => {
    // An earlier release could save a preview of the original alongside its
    // unavailable draft. Open this backup directly, as on the first upgrade.
    const folder = project('draft-overlap')
    const worktree = toNamespacedPath(realpathSync.native(folder))
    const hash = (text: string) =>
      createHash('sha256').update(text).digest('hex')
    const saved = (path: string, text: string) => ({
      kind: 'file',
      worktree,
      path,
      editor: {
        anchor: 0,
        head: 0,
        top: 0,
        left: 0,
        draft: { text, expected: hash('on disk') },
      },
    })
    for (const name of ['before.txt', 'both.txt'])
      writeFileSync(join(folder, name), 'on disk')
    const state = {
      groups: [
        {
          active: 0,
          tabs: [
            { kind: 'file', worktree, path: 'before.txt', preview: true },
            saved('both.txt', 'second edit'),
          ],
        },
      ],
      unavailable: [saved('before.txt', 'first edit'), saved('both.txt', '')],
    }
    const dir = join(root, '.vvorkflow', 'state')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, hash(worktree) + '.json'),
      JSON.stringify({ key: worktree, state }),
      { flag: 'wx' },
    )

    for (let start = 0; start < 2; start++) {
      const session = await Session.start(driver, app!, [folder], environment())
      try {
        await opened(session, 'draft-overlap')
        for (const [name, text] of [
          ['before.txt', 'first edit'],
          ['both.txt', 'second edit'],
        ] as const) {
          const tab = await until(
            () => session.findText('.dv-tab', name),
            name + ' opens',
          )
          await tab.click()
          const editor = await until(
            () => session.findText('.dv-active-group .cm-content', text),
            name + ' retains the edit',
          )
          const file = join(folder, name)
          const save = name === 'both.txt'
          assert.equal(
            readFileSync(file, 'utf8'),
            start && save ? text : 'on disk',
          )
          if (save && !start) {
            // The earlier edit must not replace this saved text at restart.
            await editor.click()
            await session.keys([Key.control, 's'])
            await until(
              async () => readFileSync(file, 'utf8') === text,
              'the newer edit is saved',
            )
          }
        }
        const review = await until(
          () =>
            session.findText(
              '[data-slot="status-notice"] button',
              'Review drafts',
            ),
          'the other edit stays in the backup',
        )
        await review.click()
        await session.wait('textarea[aria-label="Draft text"]')
        assert.equal(
          await session.run<string>(
            'return document.querySelector(\'textarea[aria-label="Draft text"]\').value',
          ),
          '',
        )
        await (
          await until(
            () => session.findText('[role="dialog"] button', 'Close'),
            'close the review without discarding the draft',
          )
        ).click()
        await until(
          async () =>
            !(await session.find('textarea[aria-label="Draft text"]')),
          'the review closes',
        )
      } finally {
        await session.close()
      }
    }
  },
)

/** The phases of a switch of the workspace, in their order. */
const phases = ['start', 'read', 'claim', 'open', 'flush', 'show', 'render']

/**
 * Switches to the recent workspace `name` with Switch workspace, and waits
 * for the first paint after the window shows it.
 *
 * @returns The time of each phase of the switch, in ms, from its marks.
 */
async function switchWorkspace(session: Session, name: string) {
  await session.keys([Key.control, 'r'])
  const choices = await session.wait(
    '[role="combobox"][aria-label="Switch workspace"]',
  )
  await choices.type(name)
  await until(
    async () =>
      (
        await session.run<string>(
          `return document.querySelector('[role="listbox"] [role="option"]')?.textContent ?? ''`,
        )
      ).startsWith(name) || undefined,
    `${name} is the first choice`,
  )
  await choices.type(Key.return)
  const at = await until(async () => {
    const marks = await session.run<Record<string, number>>(
      `return Object.fromEntries(performance.getEntriesByType('mark')
         .filter((mark) => mark.name.startsWith('workspace switch: '))
         .map((mark) => [mark.name.slice('workspace switch: '.length), mark.startTime]))`,
    )
    return marks.render! > marks.start! ? marks : undefined
  }, `the first paint after the switch to ${name}`)
  for (const [index, phase] of phases.entries())
    if (index > 0)
      assert.ok(at[phase]! >= at[phases[index - 1]!]!, JSON.stringify(at))
  return Object.fromEntries(
    phases
      .slice(1)
      .map((phase, index) => [
        phase,
        Math.round((at[phase]! - at[phases[index]!]!) * 10) / 10,
      ]),
  )
}

// Each switch of the workspace marks the end of each of its phases (User
// Timing), so that the log of a run gives their times
// (docs/architecture/workspaces.md, "Workspace switches", rule 4).
test(
  'a switch of the workspace marks its phases, and its progress goes when it ends',
  { skip: !app, timeout },
  async () => {
    const from = project('switch-from')
    const to = project('switch-to')
    // The first start makes the target a recent workspace.
    let session = await Session.start(driver, app!, [to], environment())
    try {
      await opened(session, 'switch-to')
    } finally {
      await session.close()
    }
    session = await Session.start(driver, app!, [from], environment())
    try {
      await opened(session, 'switch-from')
      for (const name of ['switch-to', 'switch-from']) {
        const times = await switchWorkspace(session, name)
        await opened(session, name)
        console.log(
          `The phases of the switch to ${name}, in ms: ${JSON.stringify(times)}`,
        )
      }
      assert.deepEqual(
        await session.run<unknown>(
          `return {
             status: document.querySelector('[data-slot="status-notice"] [role="status"]')?.textContent ?? null,
             busy: document.querySelector('main[aria-label="Editor"]')?.getAttribute('aria-busy') ?? null,
           }`,
        ),
        { status: '', busy: null },
      )
    } finally {
      await session.close()
    }
  },
)

/** The titles of the tabs of the active group, in the order of the strip. */
const strip = (session: Session) =>
  session.run<string[]>(
    `return [...document.querySelectorAll('.dv-active-group [role="tab"]')].map((tab) => tab.textContent)`,
  )

/** Whether the input of the terminal of the active tab has the keyboard focus. */
const inTerminal = (session: Session) =>
  session.run<boolean>(
    `return document.activeElement?.matches('.dv-active-group textarea[aria-label="Terminal input"]') ?? false`,
  )

// The keys of Next tab and Previous tab (docs/architecture/workbench.md,
// "Tabs") in the webview of the app, which the screen stories do not use:
// WebView2 and WebKitGTK give them to the page, also from a terminal.
test(
  'the keys of the tabs move along the strip in the webview of the app, also from a terminal',
  { skip: !app, timeout },
  async () => {
    const folder = project('tab-keys')
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'notes.md')
      const { title: terminal } = await runInNewTerminal(
        session,
        printLine('-tabs'),
        '42-tabs',
      )
      const tabs = await strip(session)
      assert.ok(tabs.includes(terminal) && tabs.length >= 2, String(tabs))
      let at = tabs.indexOf(terminal)
      for (const [name, keys, step] of [
        ['Ctrl+Tab', [Key.control, Key.tab], 1],
        ['Ctrl+PageDown', [Key.control, Key.pageDown], 1],
        ['Ctrl+Shift+Tab', [Key.control, Key.shift, Key.tab], -1],
        ['Ctrl+PageUp', [Key.control, Key.pageUp], -1],
      ] as const) {
        // Once around the strip: each key starts from each tab, also from
        // the terminal, whose input has the focus.
        for (const _ of tabs) {
          const from = tabs[at]
          at = (at + step + tabs.length) % tabs.length
          await session.keys([...keys])
          await until(
            async () => (await activeTitle(session)) === tabs[at],
            `${name} moves from ${from} to ${tabs[at]}`,
          ).catch(async (thrown: unknown) => {
            throw new Error(`${String(thrown)}: ${await describe(session)}`)
          })
          if (tabs[at] === terminal)
            await until(
              () => inTerminal(session),
              `the input of ${terminal} has the focus after ${name}`,
            )
        }
      }
      // Move tab left and Move tab right, from the terminal, which keeps the
      // keyboard.
      const step = at > 0 ? -1 : 1
      const name = step < 0 ? 'Ctrl+Shift+PageUp' : 'Ctrl+Shift+PageDown'
      const moved = [...tabs]
      moved.splice(at, 1)
      moved.splice(at + step, 0, terminal)
      await session.keys([
        Key.control,
        Key.shift,
        step < 0 ? Key.pageUp : Key.pageDown,
      ])
      await until(
        async () => (await strip(session)).join('\n') === moved.join('\n'),
        `${name} gives ${moved.join(', ')}`,
      ).catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${await describe(session)}`)
      })
      await until(
        () => inTerminal(session),
        `the input of ${terminal} keeps the focus after ${name}`,
      )
    } finally {
      await session.close()
    }
  },
)

/** The longest time of the report of a flood that did not end. */
const REPORT_TIME = 10_000

/**
 * The output of a program, with a deadline and a small limit, or none when
 * it fails in any way.
 */
const capture = (file: string, args: string[], stop: AbortSignal) =>
  new Promise<string | undefined>((resolve) => {
    execFile(
      file,
      args,
      {
        timeout: 5_000,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        signal: stop,
      },
      (failed, stdout) => resolve(failed ? undefined : stdout),
    )
  })

/** The role of a process by the name of its program. */
function role(program: string): string {
  const name = program.toLowerCase().replace(/\.exe$/, '')
  if (name.startsWith('vvorkflow-serve')) return 'engine'
  if (name === 'openconsole' || name === 'conhost') return 'console host'
  if (['cmd', 'pwsh', 'powershell', 'bash', 'sh', 'dash', 'zsh'].includes(name))
    return 'shell'
  if (name === 'node') return 'node'
  return 'other'
}

/**
 * The processes that tell where a flood stopped: each engine of the run and
 * each process under it, at most 40, with its parent, its role and its start.
 * The report never gives the arguments of a process, which can hold a token.
 * It targets Windows, where the flood failed: `engineIds` reads the pipe
 * records of Windows, so on another system the report says "no engine".
 */
async function floodProcesses(stop: AbortSignal): Promise<string> {
  const engines = engineIds(base)
  if (!engines.length) return 'no engine'
  const output =
    process.platform === 'win32'
      ? await capture(
          'pwsh',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2:HH:mm:ss} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate, $_.Name }",
          ],
          stop,
        )
      : await capture('ps', ['-eo', 'pid=,ppid=,etimes=,comm='], stop)
  if (output === undefined) return 'the list of processes is not available'
  const rows = output
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 4)
    .map(([id, parent, start, ...program]) => ({
      id: Number(id),
      parent: Number(parent),
      start: process.platform === 'win32' ? `at ${start}` : `${start} s ago`,
      role: role(program.join(' ')),
    }))
  const run = new Set(engines)
  for (let more = true; more;) {
    more = false
    for (const row of rows)
      if (!run.has(row.id) && run.has(row.parent)) {
        run.add(row.id)
        more = true
      }
  }
  return (
    rows
      .filter((row) => run.has(row.id))
      .slice(0, 40)
      .map((row) => `${row.id} < ${row.parent} ${row.role}, ${row.start}`)
      .join('\n') || 'none'
  )
}

/** The counts of the active terminal: never its text. */
const SCREEN_COUNTS = `const text = document.querySelector('.dv-active-group .xterm-rows')?.textContent ?? ''
return { characters: text.length, x: (text.match(/x/g) ?? []).length }`

/** The count of the tabs and of the terminals of the window. */
const TAB_COUNTS = `return {
  tabs: document.querySelectorAll('[role="tab"]').length,
  terminals: document.querySelectorAll('textarea[aria-label="Terminal input"]').length,
}`

/**
 * Why a terminal of the flood test stays, in at most `REPORT_TIME`: the
 * counts of its screen, and again 2 s later, to tell output that still
 * comes; the counts of the tabs; the processes of the run; and facts of the
 * engine logs. The report holds counts, roles and times only, so no token
 * or text of a terminal reaches the log of the run.
 */
async function floodState(session: Session): Promise<string> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), REPORT_TIME)
  const ended = new Promise<undefined>((resolve) =>
    stop.signal.addEventListener('abort', () => resolve(undefined)),
  )
  const read = <T>(script: string) =>
    session.runUntil<T>(stop.signal, script).catch(() => undefined)
  type Screen = { characters: number; x: number }
  const shown = (screen: Screen | undefined) =>
    screen ? `${screen.characters} characters, ${screen.x} x` : 'unknown'
  try {
    const first = await read<Screen>(SCREEN_COUNTS)
    await Promise.race([
      new Promise((resolve) => setTimeout(resolve, 2_000)),
      ended,
    ])
    const later = await read<Screen>(SCREEN_COUNTS)
    const tabs = await read<{ tabs: number; terminals: number }>(TAB_COUNTS)
    // The list starts only within the time of the report, and the abort
    // ends a list on its way.
    const processes = stop.signal.aborted
      ? undefined
      : await Promise.race([floodProcesses(stop.signal), ended])
    return [
      `screen: ${shown(first)}; 2 s later: ${shown(later)}`,
      `tabs: ${tabs ? `${tabs.tabs}, terminals ${tabs.terminals}` : 'unknown'}`,
      `processes at ${new Date().toISOString()}:\n${processes ?? 'not listed in the time of the report'}`,
      engineLogFacts(base),
    ].join('\n')
  } finally {
    clearTimeout(timer)
    stop.abort()
  }
}

test(
  'a terminal that closes during large output leaves the stream of the window going',
  { skip: !app, timeout },
  async () => {
    const folder = project('flood')
    const session = await Session.start(driver, app!, [folder], environment())
    const input = '.dv-active-group textarea[aria-label="Terminal input"]'
    let passed = false
    try {
      // A file tab stays open when the terminal tabs close.
      await openFile(session, 'notes.md')
      // Each shell prints 16 MiB and ends, so that its tab closes while its
      // terminal has output that it did not take yet.
      for (let round = 1; round <= 2; round++) {
        await ready(session)
        await newTerminal(session)
        await typeInTerminal(
          session,
          `node -e "const b=Buffer.alloc(1<<20,120);for(let i=0;i<16;i++)process.stdout.write(b)" && exit`,
        )
        await until(
          async () => !(await session.find(input)),
          `the terminal of round ${round} closes`,
          60_000,
        ).catch(async (thrown: unknown) => {
          // The report goes to the output of the test; the timeout stays
          // the error, with its stack, also when the report fails.
          const report = await floodState(session).catch(
            () => 'the report failed',
          )
          console.log(`# the terminal of round ${round} stays:\n${report}`)
          throw thrown
        })
      }
      // The stream still brings the answers and the output of a terminal.
      await runInNewTerminal(session, printLine('-after'), '42-after')
      passed = true
    } finally {
      // A failure of the close fails a test that passed, and never takes the
      // place of the first failure of a test that failed.
      await session.close().catch((thrown: unknown) => {
        if (passed) throw thrown
      })
    }
  },
)

/** Waits for the media of the active tab, and tells how it loaded. */
const loaded = (session: Session, tag: 'img' | 'video') =>
  session.runAsync<{ ok: boolean; detail: string }>(
    `
    const done = arguments[arguments.length - 1]
    const element = document.querySelector('.dv-active-group ' + arguments[0])
    const deadline = Date.now() + 15000
    const check = () => {
      if (!element) return done({ ok: false, detail: 'no element' })
      const ok = arguments[0] === 'img'
        ? element.complete && element.naturalWidth > 0
        : element.readyState >= 1 && !element.error
      const failed = arguments[0] === 'img'
        ? element.complete && element.naturalWidth === 0
        : element.error !== null
      if (ok || failed || Date.now() > deadline)
        return done({
          ok,
          detail: JSON.stringify({
            source: element.currentSrc,
            error: element.error?.code ?? null,
            state: element.readyState ?? null,
          }),
        })
      setTimeout(check, 100)
    }
    check()
    `,
    tag,
  )

test(
  'Open reads a large file through its last character without saving a partial file',
  { skip: !app, timeout },
  async () => {
    const folder = project('large-text')
    const file = join(folder, 'large.log')
    const limit = 4 * 1024 * 1024
    const data = Buffer.alloc(limit + 1, 'a'.repeat(127) + '\n')
    data.write('First part')
    data.write('🦊', limit - 3)
    writeFileSync(file, data)
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'large.log')
      const active = '.dv-active-group '
      const reader = active + '[aria-label="Large text file"]'
      const open = await until(
        () =>
          session.findText(
            active + '[aria-label="Open large text file"] button',
            'Open',
          ),
        'Open is available for a file over the text limit',
      )
      assert.equal(
        await session.findText(active + 'button', 'Try again'),
        undefined,
      )
      await open.click()
      const content = reader + ' [aria-label="File content"]'
      await until(
        () => session.findText(content, 'First part'),
        'the first part shows',
      )
      await (await session.wait(reader + ' [aria-label="Last part"]')).click()
      await until(
        () => session.findText(content, '🦊'),
        'the last part includes the whole character',
      )
      assert.equal(await session.find(active + '.cm-content'), undefined)
      await session.keys([Key.control, 's'])
      assert.equal(readFileSync(file).equals(data), true)
      writeFileSync(file, Buffer.concat([data, Buffer.from(' end')]))
      await until(
        () => session.findText(reader + ' [role="alert"]', 'changed on disk'),
        'the old part stays with a notice',
      )
      await (await session.wait(reader + ' [aria-label="Reload"]')).click()
      await until(
        () => session.findText(content, '🦊 end'),
        'Reload reopens the same part',
      )
      writeFileSync(
        file,
        Buffer.concat([data, Buffer.alloc(65536, 65), Buffer.from('New end')]),
      )
      await until(
        () => session.findText(reader + ' [role="alert"]', 'changed on disk'),
        'the log grew past the previous end',
      )
      await (await session.wait(reader + ' [aria-label="Last part"]')).click()
      await until(
        () => session.findText(content, 'New end'),
        'Last part finds the current end after the log grows',
      )
      writeFileSync(file, 'Short again')
      await until(
        () => session.findText(active + '.cm-content', 'Short again'),
        'the file is small enough to edit',
      )
    } finally {
      await session.close()
    }
  },
)

test(
  'an image and a video of one part open from the scheme of the app',
  { skip: !app, timeout },
  async () => {
    const folder = project('media')
    const media = new URL('../fixtures/media/', import.meta.url)
    copyFileSync(new URL('photo.jpg', media), join(folder, 'photo.jpg'))
    copyFileSync(new URL('clip.webm', media), join(folder, 'clip.webm'))
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'photo.jpg')
      await session.wait('.dv-active-group img')
      const image = await loaded(session, 'img')
      assert.ok(image.ok, `the image loads: ${image.detail}`)
      await openFile(session, 'clip.webm')
      await session.wait('.dv-active-group video')
      const clip = await loaded(session, 'video')
      assert.ok(clip.ok, `the video loads: ${clip.detail}`)
    } finally {
      await session.close()
    }
  },
)

test(
  'the built-in Office preview opens slides and a sheet with the worker policy of the app core',
  { skip: !app, timeout },
  async () => {
    const folder = project('office-preview')
    const fixtures = new URL('../fixtures/media/', import.meta.url)
    const files = ['slides.pptx', 'report.xlsx']
    for (const name of files)
      copyFileSync(new URL(name, fixtures), join(folder, name))
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'slides.pptx')
      const view = '[aria-label="Page view"]'
      await session.wait(view + ' canvas[aria-label="Page 1"]')
      await session.keys([Key.right])
      await session.wait(view + ' canvas[aria-label="Page 2"]')
      await (await session.wait('button[aria-label="Two pages"]')).click()
      await session.wait(view + ' canvas[aria-label="Page 1"]')
      await session.wait(
        view + ' canvas[aria-current="page"][aria-label="Page 2"]',
      )
      await openFile(session, 'report.xlsx')
      await session.wait('select[aria-label="Sheet"] option')
      assert.deepEqual(
        await session.run<string[]>(
          `return [...document.querySelectorAll('select[aria-label="Sheet"] option')].map(item => item.textContent)`,
        ),
        ['서울 지점', 'More numbers'],
      )
      await session.keys([Key.down])
      await until(
        () => session.findText('[aria-label="Spreadsheet preview"] p', 'Month'),
        'the next cell is selected from the keyboard',
      )
      for (const name of files)
        assert.deepEqual(
          readFileSync(join(folder, name)),
          readFileSync(new URL(name, fixtures)),
        )
    } finally {
      await session.close()
    }
  },
)

test(
  'the Markdown preview draws math, Mermaid and DOT with the worker policy of the app core',
  { skip: !app, timeout },
  async () => {
    const folder = project('formulas')
    const fence = '```'
    const dot = 'digraph Build { edit -> test; test -> test [label="Retry"] }'
    writeFileSync(
      join(folder, 'math.md'),
      `# Math\n\n$$\\frac{a}{b}$$\n\n${fence}mermaid\nflowchart LR\n  A --> B\n${fence}\n\n` +
        `${fence}dot\n${dot}\n${fence}\n`,
    )
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'math.md')
      await session.keys([Key.control, Key.shift, 'v'])
      // The worker draws nothing without its policy, which only the app core
      // gives here (src-tauri/src/worker_policy.rs).
      await session.wait('[aria-label="Markdown preview"] math mfrac')
      await session.wait('[aria-label="Markdown preview"] img[alt="Diagram"]')
      await until(
        () =>
          session.run<boolean>(
            `const image = document.querySelector('[aria-label="Markdown preview"] img[alt="Build"]')
             return !!image && image.complete && image.naturalWidth > 0`,
          ),
        'the WebView decodes the DOT picture',
      )
      // Keep the system clipboard of a developer out of this check.
      if (
        process.platform === 'win32' &&
        process.env.GITHUB_ACTIONS === 'true' &&
        process.env.VVORKFLOW_SYSTEM_INPUT === '1'
      ) {
        const group = '[role="group"]:has(img[alt="Build"])'
        const point = await session.run<{ x: number; y: number }>(
          `const box = document.querySelector('img[alt="Build"]').getBoundingClientRect()
           return { x: box.left + box.width / 2, y: box.top + box.height / 2 }`,
        )
        await session.pointAt(point.x, point.y)
        await (
          await session.wait(group + ' button[aria-label="Copy source"]')
        ).click()
        await session.wait(group + ' button[aria-label="Copied"]')
        const clipboard = spawnSync(
          'pwsh',
          [
            '-NoProfile',
            '-Sta',
            '-Command',
            '[Console]::Write((Get-Clipboard -Raw))',
          ],
          { encoding: 'utf8', timeout: 10000 },
        )
        assert.equal(
          clipboard.status,
          0,
          String(clipboard.error ?? clipboard.stderr),
        )
        assert.equal(clipboard.stdout, dot)
      }
    } finally {
      await session.close()
    }
  },
)

test(
  'a video of more than one part plays and seeks from the scheme of the app',
  { skip: !app || !video, timeout },
  async () => {
    const folder = project('video')
    copyFileSync(video!, join(folder, 'long.webm'))
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await openFile(session, 'long.webm')
      await session.wait('video')
      const played = await session.runAsync<{
        error: number | null
        time: number
        duration: number
        vp9: string
        source: string
      }>(`
        const done = arguments[arguments.length - 1]
        const video = document.querySelector('video')
        const next = (name) =>
          new Promise((resolve) => video.addEventListener(name, resolve, { once: true }))
        ;(async () => {
          if (video.readyState < 1)
            await Promise.race([next('loadedmetadata'), next('error')])
          const vp9 = video.canPlayType('video/webm; codecs="vp9"')
          const source = video.currentSrc
          if (video.error) return done({ error: video.error.code, time: 0, duration: 0, vp9, source })
          video.currentTime = video.duration * 0.8
          await Promise.race([next('seeked'), next('error')])
          done({ error: video.error?.code ?? null, time: video.currentTime, duration: video.duration, vp9, source })
        })()
      `)
      assert.equal(played.error, null, JSON.stringify(played))
      assert.ok(played.duration > 0)
      assert.ok(played.time > played.duration * 0.7)
    } finally {
      await session.close()
    }
  },
)

/**
 * A page for the browser panel, which tells the server of the test its size
 * and its visibility at each change.
 */
const page = `<!doctype html>
<meta charset="utf-8">
<title>vv page</title>
<script>
  const tell = () =>
    fetch('/state?' + new URLSearchParams({
      width: innerWidth,
      height: innerHeight,
      visibility: document.visibilityState,
    }))
  addEventListener('load', tell)
  addEventListener('resize', tell)
  document.addEventListener('visibilitychange', tell)
</script>`

/** The size and the visibility of a page, as it tells them. */
interface PageState {
  width: number
  height: number
  visibility: string
}

test(
  'a page of the browser panel covers its tab, and hides under a dialog',
  { skip: !app, timeout },
  async () => {
    const states: PageState[] = []
    const server = createWebServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/state') {
        states.push({
          width: Number(url.searchParams.get('width')),
          height: Number(url.searchParams.get('height')),
          visibility: url.searchParams.get('visibility') ?? '',
        })
        response.end()
        return
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.end(page)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const last = () => states.at(-1)
    const session = await Session.start(
      driver,
      app!,
      [project('browser')],
      environment(),
    )
    try {
      await opened(session, 'browser')
      const palette = async () => {
        await session.keys([Key.control, Key.shift, 'p'])
        return session.wait('[role="dialog"] input')
      }
      await (await palette()).type(`New browser tab${Key.enter}`)
      const field = await session.wait(
        '.dv-active-group input[aria-label="Address"]',
      )
      await field.type(`http://127.0.0.1:${port}/${Key.enter}`)

      // The page has the size of the area of its tab, under the address bar.
      // The page can take the focus, and then no group of tabs is active.
      const area = () =>
        session.run<{ width: number; height: number; document?: string }>(
          `const field = document.querySelector('input[aria-label="Address"]')
          if (!field) return { width: 0, height: 0, document: location.href }
          const { width, height } = field.parentElement.nextElementSibling.getBoundingClientRect()
          return { width, height }`,
        )
      await until(async () => {
        const state = last()
        const { width, height } = await area()
        return (
          state?.visibility === 'visible' &&
          Math.abs(state.width - width) <= 1 &&
          Math.abs(state.height - height) <= 1
        )
      }, 'the page covers the area of its tab').catch(
        async (thrown: unknown) => {
          throw new Error(
            `${String(thrown)}: ${JSON.stringify({ page: last(), area: await area() })}`,
          )
        },
      )

      // A dialog of the window hides the page, which stays over the web UI.
      await field.click()
      await palette()
      await until(
        async () => last()?.visibility === 'hidden',
        'the page hides under the command palette',
      )
      await session.keys([Key.escape])
      await until(
        async () => last()?.visibility === 'visible',
        'the page shows again',
      )
    } finally {
      await session.close()
      server.close()
    }
  },
)

test(
  'the File menu of the title bar opens a terminal',
  { skip: !app, timeout },
  async () => {
    const session = await Session.start(
      driver,
      app!,
      [project('menu')],
      environment(),
    )
    try {
      await opened(session, 'menu')
      const file = await until(
        () => session.findText('[role="menubar"] [role="menuitem"]', 'File'),
        'the menu bar shows',
      )
      await file.click()
      const item = await until(
        () =>
          session.findText('[role="menu"] [role="menuitem"]', 'New terminal'),
        'the File menu opens',
      )
      await item.click()
      await session.wait(
        '.dv-active-group textarea[aria-label="Terminal input"]',
      )
    } finally {
      await session.close()
    }
  },
)

test(
  'Help > About vvorkflow shows the version of the build and its third-party licenses',
  { skip: !app, timeout },
  async () => {
    const server =
      process.platform === 'win32' ? 'vvorkflow-server.exe' : 'vvorkflow-server'
    const result = spawnSync(join(dirname(app!), server), ['--version'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    const output = /^vvorkflow-server (\S+)$/.exec(result.stdout.trim())
    assert.ok(output, result.stdout)
    const label = output[1]
    const session = await Session.start(
      driver,
      app!,
      [project('about')],
      environment(),
    )
    try {
      await opened(session, 'about')
      const help = await until(
        () => session.findText('[role="menubar"] [role="menuitem"]', 'Help'),
        'the menu bar shows',
      )
      await help.click()
      const item = await until(
        () =>
          session.findText(
            '[role="menu"] [role="menuitem"]',
            'About vvorkflow',
          ),
        'the Help menu opens',
      )
      await item.click()
      await session.wait('[role="dialog"][data-open] dl')
      const text = await session.run<string>(
        `return document.querySelector('[role="dialog"][data-open]').innerText`,
      )
      assert.equal(/Version\s+(\S+)/.exec(text)?.[1], label, text)
      assert.equal(/Engine\s+(\S+), protocol \d+/.exec(text)?.[1], label, text)
      assert.match(
        text,
        process.platform === 'win32' ? /WebView2 \d/ : /WebKitGTK/,
      )
      // The app core reads the notices from its bundle: a build without
      // cargo-about, as on CI, has a note in their place.
      const licenses = await until(
        () =>
          session.findText(
            '[role="dialog"][data-open] button',
            'Third-party licenses',
          ),
        'About shows Third-party licenses',
      )
      await licenses.click()
      await until(
        () =>
          session.run<boolean>(
            `return [...document.querySelectorAll('[role="dialog"][data-open]')].some((dialog) => /Third-party software in vvorkflow|has no third-party notices/.test(dialog.innerText))`,
          ),
        'the third-party licenses show',
      )
    } finally {
      await session.close()
    }
  },
)

/** A free port of `127.0.0.1`. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('The system gave no port.')),
      )
    })
  })
}

/** Whether a process runs: a process that ended and waits for its parent does not. */
function alive(pid: number): boolean {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z'
    } catch {
      return false
    }
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Ends a process that the tests started, and waits until it ends. */
async function endProcess(pid: number) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/PID', String(pid)])
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // The process ended.
    }
  }
  await until(async () => !alive(pid), `the process ${pid} ends`)
}

/** The conversation of the fake agent, as Claude Code names it. */
const conversation = '33333333-3333-4333-8333-333333333333'

/**
 * A fake agent for a terminal of a workspace: it registers as Claude Code
 * does at its start, opens a file of its project and launches a shell
 * through `vv ide` (docs/architecture/workbench.md, "IDE actions of
 * agents"), and writes each answer to `answers`.
 */
const fakeAgent = (
  answers: string,
) => `import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const env = { ...process.env, CLAUDE_CODE_SESSION_ID: '${conversation}' }
const run = (args, input) => {
  const done = spawnSync(process.env.VVORKFLOW_CLI, args, { env, input, encoding: 'utf8' })
  return { args, status: done.status, out: done.stdout, err: done.stderr }
}
const start = { hook_event_name: 'SessionStart', session_id: '${conversation}' }
const answered = [
  run(['agent', 'hook', 'claude'], JSON.stringify(start)),
  run(['ide', 'open', 'notes.md:1:3']),
  run(['ide', 'launch', 'shell']),
]
writeFileSync(${JSON.stringify(answers)}, JSON.stringify(answered))
console.log('agent ' + 'done')
`

/**
 * The tabs of the editor area: the panel id and the title of each one, and
 * whether it is the active one.
 */
const editorTabs = (session: Session) =>
  session.run<{ panel: string; title: string; active: boolean }[]>(
    `return [...document.querySelectorAll('.dv-tab')].map((tab) => ({
      panel: tab.dataset.tabPanelId,
      title: tab.textContent.trim(),
      active: tab.classList.contains('dv-active-tab'),
    }))`,
  )

test(
  'an agent opens a file and a terminal behind its own terminal, which keeps the keyboard',
  { skip: !app, timeout },
  async () => {
    const folder = project('agent-actions')
    const answers = join(base, 'agent-answers.json')
    const agent = join(base, 'agent.mjs')
    writeFileSync(agent, fakeAgent(answers))
    const session = await Session.start(driver, app!, [folder], environment())
    try {
      await opened(session, 'agent-actions')
      // The owner lets agents launch a shell (docs/architecture/limits.md).
      const policy = await session.runAsync<string>(
        `const done = arguments[arguments.length - 1]
        const params = { enabled: true, maxConcurrent: 1, profiles: { shell: { enabled: true } } }
        window.__TAURI_INTERNALS__
          .invoke('request', { request: { method: 'agent.setLaunchPolicy', params } })
          .then(() => done('set'), (error) => done(JSON.stringify(error)))`,
      )
      assert.equal(policy, 'set')
      // The tab of the agent by its panel id: cmd.exe gives the tab its own
      // title again when the agent ends.
      const { panel: caller } = await runInNewTerminal(
        session,
        `node "${agent}"`,
        'agent done',
      )
      const answered = JSON.parse(readFileSync(answers, 'utf8')) as {
        status: number
        out: string
      }[]
      const said = JSON.stringify(answered)
      assert.equal(answered[0]?.status, 0, said)
      assert.match(answered[1]?.out ?? '', /"opened":\s*true/, said)
      assert.match(answered[2]?.out ?? '', /"launched":\s*true/, said)

      // Both tabs open behind the terminal of the agent, which stays the
      // active tab: Welcome, the agent, the file and the launched shell.
      const tabs = await until(async () => {
        const all = await editorTabs(session)
        return all.length === 4 ? all : undefined
      }, 'the tabs of the agent open').catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${await describe(session)}`)
      })
      assert.deepEqual(
        tabs.filter((tab) => tab.active).map((tab) => tab.panel),
        [caller],
        JSON.stringify(tabs),
      )
      assert.ok(
        tabs.some((tab) => tab.title === 'notes.md' && !tab.active),
        JSON.stringify(tabs),
      )
      await until(
        () =>
          session.findText(
            '[data-slot="status-notice"]',
            'claude started a terminal',
          ),
        'the status bar tells the launch',
      )

      // The keyboard stays in the terminal of the agent, which runs the next
      // line.
      const focus = await session.run<string>(
        `const input = document.activeElement
        return input?.getAttribute('aria-label') === 'Terminal input' &&
          input.closest('.dv-active-group') ? 'terminal' : String(input?.outerHTML).slice(0, 120)`,
      )
      assert.equal(focus, 'terminal')
      await typeInTerminal(session, printLine('-kept'))
      await until(
        async () => (await screen(session)).includes('42-kept'),
        'the terminal of the agent runs the next line',
      )
      assert.equal(await activePanel(session), caller)
    } finally {
      await session.close()
    }
  },
)

// The Linux app job runs in a new D-Bus session under Xvfb with no tray
// host. Observe the actual app before ending the WebDriver session, since
// the driver can stop the app itself.
test(
  'without a tray host the last window exits the app and leaves its engine running',
  { skip: !app || process.platform !== 'linux' || !process.env.CI, timeout },
  async () => {
    const folder = project('no-tray-host')
    const session = await Session.start(driver, app!, [folder])
    try {
      await opened(session, 'no-tray-host')
      const pidOf = (program: string) => {
        const expected = realpathSync(program)
        const pid = readdirSync('/proc').find((id) => {
          try {
            return (
              /^\d+$/.test(id) &&
              realpathSync(`/proc/${id}/exe`) === expected &&
              readFileSync(`/proc/${id}/environ`, 'utf8')
                .split('\0')
                .includes(`XDG_RUNTIME_DIR=${join(base, 'run')}`)
            )
          } catch {
            return false
          }
        })
        assert.ok(pid, `the test started ${program}`)
        return Number(pid)
      }
      const desktop = pidOf(app!)
      const engine = pidOf(join(dirname(app!), 'vvorkflow-server'))
      await session.run(
        `setTimeout(() => window.__TAURI_INTERNALS__.invoke('plugin:window|destroy'), 100)`,
      )
      await until(
        async () => !alive(desktop),
        'the app exits without a tray host',
      )
      assert.ok(alive(engine), 'the local engine outlives the app')
    } finally {
      await session.close().catch(() => undefined)
    }
  },
)

/** Delay the remote engine's replies without changing its saved address.
 * The local engine, desktop and transport are the real programs. */
async function remoteGate(port: number) {
  const connections = new Set<Socket>()
  let held = false
  const proxy = createServer((client) => {
    const upstream = connect(port, '127.0.0.1')
    connections.add(upstream)
    const end = () => {
      connections.delete(upstream)
      client.destroy()
      upstream.destroy()
    }
    client.on('error', end).on('close', end)
    upstream.on('error', end).on('close', end)
    client.pipe(upstream)
    upstream.pipe(client)
    if (held) upstream.pause()
  })
  await new Promise<void>((resolve, reject) => {
    proxy.on('error', reject)
    proxy.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (proxy.address() as AddressInfo).port,
    hold(value: boolean) {
      held = value
      for (const upstream of connections) {
        if (held) upstream.pause()
        else upstream.resume()
      }
    },
    /** Ends each connection, as a network that is gone for a moment. */
    drop() {
      for (const upstream of connections) upstream.destroy()
    },
    close() {
      for (const socket of connections) socket.destroy()
      proxy.close()
    },
  }
}

/** Only the local engine of this run, excluding the separate remote. */
function localProcess() {
  if (process.platform === 'win32') return engineIds(base).filter(alive).sort()
  const expected = realpathSync(join(dirname(app!), 'vvorkflow-server'))
  return readdirSync('/proc')
    .filter((id) => {
      try {
        return (
          /^\d+$/.test(id) &&
          realpathSync('/proc/' + id + '/exe') === expected &&
          readFileSync('/proc/' + id + '/environ', 'utf8')
            .split('\0')
            .includes('XDG_RUNTIME_DIR=' + join(base, 'run'))
        )
      } catch {
        return false
      }
    })
    .map(Number)
    .sort()
}

const workspaceTab = 'button[role="tab"][aria-label="Workspaces"]'
const localRows = '[role="listbox"][aria-label="Local engine"] [role="option"]'
const farRows = '[role="listbox"][aria-label="Far box"] [role="option"]'

// The old document can show the new engine as soon as the claims change.
// Wait for its replacement before a click can land in the old activity bar.
async function switchEngine(session: Session, action: Element, name: string) {
  await session.run(
    `document.documentElement.setAttribute('data-before-switch', '')`,
  )
  await action.click()
  await until(
    () =>
      session.findText(
        'html:not([data-before-switch]) [aria-label="Status"] button',
        name,
      ),
    `the new document shows ${name} in the status bar`,
  )
}

async function showRemoteFile(session: Session) {
  const tab = 'button[role="tab"][aria-label="Explorer"]'
  // Clicking the selected tab closes the side bar.
  const selected = tab + '[aria-selected="true"]'
  const explorer = await session.wait(tab)
  if (!(await session.find(selected))) await explorer.click()
  await session.wait(selected)
  await until(
    () => session.findText('[role="treeitem"]', 'far.md'),
    'the file of the remote engine shows in the Explorer',
  )
}

/** Observe the very first commit of the reopened view and the next frames.
 * A fast answer must not hide an empty frame from the test. */
async function checkWarmRows(session: Session) {
  // Wait for the tab and attach the observer in one script.
  const frames = await until(
    () =>
      session.runAsync<boolean[] | null>(
        `
    const [tab, local, far, done] = arguments
    const button = document.querySelector(tab)
    if (!button) {
      done(null)
      return
    }
    const samples = []
    function check() {
      const view = document.querySelector('[role="tabpanel"][aria-label="Workspaces"]')
      if (!view) return false
      const good = (selector,name) => {
        const rows = [...view.querySelectorAll(selector)]
        const section = rows[0]?.closest('section')
        return rows.some(row=>row.textContent.includes(name)) &&
          section?.querySelector('h3 button span:last-child')?.textContent.trim() === String(rows.length) &&
          !section.querySelector('[aria-busy="true"], .animate-spin') &&
          !/Reading workspaces|Checking…|Refreshing/.test(section.textContent)
      }
      samples.push(good(local, 'access') && good(far,'remote'))
      return true
    }
    const observer = new MutationObserver(() => { if(check()) observer.disconnect() })
    observer.observe(document.body,{childList:true,subtree:true})
    if (button.getAttribute('aria-selected') !== 'true') button.click()
    else check()
    let left = 6
    let attempts = 60
    function frame() {
      if (check()) --left
      if (left && --attempts) requestAnimationFrame(frame)
      else { observer.disconnect(); done(left ? [] : samples) }
    }
    requestAnimationFrame(frame)
  `,
        workspaceTab,
        localRows,
        farRows,
      ),
    'the Workspaces tab is ready in the new document',
  )
  assert.ok(
    frames.length >= 6 && frames.every(Boolean),
    'both workspace lists and counts on every visible frame: ' +
      JSON.stringify(frames),
  )
}

/** An image of 2 x 2 pixels. */
const IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mNoAAMGCAUAKg4GAQj2DKEAAAAASUVORK5CYII=',
  'base64',
)

/** A file outside the folders of the remote engine opens in a tab from a
 * link of its terminal, which only reads it (docs/architecture/files.md,
 * "Files outside the worktrees"), also after its connection was lost. */
async function openOutsideFiles(
  session: Session,
  outside: string,
  drop: () => void,
) {
  mkdirSync(outside, { recursive: true })
  const path = (name: string) => join(realpathSync.native(outside), name)
  writeFileSync(path('hosts.txt'), 'far text\n')
  writeFileSync(path('plan.md'), '# Far plan\n')
  writeFileSync(path('shot.png'), IMAGE)
  const names = ['hosts.txt', 'plan.md', 'shot.png']
  writeFileSync(
    path('links.cjs'),
    `process.stdout.write('\\x1b[2J\\x1b[H' + ${JSON.stringify([
      ...names.map(path),
      'links-ready',
    ])}.join('\\r\\n') + '\\r\\n')`,
  )
  const { panel } = await runInNewTerminal(
    session,
    `node "${path('links.cjs').replaceAll('\\', '/')}"`,
    'links-ready',
  )
  const show = async (title: string) =>
    (
      await until(
        () => session.findText('[role="tab"][data-tab-panel-id]', title),
        `the tab ${title} is there`,
      )
    ).click()
  const showTerminal = async () =>
    (await session.wait(`[data-tab-panel-id="${panel}"]`)).click()
  /** The text of the active tab, whose rows are not of the terminal. */
  const shown = () =>
    session.run<string>(
      `return document.querySelector('.dv-active-group .cm-content')?.textContent ?? ''`,
    )
  for (const name of names) {
    await showTerminal()
    await pointAtLink(session, path(name))
    await session.clickThere([Key.control])
    await until(
      () => session.findText('[role="tab"][aria-selected="true"]', name),
      `the link opens ${name} in a tab`,
    )
    assert.equal(await session.find('[role="dialog"]'), undefined)
    await until(
      () =>
        session.findText(
          '.dv-active-group p',
          `Read-only: outside the open folders${path(name)}`,
        ),
      `the tab of ${name} tells its path and that it only reads`,
    )
  }
  await until(
    () =>
      session.run<boolean>(
        `const image = document.querySelector('.dv-active-group img[alt="shot.png"]')
         return image?.naturalWidth === 2`,
      ),
    'the image of the remote engine shows',
  )
  await show('plan.md')
  await until(
    async () => (await shown()).includes('# Far plan'),
    'the Markdown file shows',
  )
  await show('hosts.txt')
  await until(
    async () => (await shown()).includes('far text'),
    'the text file shows',
  )

  // The token of the tab ends with its connection, and a read finds the
  // file again.
  drop()
  writeFileSync(path('hosts.txt'), 'far text after the loss\n')
  await until(
    async () => {
      await showTerminal()
      await show('hosts.txt')
      await pause(500)
      return (await shown()).includes('far text after the loss')
    },
    'the tab reads its file again after the connection was lost',
    60_000,
  )
  assert.equal(
    readFileSync(path('hosts.txt'), 'utf8'),
    'far text after the loss\n',
  )
}

// The engines advertise live rooms to each other. Only the local engine
// has the history of a room that ended before the connection.
async function localRoom(session: Session) {
  const agent = join(base, 'local-room.mjs')
  writeFileSync(
    agent,
    `import { execFileSync } from 'node:child_process'
const id = '44444444-4444-4444-8444-444444444444'
const env = { ...process.env, CLAUDE_CODE_SESSION_ID: id }
const vv = (args, input) => execFileSync(process.env.VVORKFLOW_CLI, args, { env, input })
vv(['agent','hook','claude'], JSON.stringify({hook_event_name:'SessionStart',session_id:id}))
vv(['room','join','local-room'])
vv(['room','leave','local-room'])
console.log('room ' + 'ready')
`,
  )
  await runInNewTerminal(session, `node "${agent}"`, 'room ready')
  await (await session.wait(pagerTab)).click()
  await session.wait(localRoomDetails)
  await until(
    () => session.findText('li', 'local-roomEnded'),
    'the local room shows from history only',
  )
}

const pagerTab = 'button[role="tab"][aria-label="Pager"]'
const localRoomDetails = '[aria-label="local-room details"]'

// Each later start of the app uses the remote engine.
test(
  'a folder of a saved remote engine moves only this window, and the app remembers its engine',
  { skip: !app, timeout },
  async (t) => {
    const far = join(base, 'far')
    mkdirSync(join(far, 'projects', 'remote'), { recursive: true })
    mkdirSync(join(far, 'run'), { recursive: true })
    writeFileSync(join(far, 'projects', 'remote', 'far.md'), '# far\n')
    const port = await freePort()
    const gate = await remoteGate(port)
    const farVersion = '[aria-label="Status"] button[title^="Engine v"]'
    let beforeRestart: number[] = []
    const token = randomBytes(24).toString('hex')
    const server =
      process.platform === 'win32' ? 'vvorkflow-server.exe' : 'vvorkflow-server'
    const engine = spawn(join(dirname(app!), server), [], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...runEnvironment(far),
        VVORKFLOW_REMOTE_PORT: String(port),
        VVORKFLOW_TOKEN: token,
      },
    })
    try {
      await until(() => listens(port), 'the remote engine listens')
      let session = await Session.start(
        driver,
        app!,
        [project('access')],
        environment(),
      )
      try {
        await opened(session, 'access')
        await localRoom(session)
        // Exercise the real webview permissions before changing engines.
        await until(
          () =>
            session.findText('[aria-label="Status"] button', 'Local engine'),
          'the local engine shows in the status bar',
        )
        // Search works at each width of the Settings tab.
        await (await session.wait('button[aria-label="Settings"]')).click()
        await (
          await session.wait('input[aria-label="Search settings"]')
        ).type('Engine connections')
        await until(
          () =>
            session.findText(
              '[aria-label="Peer connections"] label',
              'Remote connections',
            ),
          'the local engine returns its access settings',
        ).catch(async (thrown: unknown) => {
          throw new Error(`${String(thrown)}: ${await describe(session)}`)
        })
        const dialogAction = (label: string) =>
          until(
            () => session.findText('[role="dialog"][data-open] button', label),
            label + ' shows in the dialog',
          )
        const engineAction = (label: string) =>
          until(
            () =>
              session.findText(
                '[aria-label="Engine connections"] button',
                label,
              ),
            label + ' shows in Engine settings',
          )
        await (
          await session.wait('[aria-label="Peer connections"] [role="switch"]')
        ).click()
        await session.wait('[role="dialog"][data-open]')
        await session.run(`const options=document.querySelector('[role="dialog"] select')
          if(options){options.value='';options.dispatchEvent(new Event('change',{bubbles:true}))}
          return true`)
        await (
          await session.wait('input[placeholder="100.64.0.2:7879"]')
        ).type('127.0.0.1:' + (await freePort()))
        await (await dialogAction('Turn on')).click()
        await until(
          async () => !(await session.find('[role="dialog"]')),
          'the address dialog closes',
        )
        await (await engineAction('Advanced')).click()
        await (await engineAction('Local forward')).click()
        await (
          await session.wait('input[placeholder="Build box"]')
        ).type('Far box')
        await (
          await session.wait('input[placeholder="127.0.0.1:7878"]')
        ).type(`127.0.0.1:${gate.port}`)
        await (await session.wait('input[type="password"]')).type(token)
        const add = await until(
          () =>
            session.findText(
              '[aria-label="Engine connections"] button[type="submit"]',
              'Add',
            ),
          'the Add button shows',
        )
        await add.click()
        await session.wait('[aria-label="Remove Far box"]')
        // A folder of the remote engine moves the window there
        // (docs/architecture/workbench.md, "Workspaces view", rule 10).
        await (
          await session.wait('button[role="tab"][aria-label="Workspaces"]')
        ).click()
        await (
          await session.wait('[aria-label="Open folder on Far box"]')
        ).click()
        await (
          await until(
            () => session.findText('[role="option"]', 'remote'),
            'the folders of the remote engine show in the dialog',
          )
        ).click()
        const confirm = await until(
          () => session.findText('[role="dialog"] button', 'OK'),
          'the folder picker can confirm the selected folder',
        )
        await switchEngine(session, confirm, 'Far box')
        await showRemoteFile(session)
        await (await session.wait(pagerTab)).click()
        // The room ended before the remote engine connected. Only the
        // base can show its log, also in a remote workspace.
        await session.wait(localRoomDetails)
        const choosePager = async (name: string) => {
          const option = await until(
            () =>
              session.findText(
                'select[aria-label="Pager engine"] option',
                name,
              ),
            name + ' is available in Pager',
          )
          await option.click()
        }
        await choosePager('Far box')
        await until(
          () => session.findText('p', 'No rooms'),
          'the empty remote history',
        )
        assert.equal(await session.find(localRoomDetails), undefined)
        await choosePager('Local engine')
        await session.wait(localRoomDetails)
        assert.ok(await session.findText(farVersion, 'Far box'))
        t.diagnostic(
          'Pager switched between engines inside the remote workspace.',
        )
        await (await session.wait(workspaceTab)).click()
        const recent = async (selector: string, name: string) =>
          until(
            () => session.findText(selector, name),
            name + ' in the workspace list',
          )
        await recent(farRows, 'remote')
        await switchEngine(
          session,
          await recent(localRows, 'access'),
          'Local engine',
        )
        await checkWarmRows(session)
        await switchEngine(session, await recent(farRows, 'remote'), 'Far box')
        await checkWarmRows(session)
        await session.wait(farRows + '[aria-current="true"]')
        await until(
          () => session.findText(farVersion, 'Far box'),
          'the remote greeting supplies the engine version',
        )
        beforeRestart = localProcess()
        assert.ok(beforeRestart.length)
      } finally {
        await session.close().catch(() => undefined)
      }

      gate.hold(true)
      session = await Session.start(driver, app!, [], environment())
      try {
        await until(
          () => session.findText('[aria-label="Status"] button', 'Far box'),
          'the app uses the remote engine',
        ).catch(async (thrown: unknown) => {
          throw new Error(`${String(thrown)}: ${await describe(session)}`)
        })
        assert.ok(
          await session.findText(farVersion, 'Far box'),
          'the base supplies the remote version while replies are held',
        )
        assert.deepEqual(localProcess(), beforeRestart)
        await checkWarmRows(session)
        await (await session.wait(workspaceTab)).click()
        await checkWarmRows(session)
        gate.hold(false)
        // The window opens the last workspace of the remote engine again.
        await showRemoteFile(session)
        await runInNewTerminal(session, printLine('-far'), '42-far')
        await openOutsideFiles(session, join(far, 'outside'), gate.drop)
      } finally {
        await session.close()
      }
    } finally {
      gate.close()
      if (engine.pid !== undefined) await endProcess(engine.pid)
    }
  },
)

// The tray of the engines (docs/architecture/workbench.md, "Tray"): the app
// stays with no window while its engine runs, and ends when the engine
// stops. The test has its own folders, so that it stops only its own
// engine, and no engine that an earlier test picked is current.
test(
  'the app stays in the tray after its last window while its engine runs, and ends when the engine stops',
  { skip: !app || process.platform !== 'win32', timeout },
  async () => {
    const own = mkdtempSync(join(tmpdir(), 'vv-app-'))
    const folder = join(own, 'projects', 'tray')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# tray\n')
    const ownEnvironment = runEnvironment(own)
    const session = await Session.start(driver, app!, [folder], ownEnvironment)
    const started = session.app!
    try {
      // The first start of a new profile makes its WebView2 data.
      await opened(session, 'tray', 60_000)
      await runInNewTerminal(session, printLine('-tray'), '42-tray')
      assert.equal(await windowShown(started.pid!, true, 5_000), true)
      // The close button of the title bar, as a user closes the window.
      await (
        await session.wait(
          '[role="group"][aria-label="Window"] [aria-label="Close"]',
        )
      ).click()
      assert.equal(await windowShown(started.pid!, false, 20_000), false)
      await pause(5_000)
      assert.equal(exited(started), false, 'the app stays for its tray')
      // A later start of the app opens a window in the app of the tray, and
      // the close of that window keeps the tray again.
      const later = startApp(app!, [], ownEnvironment)
      await new Promise((resolve) => later.once('exit', resolve))
      assert.equal(
        await windowShown(started.pid!, true, 60_000),
        true,
        'a later start opens a window',
      )
      spawnSync('taskkill', ['/PID', String(started.pid)])
      assert.equal(await windowShown(started.pid!, false, 20_000), false)
      await pause(3_000)
      assert.equal(exited(started), false, 'the app stays for its tray again')
      const engine = join(dirname(app!), 'vvorkflow-server.exe')
      assert.ok(
        running(engineIds(own), [engine]).length > 0,
        'the engine keeps its session',
      )
      // With its engine stopped, the app ends by itself.
      const end = new Promise<number | null>((resolve) =>
        started.once('exit', (code) => resolve(code)),
      )
      stopRun([], own, app!)
      assert.equal(
        await Promise.race([end, pause(15_000).then(() => 'late')]),
        0,
        'the app ends when its engine stops',
      )
    } finally {
      await session.close().catch(() => undefined)
      await closeApp(started)
      stopRun([], own, app!)
    }
  },
)
