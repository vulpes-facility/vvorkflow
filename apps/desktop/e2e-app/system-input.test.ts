// Real input of the system in the app on Windows: a drag of a tab with the
// mouse, the keys of the tabs from the keyboard of the system
// (docs/architecture/workbench.md, "Tabs"), a drag of a file from
// another program ("Drops from the system"), a drag of an entry of the
// Explorer with and without Ctrl ("Explorer drags"), the keys of the browser that
// the workbench does not have ("Commands and input"), and Alt+V and a paste
// of an image in a terminal (docs/architecture/terminals.md, "Paste
// warnings").
// The tests through WebDriver give their keys to WebView2 through its
// automation input, not through the messages of the window. It runs with
// `VVORKFLOW_APP` only in the Windows job of GitHub Actions, which also sets
// `VVORKFLOW_SYSTEM_INPUT=1`, because it moves the mouse, presses keys,
// takes the foreground and changes the clipboard. It runs after the
// foreground test, which needs a computer with no input in the last minutes.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compose, SYLLABLES } from './perf/app.ts'
import { Cdp } from './perf/cdp.ts'
import { runEnvironment, stopRun } from './profile.ts'
import { activeTitle, newTerminal, screen, typeInTerminal } from './terminal.ts'
import {
  Key,
  Session,
  listens,
  startDriver,
  stopDriver,
  until,
} from './webdriver.ts'
import { freePort, openForward } from './remote.ts'

const app = process.env.VVORKFLOW_APP
const runs =
  !!app &&
  process.platform === 'win32' &&
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.VVORKFLOW_SYSTEM_INPUT === '1'
/** The most time of a helper of PowerShell of these tests. */
const helperTime = 60_000
const driver = 'http://127.0.0.1:4444'
const here = dirname(fileURLToPath(import.meta.url))
const script = join(here, 'system-input.ps1')
const dragScript = join(here, 'file-drag.ps1')
const base = runs ? mkdtempSync(join(tmpdir(), 'vv-input-')) : ''
const environment = runs ? runEnvironment(base) : {}
let started: ChildProcess | undefined

before(async () => {
  if (runs) started = await startDriver(driver, environment)
})

after(() => {
  if (!runs) return
  stopDriver(started)
  stopRun([], base, app!)
})

/** A step of `system-input.ps1`, with points in CSS pixels of the page. */
type Step =
  | { click: [number, number] }
  | {
      doubleClick:
        | [number, number, number, number]
        | [number, number, number, number, number, number]
    }
  | { move: [number, number] }
  | { drag: [number, number, number, number]; hold?: string[] }
  | { xButton: 1 | 2 }
  | { keys: string[] }

/** Sends real input of the system to the window of the app. */
async function input(session: Session, steps: Step[]) {
  const scale = await session.run<number>('return devicePixelRatio')
  const sent = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-File',
      script,
      '-App',
      String(session.app!.pid),
      '-Scale',
      String(scale),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, VVORKFLOW_INPUT_STEPS: JSON.stringify(steps) },
      timeout: helperTime,
    },
  )
  assert.equal(
    sent.status,
    0,
    String(sent.error ?? (sent.stderr || sent.stdout)),
  )
}

/**
 * A script of the page that listens to the drag events of Tauri, as
 * `onDragDropEvent` does, and keeps them in `window.vvDragLog`: the type, the
 * paths, the point in device pixels and in CSS pixels, and the drop zone and
 * the row of the Explorer under it. It keeps only the first and the last
 * moves over the window.
 */
const dragLog = `
  const done = arguments[arguments.length - 1]
  const internals = window.__TAURI_INTERNALS__
  const log = (window.vvDragLog = [])
  Promise.all(['enter', 'over', 'drop', 'leave'].map((type) =>
    internals.invoke('plugin:event|listen', {
      event: 'tauri://drag-' + type,
      target: { kind: 'Any' },
      handler: internals.transformCallback(({ payload }) => {
        const point = payload.position
        const css = point && { x: point.x / devicePixelRatio, y: point.y / devicePixelRatio }
        const under = css && document.elementFromPoint(css.x, css.y)
        if (type === 'over' && log.at(-1)?.type === 'over' && log.at(-2)?.type === 'over') log.pop()
        log.push({
          type,
          paths: payload.paths,
          point,
          css,
          zone: under?.closest('[data-drop-zone]')?.getAttribute('data-drop-zone'),
          row: under?.closest('[role="treeitem"]')?.textContent?.trim().slice(0, 40),
        })
      }),
    }),
  )).then(() => done(true), (error) => done(String(error)))
`

/** The tabs of the active group in the order of the strip, with their middle. */
const strip = (session: Session) =>
  session.run<{ title: string; x: number; y: number; left: number }[]>(
    `return [...document.querySelectorAll('.dv-active-group [role="tab"]')].map((tab) => {
       const box = tab.getBoundingClientRect()
       return { title: tab.textContent, x: box.left + box.width / 2, y: box.top + box.height / 2, left: box.left }
     })`,
  )
const titles = async (session: Session) =>
  (await strip(session)).map(({ title }) => title)

