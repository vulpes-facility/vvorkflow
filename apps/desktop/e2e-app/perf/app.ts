// One start of the real app for the performance baseline
// (docs/conventions/performance.md), and what the baseline does in its page
// through the DevTools connection of its WebView2: keys and IME edits into
// the page, and waits that take their time in the page.
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { closeApp, listens, until } from '../webdriver.ts'
import { Cdp } from './cdp.ts'
import { PAGE_PROBE } from './probe.ts'

/**
 * The clock of the page, in ms since the epoch: the start of a total that
 * ends in the page, so that the total has one clock. The clocks of two
 * processes on Windows can differ by about 16 ms, which would make a short
 * total negative.
 */
export const pageNow = (cdp: Cdp) =>
  cdp.evaluate<number>('performance.timeOrigin + performance.now()')

/** Milliseconds since the epoch, with a fraction. */
export const now = () => performance.timeOrigin + performance.now()

export const pause = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The scenario that runs: a scenario past its time is aborted, and the work
 * that it left running starts no other app.
 */
export const scenarioRun = new AsyncLocalStorage<{ aborted: boolean }>()

/** The apps that run now. */
const apps = new Set<ChildProcess>()

/** Stops each app that runs, by force, with its WebView2. */
export function stopApps() {
  for (const child of apps)
    if (child.pid && child.exitCode === null)
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)])
  apps.clear()
}

/**
 * The version of WebView2 that the port of remote debugging gave at the last
 * start (`Browser` of `/json/version`, such as `Edg/158.0.4370.61`), or
 * unknown before a start.
 */
let browser = 'unknown'
export const webviewVersion = () => browser.split('/').pop() ?? browser

/** A started app, its page, and the times of its start. */
export interface Started {
  child: ChildProcess
  cdp: Cdp
  /** When the process started, in ms since the epoch. */
  spawned: number
  /** When its WebView2 answered on the port of remote debugging. */
  webview: number
}

/**
 * Starts the app at `app` with `args` in `env`, and connects to its page on
 * `port` once the page shows the app. The page records each title of the
 * active tab with its time (`titles`).
 */
export async function start(
  app: string,
  port: number,
  env: NodeJS.ProcessEnv,
  args: string[] = [],
): Promise<Started> {
  if (scenarioRun.getStore()?.aborted)
    throw new Error('The scenario was aborted.')
  // WebView2 can outlive the app that owned the port.
  await until(
    async () => !(await listens(port)),
    'the previous WebView2 releases the port',
    60_000,
  )
  const spawned = now()
  const child = spawn(app, args, { stdio: 'ignore', env })
  apps.add(child)
  child.once('exit', () => apps.delete(child))
  const version = `http://127.0.0.1:${port}/json/version`
  let webview = 0
  for (const deadline = spawned + 60_000; !webview;) {
    if (child.exitCode !== null) throw new Error('The app ended at its start.')
    if (now() > deadline) throw new Error('WebView2 did not answer.')
    try {
      const response = await fetch(version, {
        signal: AbortSignal.timeout(1000),
      })
      if (response.ok) {
        const answer = (await response.json()) as { Browser?: string }
        browser = answer.Browser ?? browser
        webview = now()
      } else await response.body?.cancel()
    } catch {
      await pause(10)
    }
  }
  const cdp = await until(
    () => Cdp.connect(port),
    'the page of the app shows',
    60_000,
  )
  await until(
    () => cdp.evaluate<boolean>(`document.readyState !== 'loading'`),
    'the page of the app loads',
    60_000,
  )
  // The page can load again at the start of the app: each document records
  // the titles, and has the page probe of S4b.
  for (const script of [RECORD_TITLES, PAGE_PROBE]) {
    await cdp.onNewDocument(script)
    await cdp.evaluate(script)
  }
  return { child, cdp, spawned, webview }
}

/** Closes the app as a user does. Its engine keeps running. */
export async function stop(started: Started) {
  started.cdp.close()
  await closeApp(started.child)
}

const RECORD_TITLES = `(() => {
  if (window.__vvTitles) return true
  const titles = []
  let last = ''
  const read = () =>
    document.querySelector('.dv-active-group [role="tab"][aria-selected="true"]')
      ?.textContent ?? ''
  new MutationObserver(() => {
    const title = read()
    if (title === last) return
    last = title
    titles.push([performance.timeOrigin + performance.now(), title])
  }).observe(document, { subtree: true, childList: true, characterData: true })
  window.__vvTitles = titles
  return true
})()`

/** Each title of the active tab since the start, with its time. */
export const titles = (cdp: Cdp) =>
  cdp.evaluate<[number, string][]>(`window.__vvTitles ?? []`)

/**
 * Waits until `condition`, a JavaScript expression of the page, is true, and
 * returns when it became true, in ms since the epoch. A condition that is
 * already true returns the time of the check.
 */
