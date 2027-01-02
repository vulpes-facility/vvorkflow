// A small client of the W3C WebDriver protocol, for the tests of the real
// app through `tauri-driver` (docs/conventions/tooling.md). It sends each
// command with `fetch`, so the tests need no package of their own.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The key of an element in the answers of WebDriver. */
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'

/** Keys of WebDriver, for `Session.keys` and `Element.type`. */
export const Key = {
  backspace: '\uE003',
  /** The Enter key of the main block (`Return` of WebDriver). */
  return: '\uE006',
  /** The Enter key of the keypad (`Enter` of WebDriver, code `NumpadEnter`). */
  enter: '',
  control: '',
  shift: '',
  escape: '',
  tab: '\uE004',
  pageUp: '\uE00E',
  pageDown: '\uE00F',
  right: '\uE014',
  down: '\uE015',
} as const

interface Answer<T> {
  value: T
}

async function command<T>(
  url: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
  stop?: AbortSignal,
): Promise<T> {
  // A command that the driver never answers fails the test, and does not
  // hold it; `stop` ends it earlier.
  const limit = AbortSignal.timeout(60_000)
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: stop ? AbortSignal.any([limit, stop]) : limit,
  })
  const answer = (await response.json()) as Answer<T>
  // A WebDriver error has a status out of 2xx; a value of a script can have
  // any shape.
  if (!response.ok) {
    const failure = answer.value as { error?: string; message?: string }
    throw new Error(
      `${method} ${url}: ${failure?.error ?? response.status} ${failure?.message ?? ''}`,
    )
  }
  return answer.value
}

/** An element of the page of the app. */
export class Element {
  readonly session: Session
  readonly id: string

  constructor(session: Session, id: string) {
    this.session = session
    this.id = id
  }

  private url(path: string) {
    return `${this.session.url}/element/${this.id}${path}`
  }

  click(): Promise<void> {
    return command(this.url('/click'), 'POST', {})
  }

  /** Types `text` into the element, as the keys of a keyboard. */
  type(text: string): Promise<void> {
    return command(this.url('/value'), 'POST', { text })
  }

  text(): Promise<string> {
    return command(this.url('/text'), 'GET')
  }
}

/** Whether a server listens on a port of `127.0.0.1`. */
export function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

export function exited(app: ChildProcess) {
  return app.exitCode !== null || app.signalCode !== null
}

/**
 * The script that defines the PowerShell type `AppWindows`, the one rule of
 * the tests for the windows of the app that the user sees.
 */
export const appWindowScript = join(
  dirname(fileURLToPath(import.meta.url)),
  'app-window.ps1',
)

/**
 * Waits until the app with the process id `pid` has a window (`shown`), or
 * has none, or ends, for at most `ms` milliseconds, on Windows
 * (`appWindowScript`).
 *
 * @returns Whether the app has a window at the end.
 */
export function windowShown(
  pid: number,
  shown: boolean,
  ms: number,
): Promise<boolean> {
  const script = `. '${appWindowScript.replaceAll("'", "''")}'
$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
$end = (Get-Date).AddMilliseconds(${ms})
while ($p -and -not $p.HasExited -and [AppWindows]::Shown(${pid}) -ne $${shown} -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 }
[bool]($p -and -not $p.HasExited -and [AppWindows]::Shown(${pid}))`
  return new Promise((resolve) => {
    const probe = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let out = ''
    probe.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
    probe.once('exit', () => resolve(out.trim() === 'True'))
    probe.once('error', () => resolve(false))
  })
}

/**
 * The file that takes the standard error of each app that a test starts on
 * Windows: `app-stderr.log` in the temporary folder of its environment, which
 * is in the run folder of the tests (`runEnvironment`).
 */
export function appLog(environment: NodeJS.ProcessEnv): string {
  return join(environment.TEMP ?? tmpdir(), 'app-stderr.log')
}

/**
 * Starts the app on Windows, with its standard error at the end of its log
 * (`appLog`), after a line that names the start.
 */
export function startApp(
  application: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
): ChildProcess {
  const log = appLog(environment)
  appendFileSync(
    log,
    `--- ${new Date().toISOString()} ${[application, ...args].join(' ')}\n`,
  )
  const stderr = openSync(log, 'a')
  try {
    return spawn(application, args, {
      stdio: ['ignore', 'ignore', stderr],
      env: environment,
    })
  } finally {
    closeSync(stderr)
  }
}

/**
 * What a failed attach can tell: whether the app runs, each browser process
 * of WebView2 with whether it has the port of remote debugging, the TCP
 * connections of the computer by state, and the end of the log of the app.
 */