test(
  'a drag of the mouse and the keys of the keyboard of the system move and switch the tabs',
  { skip: !runs, timeout: 180_000 },
  async () => {
    const folder = join(environment.VVORKFLOW_ROOT!, 'tab-input')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# tab-input\n')
    const session = await Session.start(driver, app!, [folder], environment)
    try {
      // A file tab, and a terminal tab with the keyboard.
      const row = await until(
        () => session.findText('[role="treeitem"]', 'notes.md'),
        'notes.md shows in the Explorer',
      )
      await row.click()
      await session.keys([Key.enter])
      await until(
        async () => (await activeTitle(session)) === 'notes.md',
        'the tab of notes.md is active',
      )
      await newTerminal(session)
      await until(
        async () => (await screen(session)).trim().length > 0,
        'the prompt shows',
      )
      const terminal = await activeTitle(session)
      const tabs = await strip(session)
      const order = tabs.map(({ title }) => title)
      assert.ok(order.length >= 2 && order.includes(terminal), String(order))

      // A press on the terminal tab gives the window the foreground and the
      // terminal the keyboard. Ctrl+Tab then goes to the next tab.
      const at = order.indexOf(terminal)
      const tab = tabs[at]!
      const next = order[(at + 1) % order.length]
      await input(session, [
        { click: [tab.x, tab.y] },
        { keys: ['Control', 'Tab'] },
      ])
      await until(
        async () => (await activeTitle(session)) === next,
        `Ctrl+Tab moves from ${terminal} to ${next}`,
      )

      // Ctrl+Shift+PageUp moves the active tab one place to the left, or
      // Ctrl+Shift+PageDown to the right from the first place.
      const from = order.indexOf(next!)
      const step = from > 0 ? -1 : 1
      const moved = [...order]
      moved.splice(from, 1)
      moved.splice(from + step, 0, next!)
      await input(session, [
        { keys: ['Control', 'Shift', step < 0 ? 'PageUp' : 'PageDown'] },
      ])
      await until(
        async () => (await titles(session)).join('\n') === moved.join('\n'),
        `the move of ${next} gives ${moved.join(', ')}`,
      )

      // A drag of the last tab onto the left part of the first tab.
      const now = await strip(session)
      const last = now.at(-1)!
      const first = now[0]!
      await input(session, [
        { drag: [last.x, last.y, first.left + 6, first.y] },
      ])
      const dragged = [
        last.title,
        ...now.slice(0, -1).map(({ title }) => title),
      ]
      await until(
        async () => (await titles(session)).join('\n') === dragged.join('\n'),
        `the drag of ${last.title} gives ${dragged.join(', ')}`,
      )

      // The workbench has no browser keys of WebView2: F5 and Ctrl+R do not
      // reload the page, and Ctrl+R opens Switch workspace, as in VS Code.
      // The keys start in the Explorer, because a terminal, which can have
      // the focus after the drag, gives Ctrl+R to its program.
      await (await session.findText('[role="treeitem"]', 'notes.md'))!.click()
      await session.run('window.vvKept = true')
      const page = () =>
        session.run<{ kept: boolean; focus: string; palette: string | null }>(
          `const focus = document.activeElement
           return {
             kept: window.vvKept === true,
             focus: focus ? focus.tagName + ' ' + (focus.getAttribute('aria-label') ?? focus.getAttribute('role') ?? '') : 'none',
             palette: document.querySelector('[role="combobox"]')?.getAttribute('aria-label') ?? null,
           }`,
        )
      await input(session, [{ keys: ['F5'] }])
      // A reload takes a moment, and it drops the mark of the page.
      await new Promise((done) => setTimeout(done, 1500))
      const afterF5 = await page()
      assert.ok(
        afterF5.kept,
        `F5 reloaded the page: ${JSON.stringify(afterF5)}`,
      )
      await input(session, [{ keys: ['Control', 'R'] }])
      await until(
        async () => (await page()).palette === 'Switch workspace' || undefined,
        'Ctrl+R opens Switch workspace',
      ).catch(async (thrown: unknown) => {
        throw new Error(`${String(thrown)}: ${JSON.stringify(await page())}`)
      })
      const afterR = await page()
      assert.ok(
        afterR.kept,
        `Ctrl+R reloaded the page: ${JSON.stringify(afterR)}`,
      )
      await session.keys([Key.escape])
    } finally {
      await session.close()
    }
  },
)

