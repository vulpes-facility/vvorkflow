// The real app through `tauri-driver`, with the real engine
// (docs/conventions/tooling.md): what the screen stories cannot show. CI
// builds the app with `tauri build --debug --no-bundle`, and runs this file
// on Linux under Xvfb with WebKitWebDriver through `tauri-driver`, and on
// Windows with the WebDriver of Edge for WebView2, whose path is in
// `VVORKFLOW_NATIVE_DRIVER`. Without `VVORKFLOW_APP`, the tests do nothing.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  // On Windows, the WebDriver of Edge listens itself, with its log.
  tauriDriver = spawn(
    native ?? 'tauri-driver',
    native
      ? [
          '--port=4444',
          '--verbose',
          `--log-path=${join(base, 'native-driver.log')}`,
        ]
      : [],
    {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'inherit', 'inherit'],
      env: environment(),
    },
  )
  await until(
    async () => (await fetch(`${driver}/status`)).ok,
    'tauri-driver listens',
  )
})

after(() => {
  if (!app) return
  if (process.env.VVORKFLOW_NATIVE_DRIVER) {
    try {
      const log = readFileSync(join(base, 'native-driver.log'), 'utf8')
      console.log(log.split('\n').slice(-80).join('\n'))
    } catch {
      // The driver wrote no log.
    }
  }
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
      )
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
      await until(
        () => session.findText('[role="treeitem"]', 'update'),
        'the folder shows in the Explorer',
      )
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