function attachState(app: ChildProcess | undefined, log: string | undefined) {
  const browsers = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { 'process ' + $_.ProcessId + ' of ' + $_.ParentProcessId + ', port of remote debugging: ' + ($_.CommandLine -match '--remote-debugging-port') }",
    ],
    { encoding: 'utf8' },
  ).stdout?.trim()
  // A connection that fails with no buffer space (10055) tells of a lack of
  // ports.
  const connections = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "Get-NetTCPConnection | Group-Object State | ForEach-Object { $_.Name + ' ' + $_.Count }",
    ],
    { encoding: 'utf8' },
  )
    .stdout?.trim()
    .split(/\r?\n/)
    .join(', ')
  const tail =
    log && existsSync(log)
      ? readFileSync(log, 'utf8').trimEnd().split('\n').slice(-20).join('\n')
      : ''
  return [
    `app: ${app ? (exited(app) ? `exited (${app.signalCode ?? app.exitCode})` : `runs (${app.pid})`) : 'not started by the test'}`,
    `browser processes of WebView2: ${browsers || 'none'}`,
    `TCP connections: ${connections || 'unknown'}`,
    `end of the log of the app:\n${tail || '(empty)'}`,
  ].join('\n')
}

/**
 * Waits until WebView2 listens for the driver on `port`, for at most
 * `budget` milliseconds, and stops early when `app` exits. A timeout tells
 * the state of the app and of WebView2 (`attachState`).
 */
async function webViewListens(
  port: string,
  budget: number,
  app?: ChildProcess,
  log?: string,
) {
  const url = `http://127.0.0.1:${port}/json/version`
  const stopped = new AbortController()
  const stop = () => stopped.abort()
  app?.once('exit', stop)
  try {
    await until(
      async () => {
        if (app && exited(app)) return true
        const signal = AbortSignal.any([
          stopped.signal,
          AbortSignal.timeout(2000),
        ])
        try {
          const response = await fetch(url, { signal })
          await response.body?.cancel()
          return response.ok
        } catch (error) {
          if (stopped.signal.aborted) return true
          throw error
        }
      },
      `WebView2 listens for the driver at ${url}`,
      budget,
    ).catch((thrown: unknown) => {
      throw new Error(`${String(thrown)}\n${attachState(app, log)}`)
    })
  } finally {
    app?.off('exit', stop)
  }
  // WebView2 can answer even if the app exited during the request.
  if (app && exited(app))
    throw new Error(
      `App exited before WebView2 was ready (${app.signalCode ?? app.exitCode}).`,
    )
}

/**
 * Starts the app once and waits for WebView2 for at most `budget`
 * milliseconds, then closes the app. The first start of WebView2 and of a new
 * build on a computer can take much longer than a later start, so a warm
 * start before the tests keeps that time out of the time of a test.
 *
 * @returns The time until WebView2 listened, in milliseconds.
 */
export async function warmWebView(
  application: string,
  environment: NodeJS.ProcessEnv,
  budget = 180_000,
): Promise<number> {
  const port = process.env.VVORKFLOW_WEBVIEW2_PORT
  if (!port) throw new Error('VVORKFLOW_WEBVIEW2_PORT names no port.')
  const started = performance.now()
  const app = startApp(application, [], environment)
  try {
    await webViewListens(port, budget, app, appLog(environment))
    return performance.now() - started
  } finally {
    await closeApp(app)
  }
}

/**
 * Waits until the WebView2 processes that the app with the process id `pid`
 * started, and each process that they started, have ended, for at most `ms`
 * milliseconds, on Windows. Windows keeps the id of the parent of a process
 * after the parent ends, so the processes of an app that ended still show.
 *
 * @returns The ids of the processes that still run at the end.
 */
function webViewEnded(pid: number, ms: number): Promise<number[]> {
  const script = `$end = (Get-Date).AddMilliseconds(${ms})
do {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'")
  $tree = @{ [uint32]${pid} = $true }
  do {
    $grew = $false
    foreach ($p in $all) {
      if (-not $tree[$p.ProcessId] -and $tree[$p.ParentProcessId]) { $tree[$p.ProcessId] = $true; $grew = $true }
    }
  } while ($grew)
  $left = @($all | Where-Object { $tree[$_.ProcessId] } | ForEach-Object { $_.ProcessId })
  if ($left.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $end)
$left -join ' '`
  return new Promise((resolve) => {
    const probe = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let out = ''
    probe.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
    probe.once('exit', () =>
      resolve(out.trim().split(/\s+/).filter(Boolean).map(Number)),
    )
    probe.once('error', () => resolve([]))
  })
}

/**
 * Closes the windows of an app that the test started, as a user does, and
 * then ends it, as Quit does: an app whose engine runs stays in the tray
 * with no window (docs/architecture/workbench.md, "Tray"). An app whose
 * windows stay after 20 seconds ends by force too. Only the app ends: its
 * engine is another process, and keeps its sessions.
 *
 * It returns when the WebView2 processes of the app have ended too: they
 * outlive the app for a moment, and a later start with the same WebView2
 * data would join their browser process as it ends. It throws when they
 * still run 20 seconds after the app.
 */