test(
  'the mouse side buttons navigate between files and a double-click resets the editor divider',
  { skip: !runs, timeout: 180_000 },
  async () => {
    const folder = join(environment.VVORKFLOW_ROOT!, 'mouse-input')
    mkdirSync(folder, { recursive: true })
    const names = ['first.md', 'second.md']
    for (const name of names)
      writeFileSync(join(folder, name), '# ' + name + '\n')
    const session = await Session.start(driver, app!, [folder], environment)
    try {
      const active = (name: string) =>
        until(
          async () =>
            (await activeTitle(session)) === name &&
            (await session.run<string>(
              'return document.activeElement?.getAttribute("aria-label")',
            )) === name,
          `The editor of ${name} has the focus`,
        )
      for (const name of names) {
        const row = await until(
          () => session.findText('[role="treeitem"]', name),
          `${name} shows in the Explorer`,
        )
        await row.click()
        await active(name)
        // Keep the preview and give the app the foreground with real input.
        const tab = (await strip(session)).find((item) => item.title === name)!
        await input(session, [{ doubleClick: [tab.x, tab.y, tab.x, tab.y] }])
        await until(
          async () =>
            (await session.run<string>(
              `return document.querySelector('.dv-active-group .dv-active-tab')?.getAttribute('aria-label')`,
            )) === name,
          `The tab of ${name} stays open`,
        )
      }
      await input(session, [{ xButton: 1 }])
      await active('first.md')
      await input(session, [{ xButton: 2 }])
      await active('second.md')

      await session.keys([Key.control, '\\'])
      const divider = () =>
        session.run<{ x: number; y: number; gap: number } | null>(
          `const groups = [...document.querySelectorAll('.dv-groupview')]
           const sash = document.querySelector('.dv-horizontal > .dv-sash-container > .dv-sash')
           const box = sash?.getBoundingClientRect()
           if (!box?.width || !box.height || groups.length !== 2) return null
           const x = Math.round(box.left + box.width / 2)
           const y = Math.round(box.top + Math.min(60, box.height / 2))
           if (document.elementFromPoint(x, y) !== sash) return null
           return { x, y, gap: Math.abs(groups[0].clientWidth - groups[1].clientWidth) }`,
        )
      // The divider is only four CSS pixels wide. Aim with the real pointer
      // after the split, and check what WebView2 hit before pressing.
      await session.run(`window.vvDivider = { scale: devicePixelRatio }
        for (const type of ['pointermove', 'pointerdown', 'pointerup', 'dblclick'])
          window.addEventListener(type, (e) => {
            window.vvDivider[type] = [e.clientX, e.clientY, e.target.getAttribute?.('class')]
          }, true)`)
      const failed = async (error: unknown): Promise<never> => {
        const seen = await session.run('return window.vvDivider')
        throw new Error(
          `${String(error)}. Divider: ${JSON.stringify(await divider())}. Pointer: ${JSON.stringify(seen)}`,
          { cause: error },
        )
      }
      const first = await until(async () => {
        const point = await divider()
        if (!point || point.gap > 1) return
        await input(session, [{ move: [point.x, point.y] }])
        return (await session.run<boolean>(
          `return !!document.querySelector('.dv-sash:hover')`,
        ))
          ? point
          : undefined
      }, 'The pointer is on the vertical divider').catch(failed)
      await input(session, [
        { drag: [first.x, first.y, first.x - 80, first.y] },
      ])
      const moved = await until(async () => {
        const current = await divider()
        return current && current.gap > 80 ? current : undefined
      }, 'The two groups have different widths').catch(failed)
      await input(session, [
        { doubleClick: [moved.x, moved.y, moved.x, moved.y] },
      ])
      await until(async () => {
        const current = await divider()
        return current && current.gap <= 1
      }, 'The two groups have equal widths').catch(failed)
    } finally {
      await session.close()
    }
  },
)

/**
 * A script of the page that keeps the pointer and the mouse events of the
 * window in `window.vvPointerLog`, with the element of each, so that a test
 * can tell where a press went.
 */
const pointerLog = `
  const name = (element) => element instanceof Element
    ? element.tagName.toLowerCase() + (element.className && typeof element.className === 'string' ? '.' + element.className.trim().split(/\\s+/).join('.') : '')
    : String(element)
  const log = (window.vvPointerLog = [])
  const entry = (type, event) => ({
    type,
    target: name(event.target),
    detail: event.detail,
    x: Math.round(event.clientX),
    y: Math.round(event.clientY),
    buttons: event.buttons,
    prevented: event.defaultPrevented,
  })
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick', 'focusin', 'lostpointercapture'])
    window.addEventListener(type, (event) => log.push(entry(type, event)), true)
  // The listeners of dockview on the window come after each other listener:
  // an event that stops on its way never reaches them.
  for (const type of ['pointerup', 'pointercancel'])
    window.addEventListener(type, (event) => log.push(entry(type + ' at the end', event)))
  let moves = 0
  window.addEventListener('pointermove', (event) => {
    if (event.buttons && moves++ < 8) log.push(entry('pointermove', event))
  }, true)
`

/**
 * A point of the tab strip of a group, the active group by default, on the
 * middle of its height: 60 px after the last tab, or `fromRight` px left of
 * the right edge of the strip. Also the elements there, from the top, the
 * room after the last tab, and the edges of the strip and of the window. No
 * point after the last tab when the tabs fill the strip.
 */
const stripPoint = (session: Session, group?: number, fromRight?: number) =>
  session.run<{
    x: number
    y: number
    under: string[]
    space: number
    stripRight: number
    windowWidth: number
  } | null>(
    `const [index, fromRight] = arguments
     const groups = [...document.querySelectorAll('.dv-groupview')]
     const group = index === null ? document.querySelector('.dv-active-group') : groups[index]
     const header = group.querySelector('.dv-tabs-and-actions-container').getBoundingClientRect()
     const tabs = [...group.querySelectorAll('.dv-tab')].map((tab) => tab.getBoundingClientRect()).filter((box) => box.width > 0)
     const end = Math.max(header.left, ...tabs.map((box) => box.right))
     const right = group.querySelector('.dv-right-actions-container').getBoundingClientRect()
     const limit = right.width > 0 ? right.left : header.right
     const space = Math.round(limit - end)
     if (fromRight === null && space < 12) return null
     const x = Math.round(fromRight === null ? end + Math.min(60, space / 2) : header.right - fromRight)
     const y = Math.round(header.top + header.height / 2)
     const under = document.elementsFromPoint(x, y).slice(0, 4).map((element) =>
       element.tagName.toLowerCase() + '.' + [...element.classList].join('.'))
     return { x, y, under, space, stripRight: Math.round(header.right), windowWidth: innerWidth }`,
    group ?? null,
    fromRight ?? null,
  )

/** The names of the untitled tabs of the window. */
const untitled = (session: Session) =>
  session.run<string[]>(
    `return [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent.trim().match(/^Untitled-\\d+/)?.[0]).filter(Boolean)`,
  )

