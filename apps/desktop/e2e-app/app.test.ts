// The real app through `tauri-driver`, with the real engine
// (docs/conventions/tooling.md): what the screen stories cannot show. CI
// uses a release build on Linux for the update from a packaged app and
// a debug build on Windows. Linux uses Xvfb with WebKitWebDriver through
// `tauri-driver`. Windows uses the WebDriver of Edge for WebView2, whose path is in
// `VVORKFLOW_NATIVE_DRIVER`. Without `VVORKFLOW_APP`, the tests do nothing.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createWebServer } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { activeTitle, screen, typeInTerminal } from './terminal.ts'
import { Key, listens, Session, until } from './webdriver.ts'

/** The app of this commit, built without a bundle. */
const app = process.env.VVORKFLOW_APP
/** The app of the last release, with its engine next to it. */
const earlierApp = process.env.VVORKFLOW_EARLIER_APP
/** A video of more than one part of 1 MiB. */
const video = process.env.VVORKFLOW_LONG_VIDEO
const driver = 'http://127.0.0.1:4444'

// A temporary folder only when the tests run.
const base = app ? mkdtempSync(join(tmpdir(), 'vv-app-')) : ''
const root = join(base, 'projects')
/** The folder of the endpoints of the engines that the tests start. */
const runtime = join(base, 'run')
let tauriDriver: ChildProcess | undefined

/**
 * The environment of the apps and their engines: the folders of the tests.
 * On Linux, the apps get it from the driver; on Windows, from the test.
 */
const environment = () => ({
  ...process.env,
  VVORKFLOW_ROOT: root,
  XDG_RUNTIME_DIR: runtime,
  XDG_CONFIG_HOME: join(base, 'config'),
  XDG_DATA_HOME: join(base, 'data'),
})

/** A new project in the projects root, with a file. */
function project(name: string): string {
  const folder = join(root, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'notes.md'), `# ${name}\n`)
  return folder
}

/**
 * Stops the engines that the tests started on Linux: the processes whose
 * environment has the folder of the tests. The engines keep their sessions
 * after the apps close, and no other engine stops. On Windows, the engines
 * write to their log files only, so they hold no output of the CI step.
 */
function stopTestEngines() {
  if (process.platform !== 'linux') return
  const mark = `XDG_RUNTIME_DIR=${runtime}`
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const environment = readFileSync(`/proc/${pid}/environ`, 'utf8').split(
        '\0',
      )
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (environment.includes(mark) && command.includes('vvorkflow-server'))
        process.kill(Number(pid))
    } catch {
      // The process ended, or belongs to another user.
    }
  }
}

before(async () => {
  if (!app) return
  mkdirSync(root, { recursive: true })
  mkdirSync(runtime, { recursive: true, mode: 0o700 })
  // The apps and their engines get these folders from the driver.
  // The driver, WebKitWebDriver, and the apps are one process group, which
  // the end of the tests stops: a process that stays would hold the output
  // of the CI step open.
  const native = process.env.VVORKFLOW_NATIVE_DRIVER
  // On Windows, the WebDriver of Edge listens itself.
  tauriDriver = spawn(native ?? 'tauri-driver', native ? ['--port=4444'] : [], {
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'inherit', 'inherit'],
    env: environment(),
  })
  await until(
    async () => (await fetch(`${driver}/status`)).ok,
    'tauri-driver listens',
  )
})

after(() => {
  if (!app) return
  const pid = tauriDriver?.pid
  if (pid !== undefined && process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)])
  } else if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // The group ended.
    }
  }
  stopTestEngines()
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
const opened = (session: Session, name: string) =>
  until(
    () => session.findText('[role="treeitem"]', name),
    `the folder ${name} shows in the Explorer`,
  )

/**
 * A line for each shell of each system that prints `<6 × 7><tail>`, a text
 * that is not in the line itself.
 */
const printLine = (tail: string) => `node -e "console.log(6*7+'${tail}')"`

/**
 * Starts a terminal with the shortcut, and runs `line` in it.
 *
 * @returns The title of its tab.
 */
async function runInNewTerminal(
  session: Session,
  line: string,
  shows: string,
): Promise<string> {
  await ready(session)
  await session.keys([Key.control, Key.shift, 't'])
  await typeInTerminal(session, line)
  await until(
    async () => (await screen(session)).includes(shows),
    `${shows} shows`,
  )
  return activeTitle(session)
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
      await runInNewTerminal(session, printLine('-old'), '42-old')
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
    } finally {
      await session.close()
    }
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
      for (const label of ['App', 'Project ' + name, 'External terminal']) {
        const button = await session.wait(
          `button[aria-haspopup="dialog"][aria-label^="${label} "]`,
        )
        await button.click()
        await until(
          () => session.findText('[role="option"]', 'Windows PowerShell'),
          `${label} offers Windows PowerShell`,
        )
        await session.keys([Key.escape])
      }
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