export async function closeApp(app: ChildProcess): Promise<void> {
  const pid = app.pid
  if (pid === undefined) return
  if (!exited(app)) {
    const ended = new Promise<boolean>((resolve) =>
      app.once('exit', () => resolve(true)),
    )
    spawnSync('taskkill', ['/PID', String(pid)])
    await Promise.race([ended, windowShown(pid, false, 20_000)])
    // An app with no engine ends by itself after its last window.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 2_000)
    })
    const done = await Promise.race([ended, late])
    clearTimeout(timer)
    if (!done && !exited(app)) {
      spawnSync('taskkill', ['/F', '/PID', String(pid)])
      await ended
    }
  }
  const left = await webViewEnded(pid, 20_000)
  if (left.length > 0)
    throw new Error(
      `The WebView2 processes ${left.join(', ')} of the app ${pid} still run 20 seconds after the app ended.`,
    )
}

/** A session of WebDriver: one start of the app, until `close`. */
export class Session {
  readonly url: string
  /** The app, when the test started it, as on Windows. */
  readonly app: ChildProcess | undefined

  private constructor(url: string, app?: ChildProcess) {
    this.url = url
    this.app = app
  }

  /**
   * Starts the app at `application` with `args` and `environment`, through
   * the driver at `driver`, such as `http://127.0.0.1:4444`.
   *
   * On Linux, `tauri-driver` starts the app with the environment of the
   * driver. On Windows, the test starts the app, whose WebView2 opens the
   * port of remote debugging in `VVORKFLOW_WEBVIEW2_PORT`, and the WebDriver
   * of Edge attaches to it. WebView2 ignores the `WEBVIEW2_*` variables in an
   * elevated process, as on the runners of CI, so the machine sets the port
   * in the `AdditionalBrowserArguments` policy of WebView2 in `HKLM`.
   */
  static async start(
    driver: string,
    application: string,
    args: string[] = [],
    environment: NodeJS.ProcessEnv = process.env,
  ): Promise<Session> {
    if (process.platform !== 'win32') {
      const started = await command<{ sessionId: string }>(
        `${driver}/session`,
        'POST',
        {
          capabilities: {
            alwaysMatch: {
              browserName: 'wry',
              'tauri:options': { application, args },
            },
          },
        },
      )
      return new Session(`${driver}/session/${started.sessionId}`)
    }
    const port = process.env.VVORKFLOW_WEBVIEW2_PORT
    if (!port) throw new Error('VVORKFLOW_WEBVIEW2_PORT names no port.')
    // WebView2 can outlive the app that owned this port after a restart.
    // Its /json/version can still answer while EdgeDriver is attaching.
    await until(
      async () => !(await listens(Number(port))),
      'the previous WebView2 releases the driver port',
    )
    const app = startApp(application, args, environment)
    try {
      return await Session.attachWebView(driver, port, app, appLog(environment))
    } catch (error) {
      // The caller has no Session to close if the driver fails to attach.
      await closeApp(app)
      throw error
    }
  }

  /**
   * Attach to WebView2 even if the updater started the new process. Each
   * start has the budget of one WebDriver command; the warm start before
   * the tests takes the first start of WebView2 (`warmWebView`).
   */
  static async attachWebView(
    driver: string,
    port: string,
    app?: ChildProcess,
    log?: string,
  ): Promise<Session> {
    await webViewListens(port, 60_000, app, log)
    const started = await command<{ sessionId: string }>(
      `${driver}/session`,
      'POST',
      {
        capabilities: {
          alwaysMatch: {
            browserName: 'webview2',
            'ms:edgeOptions': { debuggerAddress: `127.0.0.1:${port}` },
          },
        },
      },
    ).catch((thrown: unknown) => {
      throw new Error(`${String(thrown)}\n${attachState(app, log)}`)
    })
    return new Session(`${driver}/session/${started.sessionId}`, app)
  }

  /** Closes the app. */
  async close(): Promise<void> {
    try {
      await command(this.url, 'DELETE')
    } finally {
      // A session that attached to the app leaves it open.
      if (this.app) await closeApp(this.app)
    }
  }

  /** Runs `script` in the page, with `args`, and gives its value back. */
  run<T>(script: string, ...args: unknown[]): Promise<T> {
    return command(`${this.url}/execute/sync`, 'POST', { script, args })
  }

  /** Runs `script` in the page, as `run` does, until `stop` aborts it. */
  runUntil<T>(stop: AbortSignal, script: string): Promise<T> {
    return command(
      `${this.url}/execute/sync`,
      'POST',
      { script, args: [] },
      stop,
    )
  }