/** The element with the keyboard focus. */
const focused = (session: Session) =>
  session.run<string>(
    `const element = document.activeElement
     return element ? element.tagName.toLowerCase() + '.' + [...element.classList].join('.') + (element.getAttribute('aria-label') ? '[' + element.getAttribute('aria-label') + ']' : '') : 'none'`,
  )

test(
  'a double-click of the mouse of the system on the empty part of a tab strip opens an untitled tab',
  { skip: !runs, timeout: 600_000 },
  async () => {
    const folder = join(environment.VVORKFLOW_ROOT!, 'strip-input')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# strip-input\n')
    const session = await Session.start(driver, app!, [folder], environment)
    // Each case gives its result, and the test fails at the end with all of
    // them, so one run tells each case.
    const results: string[] = []
    let failed = false
    /** Marks the active tab, which `activate` makes active again. */
    const mark = (name: string) =>
      session.run(
        `document.querySelector('.dv-active-group .dv-tab.dv-active-tab').setAttribute('data-vv-target', arguments[0])`,
        name,
      )
    /** Makes the marked tab active, with the keyboard focus in its content. */
    async function activate(name: string) {
      const tab = await session.find(`[data-vv-target="${name}"]`)
      await tab!.click()
      if (name === 'terminal')
        await until(
          async () =>
            (await session.run<boolean>(
              `return document.activeElement?.matches('.dv-active-group textarea[aria-label="Terminal input"]') ?? false`,
            )) || undefined,
          'the terminal has the keyboard focus',
        )
    }
    /**
     * Double-clicks a point of the strip of a group, checks a new untitled
     * tab, and closes it with the middle button, so that the strip keeps its
     * tabs.
     */
    async function doubleClick(
      layout: string,
      place: {
        group?: number
        fromRight?: number
        move?: number
        jitter?: number
      } = {},
    ) {
      const move = place.move ?? 0
      const jitter = place.jitter ?? 0
      const point = await stripPoint(session, place.group, place.fromRight)
      if (!point) {
        results.push(`${layout}: no empty part`)
        return
      }
      const before = await untitled(session)
      const focus = await focused(session)
      await session.run(pointerLog)
      await input(session, [
        {
          doubleClick: [
            point.x,
            point.y,
            point.x + move,
            point.y + move / 2,
            jitter,
            jitter / 2,
          ],
        },
      ])
      const added = await until(
        async () => {
          const names = (await untitled(session)).filter(
            (name) => !before.includes(name),
          )
          return names.length ? names : undefined
        },
        'a new untitled tab',
        3_000,
      ).catch(() => [] as string[])
      // A group drag that did not end follows the pointer with its ghost.
      await input(session, [{ move: [point.x - 40, point.y + 4] }])
      const ghost = await session.run<boolean>(
        `return [...document.body.querySelectorAll(':scope > *')].some((element) => element.textContent?.startsWith('Multiple Panels'))`,
      )
      const log = await session.run<unknown>('return window.vvPointerLog')
      // A first press that moves past the area of a double-click of the
      // system makes the second press a new single click (detail 1), as in
      // each app: it opens nothing, and it must leave no drag.
      const expected = !jitter
      const opened = added.length > 0
      if (opened !== expected || ghost) failed = true
      results.push(
        `${layout}: ${added.length ? 'opened' : 'nothing opened'}${opened !== expected ? ' (NOT AS EXPECTED)' : ''}${ghost ? ', A GROUP DRAG STAYS' : ''} ${JSON.stringify({ point, focus, after: await focused(session), strip: await titles(session), log })}`,
      )
      // A click ends a drag that stays, so that the next case starts clean.
      if (ghost) await input(session, [{ click: [point.x, point.y] }])
      if (added.length)
        await session.run(
          `for (const tab of document.querySelectorAll('[role="tab"]'))
             if (arguments[0].includes(tab.textContent.trim().match(/^Untitled-\\d+/)?.[0]))
               tab.querySelector('.group')?.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }))`,
          added,
        )
    }
    /** The cases of one active tab in one group, near the tabs and at the right end. */
    async function cases(name: string) {
      for (const [label, place] of [
        ['60 px after the last tab, no move', {}],
        ['60 px after the last tab, a move of 2 px', { move: 2 }],
        [
          '60 px after the last tab, a move of 6 px in the first press',
          { jitter: 6 },
        ],
        ['12 px left of the right end', { fromRight: 12 }],
        ['6 px left of the right end', { fromRight: 6 }],
        ['2 px left of the right end', { fromRight: 2 }],
      ] as const) {
        await activate(name)
        await doubleClick(`one group, ${name} active, ${label}`, place)
      }
    }
    try {
      await until(
        () => session.findText('[role="treeitem"]', 'notes.md'),
        'notes.md shows in the Explorer',
      )
      await doubleClick('one group, the Welcome tab only')
      // The layout of the failure: one group whose active tab is a
      // terminal with the keyboard focus.
      await newTerminal(session)
      await until(
        async () =>
          (await session.run<boolean>(
            `return document.activeElement?.matches('.dv-active-group textarea[aria-label="Terminal input"]') ?? false`,
          )) || undefined,
        'the new terminal has the keyboard focus',
      )
      await mark('terminal')
      await cases('terminal')
      // The condition of the failure on a computer: a composition of the
      // Korean IME is active in the focused terminal at the press. CDP gives
      // the edits of the IME, as Chromium's TSF bridge does; the IME of
      // Windows is not on the runner.
      const port = process.env.VVORKFLOW_WEBVIEW2_PORT
      if (port) {
        const cdp = await Cdp.connect(Number(port))
        try {
          await activate('terminal')
          for (const [code, text] of [
            ['KeyG', 'ㅎ'],
            ['KeyK', '하'],
          ] as const) {
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'rawKeyDown',
              windowsVirtualKeyCode: 229,
              key: 'Process',
              code,
            })
            await cdp.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            })
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code })
          }
          await doubleClick(
            'one group, terminal active, a Korean composition at the press',
          )
          await activate('terminal')
          for (const syllable of SYLLABLES.slice(0, 2))
            await compose(cdp, syllable)
          await cdp.send('Input.insertText', { text: ' ' })
          const shown = await until(async () => {
            const text = await screen(session)
            return text.includes('한글') ? text : undefined
          }, '한글 shows in the terminal').catch(() => screen(session))
          const once = shown.includes('한글') && !/하하|한한|글글/.test(shown)
          if (!once) failed = true
          results.push(
            `a Korean composition at the press, then 한글: ${once ? 'each syllable once' : 'NOT ONCE'} ${JSON.stringify(shown.replace(/\s+/g, ' ').slice(-160))}`,
          )
        } finally {
          cdp.close()
        }
      }
      const row = await session.findText('[role="treeitem"]', 'notes.md')
      await row!.click()
      await session.keys([Key.enter])
      await until(
        async () => (await activeTitle(session)) === 'notes.md',
        'the tab of notes.md is active',
      )
      await mark('file')
      await cases('file')
      // Two groups: the first press on the strip of the group that is not
      // active makes it active.
      await session.keys([Key.control, '\\'])
      await until(
        async () =>
          (await session.run<number>(
            "return document.querySelectorAll('.dv-groupview').length",
          )) === 2 || undefined,
        'Split editor right makes two groups',
      )
      await doubleClick('two groups, the left group that is not active', {
        group: 0,
      })
      await doubleClick('two groups, the right group that is not active', {
        group: 1,
      })
    } finally {
      await session.close()
    }
    assert.ok(!failed, results.join('\n'))
    console.log(results.join('\n'))
  },
)