export function when(cdp: Cdp, condition: string, timeout = 120_000) {
  return cdp.evaluate<number>(
    `new Promise((resolve, reject) => {
      const check = () => {
        try { return Boolean(${condition}) } catch { return false }
      }
      const done = () => resolve(performance.timeOrigin + performance.now())
      if (check()) return done()
      const timer = setTimeout(() => {
        observer.disconnect()
        reject(new Error('Timed out: ' + ${JSON.stringify(condition)}))
      }, ${timeout})
      const observer = new MutationObserver(() => {
        if (!check()) return
        observer.disconnect()
        clearTimeout(timer)
        done()
      })
      observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    })`,
    timeout + 5000,
  )
}

/** A JavaScript expression: the element of `selector` whose text has `text`. */
export const withText = (selector: string, text: string) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)}))`

/** Clicks the element of a JavaScript expression in the page. */
export async function click(cdp: Cdp, element: string) {
  await cdp.evaluate(`(${element}).click()`)
}

const MODIFIERS = { alt: 1, ctrl: 2, shift: 8 } as const

/**
 * Presses a key of the page and lets it go, such as `key(cdp, 'T', 'KeyT',
 * 84, ['ctrl', 'shift'])`.
 */
export async function key(
  cdp: Cdp,
  name: string,
  code: string,
  virtual: number,
  modifiers: (keyof typeof MODIFIERS)[] = [],
  text?: string,
) {
  const flags = modifiers.reduce((sum, m) => sum | MODIFIERS[m], 0)
  const base = {
    key: name,
    code,
    windowsVirtualKeyCode: virtual,
    modifiers: flags,
  }
  await cdp.send('Input.dispatchKeyEvent', {
    type: text === undefined ? 'rawKeyDown' : 'keyDown',
    ...base,
    ...(text !== undefined && { text }),
  })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

export const enter = (cdp: Cdp) => key(cdp, 'Enter', 'Enter', 13, [], '\r')
export const escape = (cdp: Cdp) => key(cdp, 'Escape', 'Escape', 27)

/** Types a letter, as one key of a US keyboard. */
export const letter = (cdp: Cdp, char: string) =>
  key(
    cdp,
    char,
    `Key${char.toUpperCase()}`,
    char.toUpperCase().charCodeAt(0),
    [],
    char,
  )

/** Inserts text into the element that has the focus, as a paste does. */
export const insert = (cdp: Cdp, text: string) =>
  cdp.send('Input.insertText', { text })

/** A Korean syllable, with each key of the 2-set layout and its edit. */
export interface Syllable {
  text: string
  /** The letters of the same keys without the IME, such as "gks" for 한. */
  latin: string
  keys: [code: string, composition: string][]
}

export const SYLLABLES: Syllable[] = [
  {
    text: '한',
    latin: 'gks',
    keys: [
      ['KeyG', 'ㅎ'],
      ['KeyK', '하'],
      ['KeyS', '한'],
    ],
  },
  {
    text: '글',
    latin: 'rmf',
    keys: [
      ['KeyR', 'ㄱ'],
      ['KeyM', '그'],
      ['KeyF', '글'],
    ],
  },
  {
    text: '가',
    latin: 'rk',
    keys: [
      ['KeyR', 'ㄱ'],
      ['KeyK', '가'],
    ],
  },
  {
    text: '나',
    latin: 'sk',
    keys: [
      ['KeyS', 'ㄴ'],
      ['KeyK', '나'],
    ],
  },
  {
    text: '다',
    latin: 'ek',
    keys: [
      ['KeyE', 'ㄷ'],
      ['KeyK', '다'],
    ],
  },
]

/**
 * Composes a syllable as the Windows Korean IME does through Chromium's TSF
 * bridge: for each key, a Process keydown, its edit, and the keyup. Then it
 * commits the syllable, and returns the time of the commit.
 */
export async function compose(cdp: Cdp, syllable: Syllable): Promise<number> {
  for (const [code, composition] of syllable.keys) {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      windowsVirtualKeyCode: 229,
      key: 'Process',
      code,
    })
    await cdp.send('Input.imeSetComposition', {
      text: composition,
      selectionStart: composition.length,
      selectionEnd: composition.length,
    })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code })
  }
  const committed = await pageNow(cdp)
  await insert(cdp, syllable.text)
  return committed
}

/** The input of the terminal of the active tab. */
export const TERMINAL_INPUT = `document.querySelector('.dv-active-group textarea[aria-label="Terminal input"]')`

/**
 * Opens a new terminal with its shortcut, and waits until its input has the
 * focus. The shell reads the input that comes before its prompt.
 */
export async function newTerminal(cdp: Cdp) {
  await key(cdp, 'T', 'KeyT', 84, ['ctrl', 'shift'])
  await when(
    cdp,
    `${TERMINAL_INPUT} && document.activeElement === ${TERMINAL_INPUT}`,
    30_000,
  )
}

/** Gives the focus to the input of the terminal of the active tab. */
export async function focusTerminal(cdp: Cdp) {
  await when(cdp, TERMINAL_INPUT, 30_000)
  await cdp.evaluate(`${TERMINAL_INPUT}.focus()`)
}

/** Runs a command line in the terminal that has the focus. */
export async function run(cdp: Cdp, line: string) {
  await insert(cdp, line)
  await enter(cdp)
}