  /** Runs an async `script`, which calls its last argument with its value. */
  runAsync<T>(script: string, ...args: unknown[]): Promise<T> {
    return command(`${this.url}/execute/async`, 'POST', { script, args })
  }

  /** The first element of a CSS selector, or none. */
  async find(selector: string): Promise<Element | undefined> {
    const found = await command<Record<string, string>[]>(
      `${this.url}/elements`,
      'POST',
      { using: 'css selector', value: selector },
    )
    const id = found[0]?.[ELEMENT]
    return id === undefined ? undefined : new Element(this, id)
  }

  /** The first element of a CSS selector whose text has `text`, or none. */
  async findText(selector: string, text: string): Promise<Element | undefined> {
    const found = await this.run<Record<string, string> | null>(
      `return [...document.querySelectorAll(arguments[0])].find((element) => element.textContent.includes(arguments[1])) ?? null`,
      selector,
      text,
    )
    const id = found?.[ELEMENT]
    return id === undefined ? undefined : new Element(this, id)
  }

  /** Waits until a CSS selector finds an element, within `timeout` ms. */
  async wait(selector: string, timeout = 20_000): Promise<Element> {
    return until(() => this.find(selector), `${selector} shows`, timeout)
  }

  /**
   * Presses keys together and lets them go, such as `[Key.control,
   * Key.shift, 't']`.
   */
  keys(chord: string[]): Promise<void> {
    return command(`${this.url}/actions`, 'POST', {
      actions: [
        {
          type: 'key',
          id: 'keyboard',
          actions: [
            ...chord.map((value) => ({ type: 'keyDown', value })),
            ...chord.toReversed().map((value) => ({ type: 'keyUp', value })),
          ],
        },
      ],
    })
  }

  /** Moves the mouse to a point of the page. */
  pointAt(x: number, y: number): Promise<void> {
    return this.mouse([
      { type: 'pointerMove', x: Math.round(x), y: Math.round(y) },
    ])
  }

  /** Clicks where the mouse is, with the `held` keys down. */
  async clickThere(held: string[] = []): Promise<void> {
    const press = (type: string) =>
      command(`${this.url}/actions`, 'POST', {
        actions: [
          {
            type: 'key',
            id: 'keyboard',
            actions: held.map((value) => ({ type, value })),
          },
        ],
      })
    if (held.length) await press('keyDown')
    await this.mouse([
      { type: 'pointerDown', button: 0 },
      { type: 'pointerUp', button: 0 },
    ])
    if (held.length) await press('keyUp')
  }

  /** Presses the right button while holding the left one, then releases each. */
  pressBoth(): Promise<void> {
    return this.mouse([
      { type: 'pointerDown', button: 0 },
      { type: 'pointerDown', button: 2 },
      { type: 'pointerUp', button: 2 },
      { type: 'pointerUp', button: 0 },
    ])
  }

  private mouse(actions: object[]): Promise<void> {
    return command(`${this.url}/actions`, 'POST', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions,
        },
      ],
    })
  }
}

/**
 * Starts the driver that listens at `driver`, such as `http://127.0.0.1:4444`:
 * the WebDriver of Edge on Windows, at `VVORKFLOW_NATIVE_DRIVER`, and
 * `tauri-driver` elsewhere. The apps and their engines get `environment`
 * from the driver. The driver, WebKitWebDriver, and the apps are one process
 * group, which `stopDriver` stops: a process that stays would hold the
 * output of the CI step open.
 */
export async function startDriver(
  driver: string,
  environment: NodeJS.ProcessEnv,
): Promise<ChildProcess> {
  const native = process.env.VVORKFLOW_NATIVE_DRIVER
  // On Windows, the WebDriver of Edge listens itself.
  const started = spawn(
    native ?? 'tauri-driver',
    native ? [`--port=${new URL(driver).port}`] : [],
    {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'inherit', 'inherit'],
      env: environment,
    },
  )
  await until(
    async () => (await fetch(`${driver}/status`)).ok,
    'the driver listens',
  )
  return started
}

/** Stops the driver of `startDriver` and the processes of its group. */
export function stopDriver(started: ChildProcess | undefined) {
  const pid = started?.pid
  if (pid !== undefined && process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)])
  } else if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // The group ended.
    }
  }
}

/**
 * Calls `check` until it gives a value, within `timeout` ms.
 *
 * @throws {Error} With `what` when the time ends first.
 */
export async function until<T>(
  check: () => Promise<T | undefined | null | false>,
  what: string,
  timeout = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeout
  let last: unknown
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch (thrown) {
      last = thrown
    }
    if (Date.now() > deadline)
      throw new Error(`Timed out: ${what}${last ? ` (${String(last)})` : ''}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}