// TEMPORARY: the echo time of the keys with the keyboard modes of Windows
// off and on, in one run, with a hidden terminal that streams output.
test(
  'measure the echo time of the keys with the modes of Windows off and on',
  {
    skip:
      !app ||
      process.platform !== 'win32' ||
      !process.env.VVORKFLOW_MEASURE_KEYS,
    timeout: 1_200_000,
  },
  async () => {
    const folder = project('measure-keys')
    writeFileSync(
      join(folder, 'echo.js'),
      `process.stdin.setRawMode(true)
process.stdout.write('echo-ready\\r\\n')
process.stdin.on('data', (data) => {
  const text = data.toString('utf8')
  if (text.includes('q')) process.exit(0)
  process.stdout.write('@@' + text + '@@\\r\\n')
})
`,
    )
    writeFileSync(
      join(folder, 'stream.js'),
      `let n = 0
setInterval(() => console.log(String(n++).padStart(8, '0') + ' ' + 'x'.repeat(100)), 2)
`,
    )
    const session = await Session.start(driver, app!, [folder], environment())
    const port = process.env.VVORKFLOW_WEBVIEW2_PORT!
    const targets = (await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json()) as { type: string; webSocketDebuggerUrl: string }[]
    const socket = new WebSocket(
      targets.find((target) => target.type === 'page')!.webSocketDebuggerUrl,
    )
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = reject
    })
    let id = 0
    const answers = new Map<number, () => void>()
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number }
      if (message.id !== undefined) answers.get(message.id)?.()
    }
    const cdp = (method: string, params: object) =>
      new Promise<void>((resolve) => {
        const next = ++id
        answers.set(next, resolve)
        socket.send(JSON.stringify({ id: next, method, params }))
      })
    const pause = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms))
    /** Waits for the result of the probe in the page, in ms, or -1. */
    const result = () =>
      until(
        () =>
          session.run<number | null>(
            'return window.vvProbe.result ?? (performance.now() - window.vvProbe.armed > 5000 ? -1 : null)',
          ),
        'the echo',
      )
    const input = '.dv-active-group textarea[aria-label="Terminal input"]'
    /** Types `line` into the active terminal, found again for each try. */
    const typeLine = (line: string) =>
      until(async () => {
        const element = await session.find(input)
        if (!element) return false
        try {
          await element.type(`${line}${Key.return}`)
          return true
        } catch {
          return false
        }
      }, `the terminal takes ${line}`)
    /**
     * Opens a new terminal and runs `line` in it. The terminal before it
     * stays in the active group until the new one takes its place.
     */
    async function newTerminalLine(line: string, shows: string) {
      await session.run(
        `document.querySelector(arguments[0])?.setAttribute('data-measure-old', '')`,
        input,
      )
      await session.keys([Key.control, Key.shift, 't'])
      await until(
        () =>
          session.run<boolean>(
            `const element = document.querySelector(arguments[0]); return !!element && !element.hasAttribute('data-measure-old')`,
            input,
          ),
        'the new terminal shows',
      )
      await until(
        async () => (await screen(session)).trim().length > 0,
        'the prompt shows',
      )
      await typeLine(line)
      await until(
        async () => (await screen(session)).includes(shows),
        `${shows} shows`,
      )
    }
    const sample = () => ({
      keys: [] as number[],
      korean: [] as number[],
      burst40: [] as number[],
      burst15: [] as number[],
    })
    const samples = { off: sample(), on: sample() }
    try {
      await opened(session, 'notes.md').catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${await describe(session)}`)
      })
      await runInNewTerminal(session, 'node stream.js', 'xxxxxxxxxx')
      await session.run(`
        window.vvProbe = {}
        // A burst: the keydowns in their order, and the time of the echo of
        // each one, which can come with other echoes in one output.
        window.vvBurst = { on: false, queue: [], results: [] }
        document.addEventListener('keydown', (event) => {
          const burst = window.vvBurst
          if (burst.on && /^[a-p]$/.test(event.key))
            burst.queue.push({ key: event.key, start: event.timeStamp })
        }, true)
        window.vvMeasureOutput = (data) => {
          const probe = window.vvProbe
          const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
          const burst = window.vvBurst
          if (burst.on) {
            const now = performance.now()
            for (const [, keys] of text.matchAll(/@@([a-p]+)@@/g))
              for (const key of keys) {
                const next = burst.queue.shift()
                burst.results.push(next && next.key === key ? now - next.start : -1)
              }
          }
          if (!probe.waiting) return
          if (text.includes(probe.waiting)) {
            probe.result = performance.now() - probe.start
            probe.waiting = undefined
          }
        }
        document.addEventListener('keydown', (event) => {
          if (window.vvProbe.key && event.key === window.vvProbe.key) {
            window.vvProbe.start = event.timeStamp
            window.vvProbe.key = undefined
          }
        }, true)
        document.addEventListener('compositionend', (event) => {
          if (window.vvProbe.ime) {
            window.vvProbe.start = event.timeStamp
            window.vvProbe.ime = false
          }
        }, true)
      `)
      const letters = 'abcdefghijklmnop'
      const rounds = [
        'off',
        'on',
        'off',
        'on',
        'off',
        'on',
        'off',
        'on',
      ] as const
      for (const mode of rounds) {
        await session.run(
          `localStorage.setItem('vvorkflow-measure-windows-keys', arguments[0])`,
          mode,
        )
        await newTerminalLine('node echo.js', 'echo-ready')
        const modes = await session.run<unknown>('return window.vvMeasureModes')
        assert.equal(
          JSON.stringify(modes ?? {}).includes('"win32InputMode":true'),
          mode === 'on',
          JSON.stringify(modes),
        )
        await pause(500)
        for (let i = 0; i < 30; i++) {
          const letter = letters[i % letters.length]
          await session.run(
            `window.vvProbe = { key: arguments[0], waiting: '@@' + arguments[0] + '@@', armed: performance.now() }`,
            letter,
          )
          const code = `Key${letter.toUpperCase()}`
          const keyCode = letter.toUpperCase().charCodeAt(0)
          await cdp('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: letter,
            code,
            windowsVirtualKeyCode: keyCode,
            text: letter,
          })
          await cdp('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: letter,
            code,
            windowsVirtualKeyCode: keyCode,
          })
          samples[mode].keys.push(await result())
          await pause(30 + (i % 5) * 10)
        }
        for (let i = 0; i < 25; i++) {
          await session.run(
            `window.vvProbe = { ime: true, waiting: '@@한@@', armed: performance.now() }`,
          )
          for (const [code, text] of [
            ['KeyG', 'ㅎ'],
            ['KeyK', '하'],
            ['KeyS', '한'],
          ]) {
            await cdp('Input.dispatchKeyEvent', {
              type: 'rawKeyDown',
              key: 'Process',
              code,
              windowsVirtualKeyCode: 229,
            })
            await cdp('Input.imeSetComposition', {
              text,
              selectionStart: 1,
              selectionEnd: 1,
            })
            await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code })
          }
          await cdp('Input.insertText', { text: '한' })
          samples[mode].korean.push(await result())
          await pause(50)
        }
        // Bursts at the pace of a fast typist: each key goes up just before
        // the next one goes down, with no wait for an echo.
        for (const interval of [40, 15] as const) {
          await session.run(
            'window.vvBurst = { on: true, queue: [], results: [] }',
          )
          const event = (type: string, letter: string) =>
            cdp('Input.dispatchKeyEvent', {
              type,
              key: letter,
              code: `Key${letter.toUpperCase()}`,
              windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
              ...(type === 'keyDown' && { text: letter }),
            })
          let previous: string | undefined
          const count = 30
          const begin = performance.now()
          for (let i = 0; i < count; i++) {
            const letter = letters[i % letters.length]
            if (previous) await event('keyUp', previous)
            await event('keyDown', letter)
            previous = letter
            const next = begin + (i + 1) * interval
            await pause(Math.max(0, next - performance.now()))
          }
          if (previous) await event('keyUp', previous)
          await until(
            () =>
              session.run<boolean>(
                'return window.vvBurst.results.length >= arguments[0]',
                count,
              ),
            'the echoes of the burst',
          ).catch(() => undefined)
          const results = await session.run<number[]>(
            'window.vvBurst.on = false; return window.vvBurst.results',
          )
          samples[mode][`burst${interval}`].push(...results)
          await pause(300)
        }
        await cdp('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'q',
          code: 'KeyQ',
          windowsVirtualKeyCode: 81,
          text: 'q',
        })
        await cdp('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'q',
          code: 'KeyQ',
          windowsVirtualKeyCode: 81,
        })
        await typeLine('exit')
        await pause(1000)
      }
      const quantile = (values: number[], q: number) => {
        const sorted = values.filter((v) => v >= 0).toSorted((a, b) => a - b)
        return sorted[
          Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)
        ]
      }
      const line = (name: string, values: number[]) =>
        `${name} n=${values.filter((v) => v >= 0).length} lost=${values.filter((v) => v < 0).length} p50=${quantile(values, 0.5)?.toFixed(1)} p95=${quantile(values, 0.95)?.toFixed(1)} max=${Math.max(...values).toFixed(1)}`
      for (const mode of ['off', 'on'] as const) {
        const { keys, korean, burst40, burst15 } = samples[mode]
        console.log(
          `MEASURE ${mode}: ${line('burst40', burst40)}; ${line('burst15', burst15)}`,
        )
        console.log(
          `MEASURE ${mode}: keys n=${keys.filter((v) => v >= 0).length} lost=${keys.filter((v) => v < 0).length} p50=${quantile(keys, 0.5).toFixed(1)} p95=${quantile(keys, 0.95).toFixed(1)} max=${Math.max(...keys).toFixed(1)}; korean n=${korean.filter((v) => v >= 0).length} lost=${korean.filter((v) => v < 0).length} p50=${quantile(korean, 0.5).toFixed(1)} p95=${quantile(korean, 0.95).toFixed(1)} max=${Math.max(...korean).toFixed(1)}`,
        )
      }
      console.log(`MEASURE samples ${JSON.stringify(samples)}`)
    } finally {
      socket.close()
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
      title = await runInNewTerminal(session, printLine('-vv'), '42-vv')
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
  'a terminal that closes during large output leaves the stream of the window going',
  { skip: !app, timeout },
  async () => {
    const folder = project('flood')
    const session = await Session.start(driver, app!, [folder], environment())
    const input = '.dv-active-group textarea[aria-label="Terminal input"]'
    try {
      // A file tab stays open when the terminal tabs close.
      await openFile(session, 'notes.md')
      // Each shell prints 16 MiB and ends, so that its tab closes while its
      // terminal has output that it did not take yet.
      for (let round = 1; round <= 2; round++) {
        await ready(session)
        await session.keys([Key.control, Key.shift, 't'])
        await typeInTerminal(
          session,
          `node -e "const b=Buffer.alloc(1<<20,120);for(let i=0;i<16;i++)process.stdout.write(b)" && exit`,
        )
        await until(
          async () => !(await session.find(input)),
          `the terminal of round ${round} closes`,
          60_000,
        )
      }
      // The stream still brings the answers and the output of a terminal.
      await runInNewTerminal(session, printLine('-after'), '42-after')
    } finally {
      await session.close()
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

// It runs last: each later start of the app uses the remote engine.
test(
  'the connection manager changes only this window and remembers its engine',
  { skip: !app, timeout },
  async () => {
    const far = join(base, 'far')
    mkdirSync(join(far, 'projects', 'remote'), { recursive: true })
    mkdirSync(join(far, 'run'), { recursive: true })
    writeFileSync(join(far, 'projects', 'remote', 'far.md'), '# far\n')
    const port = await freePort()
    const token = randomBytes(24).toString('hex')
    const server =
      process.platform === 'win32' ? 'vvorkflow-server.exe' : 'vvorkflow-server'
    const engine = spawn(join(dirname(app!), server), [], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        VVORKFLOW_ROOT: join(far, 'projects'),
        VVORKFLOW_REMOTE_PORT: String(port),
        VVORKFLOW_TOKEN: token,
        // The remote engine also has a local endpoint, which must not be
        // the one of the local engine of the app.
        XDG_RUNTIME_DIR: join(far, 'run'),
        LOCALAPPDATA: join(far, 'run'),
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
        // Exercise the real webview permissions before changing engines.
        const local = await until(
          () =>
            session.findText('[aria-label="Status"] button', 'Local engine'),
          'the local engine shows in the status bar',
        )
        await local.click()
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
        ).type(`127.0.0.1:${port}`)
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
        const use = await session.wait('[aria-label="Switch to Far box"]')
        await use.click()
        await (await dialogAction('Switch window')).click()
        await until(
          () => session.findText('[aria-label="Status"] button', 'Far box'),
          'the current window connects to the remote engine',
        )
      } finally {
        await session.close().catch(() => undefined)
      }

      session = await Session.start(driver, app!, [], environment())
      try {
        await until(
          () => session.findText('[aria-label="Status"] button', 'Far box'),
          'the app uses the remote engine',
        ).catch(async (thrown: unknown) => {
          throw new Error(`${String(thrown)}: ${await describe(session)}`)
        })
        const remote = await until(
          () => session.findText('button[data-project]', 'remote'),
          'the project of the remote engine shows',
        )
        await remote.click()
        await until(
          () => session.findText('[role="treeitem"]', 'far.md'),
          'the file of the remote engine shows in the Explorer',
        )
        await runInNewTerminal(session, printLine('-far'), '42-far')
      } finally {
        await session.close()
      }
    } finally {
      if (engine.pid !== undefined) await endProcess(engine.pid)
    }
  },
)
