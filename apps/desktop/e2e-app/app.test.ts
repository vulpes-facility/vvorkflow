// The real app through `tauri-driver`, with the real engine
// (docs/conventions/tooling.md): what the screen stories cannot show. CI
// builds the app with `tauri build --debug --no-bundle`, and runs this file
// on Linux under Xvfb with WebKitWebDriver through `tauri-driver`, and on
// Windows with the WebDriver of Edge for WebView2, whose path is in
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
import { connect, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { Key, Session, until } from './webdriver.ts'

/** The app of this commit, as `tauri build --debug --no-bundle` makes it. */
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

/** The text of the terminal in the active tab. */
const screen = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group .xterm-rows')?.textContent ?? ''`,
  )

/**
 * A line for each shell of each system that prints `<6 × 7><tail>`, a text
 * that is not in the line itself.
 */
const printLine = (tail: string) => `node -e "console.log(6*7+'${tail}')"`

/** The title of the active tab. */
const activeTitle = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group [role="tab"][aria-selected="true"]')?.textContent ?? ''`,
  )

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
  const input = await session.wait(
    '.dv-active-group textarea[aria-label="Terminal input"]',
  )
  await until(
    async () => (await screen(session)).trim().length > 0,
    'the prompt shows',
  )
  await input.type(`${line}${Key.enter}`)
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
      const category = await until(
        () =>
          session.findText(
            '[aria-label="Settings categories"] button',
            'Terminal',
          ),
        'Terminal settings are available',
      )
      await category.click()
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

/** Whether a server listens on a port of `127.0.0.1`. */
function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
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

/**
 * The apps that the app with the process `parent` started again, out of the
 * driver: on Linux, each process of the app whose environment has the folder
 * of the tests; on Windows, each process of the app that `parent` started.
 */
function restartedApps(parent: number | undefined): number[] {
  const name = basename(app!)
  if (process.platform === 'win32') {
    if (parent === undefined) return []
    const found = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent} AND Name='${name}'").ProcessId`,
      ],
      { encoding: 'utf8' },
    )
    return found.stdout
      .split(/\s+/)
      .filter((pid) => /^\d+$/.test(pid))
      .map(Number)
  }
  const mark = `XDG_RUNTIME_DIR=${runtime}`
  return readdirSync('/proc')
    .filter((pid) => /^\d+$/.test(pid))
    .filter((pid) => {
      try {
        const environment = readFileSync(`/proc/${pid}/environ`, 'utf8')
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
        return (
          environment.split('\0').includes(mark) &&
          basename(command.split('\0')[0] ?? '') === name &&
          alive(Number(pid))
        )
      } catch {
        return false
      }
    })
    .map(Number)
}

// It runs last: each later start of the app uses the remote engine.
test(
  'the connection manager adds a remote engine, and the app starts again on it',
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
        await (await session.wait('button[aria-label="Settings"]')).click()
        await until(
          () =>
            session.findText(
              'label:has(input[role="switch"])',
              'Allow external connections',
            ),
          'the local engine returns its access settings',
        ).catch(async (thrown: unknown) => {
          throw new Error(`${String(thrown)}: ${await describe(session)}`)
        })
        const local = await until(
          () =>
            session.findText('[aria-label="Status"] button', 'Local engine'),
          'the local engine shows in the status bar',
        )
        await local.click()
        await (
          await session.wait('input[placeholder="Build box"]')
        ).type('Far box')
        await (
          await session.wait('input[placeholder="127.0.0.1:7878"]')
        ).type(`127.0.0.1:${port}`)
        await (await session.wait('input[type="password"]')).type(token)
        const add = await until(
          () =>
            session.findText('[role="dialog"] button[type="submit"]', 'Add'),
          'the Add button shows',
        )
        await add.click()
        const use = await session.wait('[aria-label="Use Far box"]')
        // The app starts again on the remote engine, out of the driver, and
        // the driver can lose the reply of the click; the next start of the
        // test takes its place, and shows if the click picked the engine.
        await use.click().catch(() => undefined)
        await until(
          () =>
            session.run('return 1').then(
              () => false,
              () => true,
            ),
          'the app starts again',
        )
        for (const pid of restartedApps(session.app?.pid)) await endProcess(pid)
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