/**
 * The modes of the xterm.js terminal of the active tab, which the app keeps
 * in a ref of its terminal surface: whether a mode that a program in ConPTY
 * writes reaches the terminal.
 */
const terminalModes = (session: Session) =>
  session.run<{
    bracketedPaste: boolean
    kitty: boolean
    win32: boolean
  } | null>(
    `for (let element = document.querySelector('.dv-active-group .xterm'); element; element = element.parentElement) {
       const key = Object.keys(element).find((name) => name.startsWith('__reactFiber$'))
       for (let fiber = key && element[key]; fiber; fiber = fiber.return)
         for (let hook = fiber.memoizedState; hook && typeof hook === 'object' && 'next' in hook; hook = hook.next) {
           const terminal = hook.memoizedState && hook.memoizedState.current
           if (terminal && terminal.modes && typeof terminal.paste === 'function') {
             const keys = terminal._core && terminal._core._keyboardService
             return { bracketedPaste: terminal.modes.bracketedPasteMode, kitty: !!keys && keys.useKitty, win32: !!keys && keys.useWin32InputMode }
           }
         }
     }
     return null`,
  )

/**
 * Clears the clipboard of the runner, and then puts an image with no text on
 * it when `image` is true.
 */
function setClipboard(image: boolean | string) {
  const commands = [
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    '[System.Windows.Forms.Clipboard]::Clear()',
  ]
  if (typeof image === 'string')
    commands.push(
      '[System.Windows.Forms.Clipboard]::SetText($env:VV_TEST_CLIP)',
    )
  else if (image)
    commands.push(
      '[System.Windows.Forms.Clipboard]::SetImage((New-Object System.Drawing.Bitmap 7, 5))',
    )
  const set = spawnSync(
    'pwsh',
    ['-NoProfile', '-STA', '-Command', commands.join('; ')],
    {
      encoding: 'utf8',
      timeout: helperTime,
      env: {
        ...process.env,
        VV_TEST_CLIP: typeof image === 'string' ? image : '',
      },
    },
  )
  assert.equal(set.status, 0, String(set.error ?? (set.stderr || set.stdout)))
}

