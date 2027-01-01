// One debug WebView, one disposable PC. Never target the default adb device
// or use a developer's running desktop engine or its credentials.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium, expect, type Browser, type Page } from '@playwright/test'
import { until } from './webdriver.ts'

declare const window: {
  __TAURI_INTERNALS__: { invoke: typeof import('@tauri-apps/api/core').invoke }
}

const serial = process.env.VVORKFLOW_ANDROID_SERIAL
const pkg = 'io.github.vulpesfacility.vvorkflow'
const app = pkg + '.debug'

function adb(...args: string[]) {
  assert.ok(
    serial && /^emulator-\d+$/.test(serial),
    'Select a dedicated emulator',
  )
  return execFileSync('adb', ['-s', serial, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim()
}
function launch() {
  adb('shell', 'am', 'start', '-W', '-n', app + '/' + pkg + '.MainActivity')
}

test(
  'Android pairs to a PC, edits a workspace and reattaches to its terminal',
  {
    skip: !serial || process.platform === 'win32',
    timeout: 240_000,
  },
  async (t) => {
    assert.equal(adb('shell', 'getprop', 'ro.kernel.qemu'), '1')
    if (Number(adb('shell', 'getprop', 'ro.build.version.sdk')) >= 37)
      adb(
        'shell',
        'pm',
        'grant',
        app,
        'android.permission.ACCESS_LOCAL_NETWORK',
      )
    let browser: Browser | undefined
    let port: string | undefined
    let origin: { screenX: number; screenY: number; height: number }
    async function detach() {
      await browser?.close()
      browser = undefined
      if (port) adb('forward', '--remove', 'tcp:' + port)
      port = undefined
    }
    async function start() {
      await detach()
      adb('shell', 'am', 'force-stop', app)
      launch()
      const id = adb('shell', 'pidof', app)
      assert.match(id, /^\d+$/)
      const socket = 'webview_devtools_remote_' + id
      await until(
        async () =>
          adb('shell', 'cat', '/proc/net/unix').includes('@' + socket),
        'debug WebView',
      )
      port = adb('forward', 'tcp:0', 'localabstract:' + socket)
      // The socket can appear before the WebView has a page, or while its
      // URL is still empty. Attach once DevTools lists the app document.
      const endpoint = 'http://127.0.0.1:' + port
      origin = await until(async () => {
        const response = await fetch(endpoint + '/json/list', {
          signal: AbortSignal.timeout(2000),
        })
        const targets = (await response.json()) as {
          type: string
          url: string
          webSocketDebuggerUrl?: string
          description: string
        }[]
        const target = targets.find(
          (item) =>
            item.type === 'page' &&
            item.webSocketDebuggerUrl &&
            /^https?:\/\/tauri\.localhost\//.test(item.url),
        )
        if (!target) return
        const view = JSON.parse(target.description)
        if (
          view.visible &&
          Number.isFinite(view.screenX) &&
          Number.isFinite(view.screenY) &&
          view.height > 0
        )
          return {
            screenX: view.screenX,
            screenY: view.screenY,
            height: view.height,
          }
      }, 'visible app page in the debug WebView')
      // Three-button navigation can draw a background inside the app window.
      // Check the view itself: its position can differ from the system inset.
      const bar = adb('shell', 'dumpsys', 'activity', app).match(
        / 0,([1-9]\d*)-\d+,\d+ #\w+ android:id\/navigationBarBackground\b/,
      )
      if (bar)
        assert.ok(
          origin.screenY + origin.height <= Number(bar[1]),
          'The navigation bar background must not cover the WebView',
        )
      browser = await chromium.connectOverCDP(endpoint, {
        timeout: 10_000,
      })
      const context = browser.contexts()[0]
      const page = context.pages()[0]
      assert.ok(page, 'DevTools attached to the app page')
      page.setDefaultTimeout(10_000)
      return page
    }
    t.after(detach)
    let page: Page = await start()
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' })
    const tap = (name: string | RegExp) => button(name).click()
    // Change the display that contains the real WebView. A larger CSS
    // viewport in the test client would skip the activity and the insets.
    async function wide(check: () => Promise<void>) {
      const sizes = adb('shell', 'wm', 'size')
      const override = /Override size: (\d+x\d+)/.exec(sizes)?.[1]
      const initial = await page.evaluate<number>('innerWidth')
      const scale = await page.evaluate<number>('devicePixelRatio')
      const side = Math.round(960 * scale)
      const width = () => page.evaluate<number>('innerWidth')
      try {
        adb('shell', 'wm', 'size', `${side}x${side}`)
        await expect.poll(width).toBeGreaterThanOrEqual(840)
        await check()
      } finally {
        adb('shell', 'wm', 'size', override ?? 'reset')
      }
      await expect.poll(width).toBe(initial)
    }
    const back = () => tap('Back')
    const theme = (name: string) => page.getByRole('radio', { name })
    const fileSize = () => page.getByRole('group', { name: 'File text size' })
    const wrap = () => page.getByRole('switch', { name: 'Editor word wrap' })
    const automatic = () =>
      page.getByRole('switch', { name: 'Automatic update checks' })
    const licenses = 'Third-party licenses'
    const version = /^vvorkflow \d+\.\d+\.\d+$/
    const checkLicenses = async () => {
      const settings = page.getByRole('main', { name: 'Settings' })
      await expect(settings.getByText(version)).toBeVisible()
      await tap(licenses)
      const sheet = page.getByRole('dialog', { name: licenses })
      // A local debug APK can omit the notices.
      await expect(sheet).toContainText(
        /Third-party software in vvorkflow|This development build has no third-party notices/,
      )
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
      await expect(sheet).toBeHidden()
      await expect(button(licenses)).toBeFocused()
    }
    const resetSettings = async () => {
      await tap('Reset settings')
      await tap('Reset')
      await expect(theme('System')).toBeChecked()
      await expect(wrap()).toBeChecked()
      await expect(automatic()).toBeChecked()
    }
    await page
      .getByRole('heading', { name: /Your PCs|Connect to a PC/ })
      .waitFor()
    await expect(button(licenses)).toHaveCount(0)
    await expect(page.getByText(version)).toHaveCount(0)
    // Back must close Settings even on the root screen, where it would
    // otherwise leave the activity. Start from defaults on repeat runs.
    await tap('Settings')
    await resetSettings()
    const dark = async () => (await page.locator('html.dark').count()) === 1
    const wantDark = !(await dark())
    const chosen = wantDark ? 'Dark' : 'Light'
    await theme(chosen).check()
    await expect.poll(dark).toBe(wantDark)
    await fileSize().getByRole('button', { name: 'Increase' }).click()
    await wrap().click()
    await automatic().click()
    await expect(automatic()).not.toBeChecked()
    await checkLicenses()
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await expect(button('Settings')).toBeFocused()
    if (await button('Pair another PC').isVisible())
      await tap('Pair another PC')

    const host = spawn(
      'cargo',
      [
        'test',
        '--locked',
        '-p',
        'vvorkflow-server',
        '--test',
        'managed_access',
        'android_pc_fixture',
        '--',
        '--ignored',
        '--nocapture',
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const exited = once(host, 'exit')
    const results = createInterface({ input: host.stdout })[
      Symbol.asyncIterator
    ]()
    const wait = async (prefix: string) => {
      for (;;) {
        const line = await results.next()
        assert.ok(!line.done, 'PC fixture stopped before ' + prefix)
        if (line.value.startsWith(prefix))
          return line.value.slice(prefix.length)
      }
    }
    t.after(async () => {
      if (host.stdin.writable) host.stdin.end('done\n')
      const [code] = await exited
      assert.equal(code, 0)
    })
    const pc = JSON.parse(await wait('ANDROID_PC ')) as {
      port: number
      project: string
    }
    const fence = '```'
    appendFileSync(
      join(pc.project, 'README.md'),
      `\n${fence}mermaid\nflowchart LR\n  A --> B\n${fence}\n\n` +
        `${fence}dot\ndigraph Build { edit -> test }\n${fence}\n`,
    )
    const label = 'Test PC ' + pc.port
    await page.getByLabel('PC address').fill('10.0.2.2:' + pc.port)
    await page.getByLabel('PC name').fill(label)
    await tap('Pair with PC')
    const digits = page.getByText(/^\d{4} \d{4}$/)
    const code = await digits.innerText()
    assert.equal(code, await wait('ANDROID_CODE '))
    await tap('Codes match')
    host.stdin.write(code + '\n')
    await wait('ANDROID_CONNECTED')
    await button(/^group /).waitFor()
    await tap('Settings')
    await expect(fileSize()).toContainText('17px')
    await expect(wrap()).not.toBeChecked()
    await checkLicenses()
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await expect(button('Settings')).toBeFocused()
    await expect(page.getByText(/private-project/)).toHaveCount(0)
    await tap(/^group /)
    await page.getByText('Projects and worktrees').waitFor()
    await expect(page.getByText(/private-project/)).toHaveCount(0)
    await expect(button(/^another /)).toBeVisible()
    await tap(/^sample /)
    await tap('Open a copy of program.sh')
    const copy = page.getByRole('dialog')
    await expect(copy.getByRole('alert')).toContainText(
      'Programs from another computer do not open here',
    )
    await expect(button('Open copy')).toBeDisabled()
    await tap('Cancel')
    await expect(copy).toBeHidden()
    await tap('Open a copy of README.md')
    await expect(button('Open copy')).toBeEnabled()
    await tap('Cancel')
    await expect(copy).toBeHidden()
    await tap('README.md')
    const readme = page.getByRole('textbox', { name: 'README.md' })
    await expect(readme).toContainText('Workflow')
    await expect(readme).toHaveCSS('font-size', '17px')
    await expect(readme).not.toHaveClass(/cm-lineWrapping/)
    await readme.focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await page.keyboard.insertText(
      ' draft [PC](src/main.ts) [Web](https://example.org/) $\\frac{a}{b}$',
    )
    // Under 360 CSS px, Preview and Edit are the first action of More options.
    const switchView = async (name: 'Preview' | 'Edit') => {
      if (!(await button(name).isVisible())) await tap('More options')
      await tap(name)
    }
    await switchView('Preview')
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    await expect(preview.getByRole('heading')).toContainText('Workflow draft')
    // The worker draws nothing without the policy that the app core gives it.
    await expect(preview.locator('math mfrac')).toHaveCount(1)
    await expect(preview.getByRole('img', { name: 'Diagram' })).toBeVisible({
      timeout: 15_000,
    })
    const build = preview.getByRole('img', { name: 'Build' })
    await expect(build).toBeVisible({ timeout: 15_000 })
    await expect(build).toHaveJSProperty('complete', true)
    await expect(build).not.toHaveJSProperty('naturalWidth', 0)
    await preview.getByRole('link', { name: 'Web' }).click()
    await expect(page.getByRole('dialog')).toContainText('example.org')
    await tap('Cancel')
    await switchView('Edit')
    await expect(readme).toContainText('Workflow draft')
    const list = page.getByRole('region', { name: 'Workspace list' })
    const current = list.locator('button[aria-current="true"]')
    await expect(list).toBeHidden()
    await wide(async () => {
      await expect(readme).toContainText('Workflow draft')
      await expect(current).toContainText('README.md')
      await expect(current).toContainText('Draft')
      // The edit left the caret at the end of an unwrapped line. Bring
      // the start back into the pane before using screen coordinates.
      await readme.press('Control+Home')
      const first = page
        .locator('[aria-label="Workspace detail"] .cm-line')
        .first()
      await expect(first).toContainText('Workflow')
      await expect
        .poll(() =>
          page.evaluate('document.querySelector(".cm-scroller")?.scrollLeft'),
        )
        .toBe(0)
      const line = (await first.boundingBox())!
      const scale = await page.evaluate<number>('devicePixelRatio')
      const x = (at: number) =>
        String(origin.screenX + Math.round((line.x + at) * scale))
      const y = String(
        origin.screenY + Math.round((line.y + line.height / 2) * scale),
      )
      t.diagnostic(`First line at ${x(2)}, ${y}, scale ${scale}`)
      await page.evaluate(`
        window.vvPointers = []
        window.vvMoves = []
        window.vvLog = e => {
          if (window.vvMoves.length < 18) window.vvMoves.push([e.type, e.pointerType, e.target.nodeName, e.target.closest('.cm-content')?.ariaLabel, Math.round(e.clientX), Math.round(e.clientY)])
        }
        window.vvPointerLog = new AbortController()
        for(const type of ['pointerdown','pointermove','pointerup','pointercancel']){
          document.addEventListener(type,window.vvLog,{capture:true,signal:window.vvPointerLog.signal})
        }
        document.addEventListener('pointerdown', e =>
          window.vvPointers.push(e.pointerType),
          {capture:true, signal:window.vvPointerLog.signal})
      `)
      try {
        for (const tool of ['stylus', 'mouse'])
          adb('shell', 'input', tool, 'tap', x(20), y)
        await expect
          .poll(() => page.evaluate('window.vvPointers.join(",")'))
          .toBe('pen,mouse')
        await expect(readme).toContainText('Workflow draft')
        adb('shell', 'input', 'stylus', 'swipe', x(2), y, x(164), y, '320')
        await expect
          .poll(() => page.evaluate('window.getSelection()?.toString()'))
          .toContain('Workflow')
      } finally {
        t.diagnostic(
          await page.evaluate<string>('JSON.stringify(window.vvMoves)'),
        )
        await page.evaluate('window.vvPointerLog.abort()')
      }
      t.diagnostic(
        'The wide WebView received a pen and a mouse and selected text with the pen.',
      )
      await expect(readme).toContainText('Workflow draft')
    })
    await expect(readme).toContainText('Workflow draft')
    await expect(list).toBeHidden()
    // The action of More options asks, and the button of the question
    // discards.
    await tap('More options')
    await tap('Discard changes')
    await tap('Discard changes')
    await expect(readme).not.toContainText('Workflow draft')
    await back()
    await expect(button('README.md')).toBeVisible()
    await tap('Terminal')
    await expect(page.getByRole('combobox')).toHaveValue(/\/sample$/)
    await page.getByText(/No running terminals/).waitFor()
    await tap('Files')
    await back()
    await back()
    await tap(/^sample /)
    await tap('src')
    await tap('main.ts')
    const disk = join(pc.project, 'src/main.ts')
    const editor = () => page.getByRole('textbox', { name: 'main.ts' })
    const append = async (text: string) => {
      await editor().click()
      await page.keyboard.press('Control+Home')
      await page.keyboard.press('End')
      await page.keyboard.insertText(text)
    }
    await append('2')
    adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_S')
    await expect
      .poll(() => readFileSync(disk, 'utf8'))
      .toBe('const value = 12\r\n')
    await tap('More options')
    await expect(button('Discard changes')).toHaveCount(0)
    await tap('More options')
    assert.equal(readFileSync(disk, 'utf8'), 'const value = 12\r\n')
    await append('3')
    writeFileSync(disk, 'const value = 99\n')
    const conflict = () => page.getByText(/file changed on the PC/)
    await conflict().waitFor()
    await expect(button('Save')).toBeDisabled()
    await back()
    await expect(page.getByText('Draft')).toBeVisible()
    await tap('Terminal')
    const proof = join(pc.project, 'terminal-proof')
    // The full input method history can exceed the buffer of execFileSync.
    const keyboardShown = () =>
      /\bmInputShown=true\b/.test(
        adb('shell', 'dumpsys input_method | grep mInputShown='),
      )
    async function terminalCenter() {
      // A script can focus the textarea even when a finger cannot open the
      // keyboard. The restored PTY grid can be wider than the phone until
      // the PC answers the resize. Tap the center of the visible host.
      await expect(button('Enter')).toBeEnabled()
      await expect(page.locator('.xterm-screen')).toBeVisible()
      const box = await page.locator('[data-terminal]').boundingBox()
      assert.ok(box)
      const scale = await page.evaluate<number>('devicePixelRatio')
      // adb uses device pixels from the display origin, including system bars.
      const x = origin.screenX + Math.round((box.x + box.width / 2) * scale)
      const y = origin.screenY + Math.round((box.y + box.height / 2) * scale)
      return { x, y, scale }
    }
    async function command(line: string, expected: string) {
      const { x, y } = await terminalCenter()
      adb('shell', 'input', 'tap', String(x), String(y))
      await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
      await until(
        async () => keyboardShown(),
        'soft keyboard after a tap on the terminal',
      )
      await page.keyboard.type(line)
      await tap('Enter')
      await until(
        async () => readFileSync(proof, 'utf8') === expected,
        'terminal command on the PC',
      )
    }
    // Attach to a PC-created shell. Leaving the view preserves it. An end
    // event from the PC must remove the row without a manual refresh.
    await tap(/\/sample$/)
    await wide(async () => {
      await expect(page.locator('.xterm-screen')).toBeVisible()
      await expect(button('New terminal')).toBeVisible()
      await expect(current).toBeVisible()
      t.diagnostic(
        `Physical keyboard in the WebView: ${await page.evaluate('!!window.__VV_HARD_KEYBOARD__')}`,
      )
      await expect(button('Enter')).toBeVisible()
      // A pen selects the cells of the PC terminal through the real
      // WebView. Only a visible selection rectangle counts as a drag.
      const printed = page
        .locator('.xterm-rows > div')
        .filter({ hasText: 'VV_ORIGIN' })
        .first()
      await expect(printed).toBeVisible()
      const row = (await printed.boundingBox())!
      const scale = await page.evaluate<number>('devicePixelRatio')
      const x = (at: number) =>
        String(origin.screenX + Math.round((row.x + at) * scale))
      const y = String(
        origin.screenY + Math.round((row.y + row.height / 2) * scale),
      )
      adb('shell', 'input', 'stylus', 'swipe', x(3), y, x(96), y, '350')
      const selection = page.locator('.xterm-selection > div').first()
      await expect(selection).toBeVisible()
      assert.ok((await selection.boundingBox())!.width > 50)
      t.diagnostic('The stylus selected terminal cells in the wide WebView.')
    })
    await expect(list).toBeHidden()
    async function checkKeyboard(what: string) {
      await until(async () => keyboardShown(), what)
      const input = page.locator('.xterm-helper-textarea')
      await expect(input).toBeFocused()
      await expect(input).not.toHaveAttribute('inputmode', 'none')
    }
    // Switch from an editor to the terminal while Android retires the
    // previous keyboard. The inset can briefly vanish during the new show.
    // Keep navigation out of the interval between the two inputs.
    const center = await terminalCenter()
    for (const gap of [665, 700, 710, 720, 805, 825]) {
      await page.evaluate(`
        const field = document.createElement('div')
        field.contentEditable = 'true'
        field.id = 'temporary-editor'
        field.textContent = 'Editor'
        field.style.cssText = 'position:fixed;top:48px;left:8px;z-index:10'
        document.body.append(field)
      `)
      await page.locator('#temporary-editor').click()
      await until(async () => keyboardShown(), 'soft keyboard in the editor')
      await page.waitForTimeout(400)
      await page.evaluate(
        "document.getElementById('temporary-editor').remove()",
      )
      await page.waitForTimeout(gap)
      adb('shell', 'input', 'tap', String(center.x), String(center.y))
      // The first visible frame alone does not prove the keyboard stayed open.
      await page.waitForTimeout(500)
      await checkKeyboard(`soft keyboard after switching inputs (${gap} ms)`)
    }
    await command('seq 1 150; echo "$VV_ORIGIN" > terminal-proof', 'desktop\n')
    // Change size and orientation. Swapping the dimensions avoids the
    // rotation screenshot that crashes the graphics driver of the CI image.
    const sizes = adb('shell', 'wm', 'size')
    const override = /Override size: (\d+x\d+)/.exec(sizes)?.[1]
    const size = override ?? /Physical size: (\d+x\d+)/.exec(sizes)?.[1]
    assert.ok(size)
    const [width, height] = size.split('x').map(Number)
    const display = () =>
      page.evaluate<string>('screen.width + "x" + screen.height')
    const initial = await display()
    try {
      for (const next of [`${width}x${height + 100}`, `${height}x${width}`]) {
        const before = await display()
        adb('shell', 'wm', 'size', next)
        await expect.poll(display).not.toBe(before)
        await checkKeyboard('soft keyboard after resize')
      }
    } finally {
      adb('shell', 'wm', 'size', override ?? 'reset')
    }
    await expect.poll(display).toBe(initial)
    await checkKeyboard('soft keyboard after restoring the size')
    // Back hides the IME while the input still has the focus. A real swipe
    // can reopen it even when the page never calls focus() a second time.
    assert.ok(keyboardShown())
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await until(async () => !keyboardShown(), 'hidden IME')
    await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
    const { x, y, scale } = await terminalCenter()
    const end = y + Math.round(27 * scale)
    adb(
      'shell',
      'input',
      'swipe',
      String(x),
      String(y),
      String(x),
      String(end),
      '430',
    )
    // Give Android time to deliver an asynchronous show request from touchend.
    await page.waitForTimeout(500)
    assert.equal(keyboardShown(), false)
    await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
    await command('echo again > terminal-proof', 'again\n')
    await back()
    await expect(button(/\/sample$/)).toBeVisible()
    await until(
      async () => !keyboardShown(),
      'hidden IME after leaving the terminal',
    )
    host.stdin.write('end-desktop\n')
    await wait('ANDROID_DESKTOP_ENDED')
    await page.getByText(/No running terminals/).waitFor()
    await tap('New terminal')
    await command(
      'export VV_MARK=phone; echo "$VV_MARK" > terminal-proof',
      'phone\n',
    )
    // While the PC cannot be reached, only Reconnecting shows, and the next
    // probe after the PC comes back restores the page with no Retry; the
    // longest wait between two probes is 10 seconds.
    host.stdin.write('pause\n')
    await wait('ANDROID_PAUSED')
    await page.getByText('Reconnecting…').waitFor()
    await expect(button('Enter')).toBeDisabled()
    host.stdin.write('resume\n')
    await wait('ANDROID_RESUMED')
    await expect(button('Enter')).toBeEnabled({ timeout: 20_000 })
    await expect(page.getByText('Reconnecting…')).toBeHidden()
    await command(
      'echo "${VV_MARK}-online" >> terminal-proof',
      'phone\nphone-online\n',
    )
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
    launch()
    await expect(page.getByText('Reconnecting…')).toBeHidden()
    await command(
      'echo "${VV_MARK}-back" >> terminal-proof',
      'phone\nphone-online\nphone-back\n',
    )
    await back()
    await tap('Files')
    await back()
    await back()
    await tap(/^another /)
    await tap('Terminal')
    await page.getByText(/No running terminals/).waitFor()

    // A process restart must keep both the local draft and the PC shell.
    page = await start()
    await expect(button('Settings')).toBeVisible()
    await expect.poll(dark).toBe(wantDark)
    await tap(new RegExp('^' + label + ' '))
    // Reset on the connected screen must preserve this PC and its drafts.
    await button(/^sample /).waitFor()
    await tap('Settings')
    await expect(theme(chosen)).toBeChecked()
    await expect(fileSize()).toContainText('17px')
    await expect(wrap()).not.toBeChecked()
    await expect(automatic()).not.toBeChecked()
    await resetSettings()
    await expect(fileSize()).toContainText('16px')
    await back()
    await tap(/^sample /)
    await tap(/^src\/main\.ts /)
    await conflict().waitFor()
    await expect(editor()).toContainText('const value = 123')
    await expect(editor()).toHaveClass(/cm-lineWrapping/)
    await tap('More options')
    await tap('Discard changes')
    await tap('Cancel')
    await tap('More options')
    await tap('Discard changes')
    await tap('Discard changes')
    await expect(editor()).toContainText('const value = 99')
    await back()
    await tap('Terminal')
    await tap(/\/sample$/)
    await command(
      'echo "${VV_MARK}-again" >> terminal-proof',
      'phone\nphone-online\nphone-back\nphone-again\n',
    )
    await tap('End terminal')
    await tap('Cancel')
    await tap('End terminal')
    await page.getByText('End terminal', { exact: true }).click()
    await page.getByText(/No running terminals/).waitFor()
    await tap('Files')
    // Revoke access during an edit. The same view keeps its draft, becomes
    // read-only and never attempts a PC write. A new connection must agree.
    await tap('main.ts')
    await append('4')
    await expect(button('Save')).toBeEnabled()
    host.stdin.write('read-only\n')
    await wait('ANDROID_READ_ONLY')
    await page.getByText(/Read only. Allow Change files/).waitFor()
    await expect(editor()).toHaveAttribute('contenteditable', 'false')
    await expect(editor()).toContainText('const value = 994')
    await expect(button('Save')).toBeDisabled()
    assert.equal(readFileSync(disk, 'utf8'), 'const value = 99\n')
    await back()
    await expect(button('Terminal')).toBeDisabled()
    await back()
    await back()
    await tap('Disconnect')
    await tap(new RegExp('^' + label + ' '))
    await tap(/^sample /)
    await expect(button('Terminal')).toBeDisabled()
    await expect(
      page.getByText(/allow Run terminals in Settings → Engine/),
    ).toBeVisible()
    await tap(/^src\/main\.ts /)
    await expect(editor()).toHaveAttribute('aria-readonly', 'true')
    await expect(editor()).toContainText('const value = 994')
    await expect(button('Save')).toBeDisabled()
    await tap('More options')
    await tap('Discard changes')
    await tap('Discard changes')
    await expect(editor()).toContainText('const value = 99')
    await back()
    await expect(button('main.ts')).toBeVisible()
    await back()
    await expect(button('src')).toBeVisible()
    await back()
    await tap('Disconnect')
    await tap('Forget ' + label)
    await tap('Forget PC')
    await expect(button('Forget ' + label)).toHaveCount(0)

    // Exercise the app core and Android intent, independent of the sheet.
    // A refusal of the app core is an engine error with a code and a message.
    const openLink = (url: string) =>
      page.evaluate(
        (url) =>
          window.__TAURI_INTERNALS__
            .invoke('open_link', { url })
            .catch((error: { code: string; message: string }) => {
              throw new Error(`${error.code}: ${error.message}`)
            }),
        url,
      )
    for (const url of [
      'intent://example.org',
      'file:///etc/passwd',
      'https://user@example.org/',
      'mailto:a@example.org',
    ]) {
      await assert.rejects(
        openLink(url),
        /invalidArgument: .*(scheme|user name|absolute HTTP)/,
      )
    }
    await openLink('HTTPS://Example.org/docs')
    launch()

    // Only the two valid release requests can leave the app.
    const openRelease = (tag?: string) =>
      page.evaluate(
        (tag) =>
          window.__TAURI_INTERNALS__
            .invoke('open_release_page', { tag })
            .catch((error: { code: string; message: string }) => {
              throw new Error(`${error.code}: ${error.message}`)
            }),
        tag,
      )
    for (const tag of [
      'v1.2.3?x',
      'v1.2.3#x',
      'v1.2.3%5c',
      'v1.2.3%2f',
      'v1.2.3//',
      'https://GITHUB.COM/vulpes-facility/vvorkflow/releases',
      'https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.16.0',
      'v1.2',
      'v1.2.3-rc',
    ]) {
      await assert.rejects(
        openRelease(tag),
        /invalidArgument: Invalid release tag/,
      )
    }
    await openRelease()
    launch()
    await openRelease('v0.16.0')
    launch()

    // The app core reads the Android manifest of the latest release over
    // HTTPS. Only a run that asks for it checks the answer, so the result of
    // CI does not depend on an outside host (docs/architecture/android.md,
    // "Checks").
    if (process.env.VVORKFLOW_ANDROID_RELEASE_CHECK === '1') {
      const newer = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('check_release'),
      )
      assert.ok(
        newer === null || /^v\d+\.\d+\.\d+$/.test(String(newer)),
        String(newer),
      )
      t.diagnostic('check_release returned ' + JSON.stringify(newer))
    }
  },
)