// Exercise the receiving PTY. Even a headless remote program must be able
// to open an image without looking at the computer's system clipboard.
test(
  'a terminal of another engine gets clipboard text and a readable image once',
  { skip: !runs, timeout: 300_000 },
  async (t) => {
    const own = mkdtempSync(join(tmpdir(), 'vv-remote-input-'))
    const local = runEnvironment(join(own, 'client'))
    const far = runEnvironment(join(own, 'server'))
    const folder = join(far.VVORKFLOW_ROOT!, 'remote')
    mkdirSync(folder)
    writeFileSync(join(folder, 'far.md'), '# remote\n')
    copyFileSync(join(here, 'paste-probe.cjs'), join(folder, 'paste-probe.cjs'))
    const start = join(local.VVORKFLOW_ROOT!, 'local')
    mkdirSync(start)
    writeFileSync(join(start, 'local.txt'), 'local')
    const port = await freePort()
    const token = randomBytes(24).toString('hex')
    const server = spawn(join(dirname(app!), 'vvorkflow-server.exe'), [], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...far,
        VVORKFLOW_REMOTE_PORT: String(port),
        VVORKFLOW_TOKEN: token,
      },
    })
    try {
      await until(() => listens(port), 'the remote engine listens')
      const session = await Session.start(driver, app!, [start], local)
      try {
        await until(
          () => session.findText('[role="treeitem"]', 'local.txt'),
          'the client shows its local file',
        )
        await openForward(session, port, token)
        await newTerminal(session)
        const read = async (
          name: string,
          contents: string | true,
          keys: string[] | 'edit',
        ) => {
          const path = join(folder, name + '.json')
          await typeInTerminal(
            session,
            'node paste-probe.cjs ' + name + ' ' + name + '.json claude remote',
          )
          await until(
            async () => (await screen(session)).includes(name + '-ready'),
            name + ' is ready',
          )
          const box = await session.run<[number, number]>(
            `const box = document.querySelector('.dv-active-group .xterm-screen').getBoundingClientRect()
             return [box.left + box.width / 2, box.top + box.height / 2]`,
          )
          setClipboard(contents)
          if (keys === 'edit') {
            await input(session, [{ click: box }])
            const edit = await until(
              () =>
                session.findText('[role="menubar"] [role="menuitem"]', 'Edit'),
              'Edit in the menu bar',
            )
            await edit.click()
          } else await input(session, [{ click: box }, { keys }])
          if (keys === 'edit' || keys.includes('F10')) {
            const item = await until(
              () => session.findText('[role="menuitem"]', 'Paste'),
              'Paste in the active menu',
            )
            await item.click()
          }
          await input(session, [{ keys: ['Q'] }])
          const data = JSON.parse(
            await until(
              async () =>
                existsSync(path)
                  ? readFileSync(path, 'utf8') || undefined
                  : undefined,
              name + ' receives the input',
            ),
          ) as { input: string; image?: number[] }
          t.diagnostic(name + ' ' + JSON.stringify(data))
          return data
        }
        const first = '한글 https://example.org/a#top'
        const lines = '첫 줄\r\nfile:///C:/folder/test.png'
        const pasted = await read('short', first, ['Control', 'V'])
        const menu = await read('menu', lines, ['Shift', 'F10'])
        const edited = await read('edittext', first, 'edit')
        const images = [
          await read('editimage', true, 'edit'),
          await read('image', true, ['Control', 'V']),
          await read('format', true, ['Control', 'Shift', 'V']),
          await read('insert', true, ['Shift', 'Insert']),
          await read('photo', true, ['Shift', 'F10']),
        ]
        const bracketed = (v: string) => '\x1b[200~' + v + '\x1b[201~q'
        assert.equal(pasted.input, bracketed(first))
        assert.equal(edited.input, bracketed(first))
        assert.equal(menu.input, bracketed(lines.replace('\r\n', '\r')))
        for (const result of images) assert.deepEqual(result.image, [7, 5])
      } finally {
        setClipboard(false)
        await session.close()
      }
    } finally {
      if (server.exitCode === null) server.kill()
      stopRun([], join(own, 'client'), app!)
      stopRun([], join(own, 'server'), app!)
    }
  },
)

test(
  'Alt+V and Ctrl+V with an image on the clipboard reach a program in a terminal as in Windows Terminal, and the program reads the image',
  { skip: !runs, timeout: 300_000 },
  async (t) => {
    // Claude Code pastes an image of the clipboard with Alt+V on Windows, or
    // learns of a paste from the empty bracketed paste of Ctrl+V, and then
    // reads the image itself (docs/architecture/terminals.md, "Paste
    // warnings", rule 3).
    const folder = join(environment.VVORKFLOW_ROOT!, 'paste-input')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# paste-input\n')
    for (const name of [
      'paste-probe.cjs',
      'console-records.ps1',
      'clipboard-image.ps1',
    ])
      copyFileSync(join(here, name), join(folder, name))
    const readers = [
      ['node', 'plain'],
      ['node', 'kitty'],
      ['bun', 'plain'],
      ['bun', 'kitty'],
      ['bun', 'claude'],
    ] as const
    const session = await Session.start(driver, app!, [folder], environment)
    const shows = (text: string | RegExp) =>
      until(
        async () => {
          const seen = await screen(session)
          return typeof text === 'string'
            ? seen.includes(text)
            : text.test(seen)
        },
        `${String(text)} shows`,
      )
    const seen: Record<string, unknown> = {}
    // Each reader runs in the terminal, and real keys of the system go to it:
    // Alt+V, Ctrl+V and q, which ends the reader.
    const read = async (name: string, line: string) => {
      const log = join(folder, `${name}.json`)
      await typeInTerminal(session, line)
      await shows(`${name}-ready`)
      // Whether the modes that the reader wrote through ConPTY reached the
      // terminal: bracketed paste, and the Kitty keys.
      seen[`${name}-modes`] = await terminalModes(session)
      const box = await session.run<{ x: number; y: number }>(
        `const box = document.querySelector('.dv-active-group .xterm-screen').getBoundingClientRect()
         return { x: box.left + box.width / 2, y: box.top + box.height / 2 }`,
      )
      await input(session, [
        { click: [box.x, box.y] },
        { keys: ['Alt', 'V'] },
        { keys: ['Control', 'V'] },
        { keys: ['Q'] },
      ])
      return JSON.parse(
        await until(
          async () =>
            existsSync(log)
              ? readFileSync(log, 'utf8') || undefined
              : undefined,
          `${name} writes its input`,
        ),
      ) as unknown
    }
    try {
      setClipboard(true)
      await until(
        () => session.findText('[role="treeitem"]', 'notes.md'),
        'notes.md shows in the Explorer',
      )
      await newTerminal(session)
      await until(
        async () => (await screen(session)).trim().length > 0,
        'the prompt shows',
      )
      seen.records = await read(
        'records',
        'pwsh -NoProfile -File console-records.ps1 -Name records -Log records.json',
      )
      // The reader that turns the win32 input mode off goes last: the mode
      // stays off in the terminal.
      for (const [runtime, keys] of readers)
        seen[`${runtime}-${keys}`] = await read(
          `${runtime}-${keys}`,
          `${runtime} paste-probe.cjs ${runtime}-${keys} ${runtime}-${keys}.json ${keys}`,
        )
      await typeInTerminal(
        session,
        'powershell -NoProfile -Sta -File clipboard-image.ps1',
      )
      await shows(/clipboard-(image \d+x\d+|empty)/)
      seen.clipboard = /clipboard-(image \d+x\d+|empty)/.exec(
        await screen(session),
      )?.[0]
    } catch (thrown) {
      throw new Error(
        `${String(thrown)}\nSeen: ${JSON.stringify(seen)}\nThe screen: ${await screen(session)}`,
        { cause: thrown },
      )
    } finally {
      try {
        await session.close()
      } finally {
        setClipboard(false)
      }
    }
    const report = JSON.stringify(seen)
    // The log of the job keeps what each reader got, also when it passes.
    t.diagnostic(report)
    // A reader of records gets the record of Windows Terminal for Alt+V:
    // the key V with its character and Alt. ConPTY gives it no record for
    // the empty bracketed paste, which only a reader of VT input gets: the
    // characters of its key presses are `v` and `q`, and the key releases
    // do not count.
    const pressed = (seen.records as number[][]).filter(
      ([, , , down]) => down === 1,
    )
    assert.equal(
      String.fromCharCode(
        ...pressed.flatMap(([, , character]) => (character ? [character] : [])),
      ),
      'vq',
      report,
    )
    assert.ok(
      pressed.some(
        ([key, , character, , state]) =>
          key === 0x56 && character === 0x76 && (state! & 3) > 0,
      ),
      report,
    )
    // The paste of the WebView takes the press of Ctrl+V, so the reader
    // sees the chord only as the release of V, with its control character
    // and Ctrl, between the press and the release of Ctrl.
    const records = seen.records as number[][]
    const control = (down: number) =>
      records.findIndex(
        ([key, , , pressed]) => key === 0x11 && pressed === down,
      )
    const release = records.findIndex(
      ([key, , character, down, state]) =>
        key === 0x56 && character === 0x16 && down === 0 && (state! & 0xc) > 0,
    )
    assert.ok(
      control(1) >= 0 && control(1) < release && release < control(0),
      report,
    )
    // Each mode that a reader writes through ConPTY reaches the terminal:
    // bracketed paste, and the Kitty keys, which take the place of the win32
    // input records.
    assert.deepEqual(
      seen['records-modes'],
      { bracketedPaste: true, kitty: false, win32: true },
      report,
    )
    // A reader of VT input gets exactly ESC v for Alt+V, or with the Kitty
    // keys CSI 118;3u, then the empty bracketed paste for Ctrl+V, then q.
    for (const [runtime, keys] of readers) {
      const kitty = keys !== 'plain'
      assert.deepEqual(
        seen[`${runtime}-${keys}-modes`],
        { bracketedPaste: true, kitty, win32: !kitty },
        `${runtime}-${keys}: ${report}`,
      )
      assert.equal(
        seen[`${runtime}-${keys}`],
        `${kitty ? '\x1b[118;3u' : '\x1bv'}\x1b[200~\x1b[201~q`,
        `${runtime}-${keys}: ${report}`,
      )
    }
    // A program in the terminal reads the image of the clipboard.
    assert.equal(seen.clipboard, 'clipboard-image 7x5', report)
  },
)

test(
  'a file that another program drags into the app drops on the row under the pointer',
  { skip: !runs, timeout: 180_000 },
  async () => {
    const folder = join(environment.VVORKFLOW_ROOT!, 'drop-input')
    mkdirSync(join(folder, 'inbox'), { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# drop-input\n')
    const outside = mkdtempSync(join(tmpdir(), 'vv-drop-'))
    const dropped = join(outside, 'dropped.txt')
    writeFileSync(dropped, 'from another program\n')
    const session = await Session.start(driver, app!, [folder], environment)
    try {
      await until(
        () => session.findText('[role="treeitem"]', 'inbox'),
        'inbox shows in the Explorer',
      )
      // The middle of the row of the folder, in CSS pixels of the page: the
      // drop handler of Tauri gives the point in device pixels, which the
      // web UI divides by the device pixel ratio.
      const row = await session.run<{ x: number; y: number }>(
        `const row = [...document.querySelectorAll('[role="treeitem"]')].find((item) => item.textContent.trim().startsWith('inbox'))
         const box = row.getBoundingClientRect()
         return { x: box.left + box.width / 2, y: box.top + box.height / 2 }`,
      )
      const scale = await session.run<number>('return devicePixelRatio')
      // What the page sees of the drag: each event of the drop handler of
      // Tauri, with its point in CSS pixels and the zone under it.
      const listening = await session.runAsync<true | string>(dragLog)
      assert.equal(listening, true, String(listening))
      const sent = spawnSync(
        'pwsh',
        [
          '-NoProfile',
          '-STA',
          '-File',
          dragScript,
          '-App',
          String(session.app!.pid),
          '-Scale',
          String(scale),
          '-X',
          String(row.x),
          '-Y',
          String(row.y),
          '-Path',
          dropped,
        ],
        { encoding: 'utf8' },
      )
      assert.equal(sent.status, 0, sent.stderr || sent.stdout)
      try {
        await until(
          () => session.findText('[role="dialog"]', 'Copy 1 item into inbox?'),
          'the question of the copy shows',
        )
      } catch (thrown) {
        const seen = await session.run<string>(
          `return JSON.stringify({
            events: window.vvDragLog ?? [],
            status: document.querySelector('footer[aria-label="Status"]')?.textContent
          })`,
        )
        throw new Error(
          `${String(thrown)}\nThe row: ${JSON.stringify(row)} in CSS pixels, scale ${scale}\nThe drag: ${sent.stdout.trim()}\nThe page: ${seen}`,
          { cause: thrown },
        )
      }
      await session.run(
        `[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent === 'Copy').click()`,
      )
      // The app makes the file of the copy and then writes it, so the test
      // waits for its text, and not only for the file.
      const copy = join(folder, 'inbox', 'dropped.txt')
      await until(
        async () =>
          (existsSync(copy) &&
            readFileSync(copy, 'utf8') === 'from another program\n') ||
          undefined,
        'the copy in inbox has the text of the dropped file',
      )
      // The copy question has ended. Its paths cannot start a second copy.
      await until(
        async () => !(await session.find('[role="dialog"]')),
        'the copy question closes',
      )
      const again = await session.runAsync<string>(
        `const done = arguments[arguments.length - 1]
         const sources = window.vvDragLog.find(event => event.type === 'drop').paths
         window.__TAURI_INTERNALS__.invoke('import_dropped_entries', {
           sources, destination: null
         }).then(() => done('allowed'), error => done(error.code))`,
      )
      assert.equal(again, 'permissionDenied')
    } finally {
      await session.close()
    }
  },
)

test(
  'a drag of an entry of the Explorer with the mouse of the system moves it, Ctrl copies it, and a drop splits a group or pastes in a terminal',
  { skip: !runs, timeout: 300_000 },
  async () => {
    const folder = join(environment.VVORKFLOW_ROOT!, 'drag-input')
    mkdirSync(join(folder, 'inbox'), { recursive: true })
    writeFileSync(join(folder, 'notes.md'), '# notes\n')
    writeFileSync(join(folder, 'todo.md'), '# todo\n')
    const session = await Session.start(driver, app!, [folder], environment)
    /** The start of the name of a row of the Explorer, in CSS pixels. */
    const rowAt = (name: string) =>
      until(
        () =>
          session.run<{ x: number; y: number } | null>(
            `const row = [...document.querySelectorAll('[role="treeitem"]')].find((item) => item.textContent.trim().startsWith(${JSON.stringify(name)}))
             if (!row) return null
             const box = row.getBoundingClientRect()
             return { x: box.left + Math.min(60, box.width / 2), y: box.top + box.height / 2 }`,
          ),
        `${name} shows in the Explorer`,
      )
    const drag = async (
      from: string,
      to: { x: number; y: number },
      hold?: string[],
    ) => {
      const start = await rowAt(from)
      await input(session, [{ drag: [start.x, start.y, to.x, to.y], hold }])
    }
    try {
      // A move asks nothing.
      await drag('notes.md', await rowAt('inbox'))
      await until(
        async () =>
          (existsSync(join(folder, 'inbox', 'notes.md')) &&
            !existsSync(join(folder, 'notes.md'))) ||
          undefined,
        'notes.md moves into inbox',
      )
      // Ctrl copies, and the file stays in its folder.
      await drag('todo.md', await rowAt('inbox'), ['Control'])
      await until(
        async () =>
          (existsSync(join(folder, 'inbox', 'todo.md')) &&
            existsSync(join(folder, 'todo.md'))) ||
          undefined,
        'todo.md copies into inbox',
      )
      assert.equal(await session.find('[role="dialog"]'), undefined)
      // The right edge of the editor group opens the file in a new group.
      const edge = await session.run<{ x: number; y: number }>(
        `const box = document.querySelector('[data-drop-zone="editor"] .dv-groupview').getBoundingClientRect()
         return { x: box.right - 16, y: box.top + box.height / 2 }`,
      )
      await drag('todo.md', edge)
      await until(
        async () =>
          (await session.run<number>(
            `return document.querySelectorAll('.dv-groupview').length`,
          )) === 2 || undefined,
        'the drop splits the editor group',
      )
      assert.equal(await activeTitle(session), 'todo.md')
      // A drop on a terminal pastes the path at its prompt.
      await newTerminal(session)
      const terminal = await until(
        () =>
          session.run<{ x: number; y: number } | null>(
            `const zone = document.querySelector('.dv-active-group [data-drop-zone="terminal"]')
             if (!zone?.querySelector('.xterm-screen')) return null
             const box = zone.getBoundingClientRect()
             return { x: box.left + box.width / 2, y: box.top + box.height / 2 }`,
          ),
        'the terminal shows',
      )
      await drag('todo.md', terminal)
      await until(
        async () => (await screen(session)).includes('todo.md') || undefined,
        'the path of todo.md reaches the prompt',
      )
    } finally {
      await session.close()
    }
  },
)
