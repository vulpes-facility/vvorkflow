import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

declare global {
  interface Window {
    openedLinks?: string[]
    externalEntries?: string[][]
    terminalInput?: string[]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
    looseCalls?: string[]
    locateDelay?: number
  }
}

// The files and the web addresses that a program names in a terminal: a
// click with the modifier of the system opens a file at its line, shows a
// folder in the Explorer, opens a file outside the open folders in a tab
// after a question, and opens a web address outside the app
// (docs/architecture/terminals.md, "Links").
const story = (platform: 'macos' | 'linux' | 'windows') =>
  `/iframe.html?id=screens-workbench--terminal-links&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

async function openTerminal(
  page: Page,
  platform: 'macos' | 'linux' | 'windows',
  remote = false,
) {
  // The test finds the text of a link in the DOM rows, so it turns WebGL off.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof original>
    ) {
      if (args[0] === 'webgl2') return null
      return original.apply(this, args)
    } as typeof original
  })
  const url = story(platform)
  await page.goto(
    remote ? url.replace('--terminal-links', '--terminal-links-remote') : url,
  )
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
}

/** The text of a line of the terminal, which the pointer moves over. */
const line = (page: Page, text: string) =>
  page.locator('.xterm-rows > div').filter({ visible: true, hasText: text })

/** Moves the pointer over a line, and tells if it shows a link there. */
async function hover(page: Page, text: string) {
  await line(page, text).hover({ force: true, position: { x: 12, y: 6 } })
}
const pointer = (page: Page) =>
  page.locator('.xterm-screen.xterm-cursor-pointer')

/** Asks for the presses, the releases and the drags, in SGR reports. */
const askForMouse = (page: Page) =>
  page.evaluate(() => window.terminalOutput!('\x1b[?1002h\x1b[?1006h'))

/**
 * Takes the mouse reports that the program got: the button with its
 * modifiers, then `M` for a press or a drag and `m` for a release.
 */
const mouseReports = (page: Page) =>
  page.evaluate(() => {
    const input = (window.terminalInput ?? []).join('')
    window.terminalInput = []
    return [...input.matchAll(/\[<(\d+);\d+;\d+([Mm])/g)].map(
      ([, button, end]) => button + end,
    )
  })

for (const remote of [false, true]) {
  test(`a terminal link opens a page in the default app and its menu keeps the editor (remote ${remote})`, async ({
    page,
  }) => {
    await openTerminal(page, 'linux', remote)
    if (remote)
      await expect(
        page.locator('footer').getByRole('button', { name: /^Build box/ }),
      ).toBeVisible()
    await page.evaluate(() =>
      window.terminalOutput!(
        '\x1b[2J\x1b[3;1H./page.HTML:3:5\r\n\x1b]8;;file:///tmp/report.htm\x07Report link\x1b]8;;\x07',
      ),
    )
    const point = { force: true, position: { x: 12, y: 6 } }
    const opened = () => page.evaluate(() => window.externalEntries)
    await askForMouse(page)
    await hover(page, 'Report link')
    await expect(pointer(page)).toHaveCount(1)
    await line(page, 'Report link').click({ ...point, modifiers: ['Control'] })
    await expect.poll(opened).toEqual([['', 'report', 'open']])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await hover(page, 'page.HTML')
    await expect(pointer(page)).toHaveCount(1)
    await line(page, 'page.HTML').click({ ...point, modifiers: ['Control'] })
    await expect.poll(opened).toEqual([
      ['', 'report', 'open'],
      ['/code/vvorkflow.terminal-tabs', 'page.HTML', 'open'],
    ])
    // The program could open them too, on the computer of the engine.
    expect(await mouseReports(page)).toEqual([])
    await page.evaluate(() => window.terminalOutput!('\x1b[?1002l'))
    const tab = page.getByRole('tab', { name: /^page\.HTML/ })
    await expect(tab).toHaveCount(0)
    await line(page, 'page.HTML').click({ ...point, button: 'right' })
    const first = page.getByRole('menuitem').first()
    await expect(first).toHaveText('Open in tab')
    await first.click()
    await expect(tab).toBeVisible()
    await expect(
      page.locator('.cm-lineNumbers:visible .cm-activeLineGutter'),
    ).toHaveText('3')
  })
}

test('a window of a remote engine opens a file outside the open folders to read, with no question', async ({
  page,
}) => {
  await openTerminal(page, 'linux', true)
  await expect(
    page.locator('footer').getByRole('button', { name: /^Build box/ }),
  ).toBeVisible()
  await page.evaluate(() =>
    window.terminalOutput!(
      '\x1b[2J\x1b[3;1H/etc/hosts:1\r\n~/notes/plan.md\r\n/tmp/shot.png',
    ),
  )
  const calls = () => page.evaluate(() => window.looseCalls)
  const terminal = page.getByRole('tab', { name: /^zsh/ })
  /** Opens the file of a link, whose tab tells its path and that it only reads. */
  async function open(text: string, path: string, name: RegExp) {
    await terminal.click()
    await hover(page, text)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, text).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: ['Control'],
    })
    await expect(page.getByRole('tab', { name })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const bar = page.locator('p:visible', { hasText: path })
    await expect(bar).toHaveText(`Read-only: outside the open folders${path}`)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }

  await open('/etc/hosts', '/etc/hosts', /^hosts/)
  const editor = page.locator('.cm-content:visible')
  await expect(editor).toHaveText('127.0.0.1 localhost')
  await expect(editor).toHaveAttribute('aria-readonly', 'true')
  await editor.click()
  await page.keyboard.type('edited')
  await page.keyboard.press('Control+s')
  await expect(editor).toHaveText('127.0.0.1 localhost')
  await expect(
    page.getByRole('tab', { name: /^hosts/ }),
  ).toHaveAccessibleDescription('')
  await audit(page)
  expect(await calls()).toEqual(['open hosts'])

  // Markdown shows as text and as its preview, and an image in its viewer.
  await open('plan.md', '/home/dev/notes/plan.md', /^plan\.md/)
  await expect(editor).toHaveText('# Plan')
  await page.keyboard.press('Control+Shift+V')
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible()
  await expect(
    page.locator('p:visible', { hasText: 'Read-only' }),
  ).toBeVisible()
  await open('shot.png', '/tmp/shot.png', /^shot\.png/)
  await expect(page.getByRole('img', { name: 'shot.png' })).toBeVisible()

  // A second click shows the open tab, and ends its own token.
  await open('/etc/hosts', '/etc/hosts', /^hosts/)
  await expect(page.getByRole('tab', { name: /^hosts/ })).toHaveCount(1)
  await expect
    .poll(calls)
    .toEqual([
      'open hosts',
      'open plan',
      'open shot',
      'open hosts',
      'close hosts',
    ])
})

// The engine decides which texts name a file, and the link is the longest one
// (docs/architecture/terminals.md, "Links", rule 5).
test('a name of a file is a link with a Korean word after it, in quotes and after a colon, and a word is none', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  const print = (text: string) =>
    page.evaluate(
      (text) => window.terminalOutput!('\x1b[2;1H\x1b[2K' + text),
      text,
    )
  const tab = page.getByRole('tab', { name: /^scratch\.md/ })
  for (const text of [
    'scratch.md를 고친다.',
    '“scratch.md”에 적는다',
    '`scratch.md`',
    '파일:scratch.md',
    '"./apps/../scratch.md"',
  ]) {
    await print(text)
    // xterm.js looks for a link again when the pointer reaches another line.
    await hover(page, 'gone.tsx')
    // The seventh character of the line is in the name in each of these.
    const at = { force: true, position: { x: 60, y: 6 } }
    await line(page, text).hover(at)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, text).click({ ...at, modifiers: ['Control'] })
    await expect(tab).toBeVisible()
    await page.keyboard.press('Control+w')
    await expect(tab).toHaveCount(0)
  }
  await print('apps gone.md 1.2.3')
  await hover(page, 'apps gone.md')
  await page.waitForTimeout(300)
  await expect(pointer(page)).toHaveCount(0)
})

// A link of a document can show another text than its path has
// (docs/architecture/files.md, "Paths of links").
test('a link of a Markdown document opens a file, shows a folder, asks before a file outside the open folders, and opens no other app', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  const editor = page.locator('.cm-content:visible')
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).click()
  await expect(editor).toContainText('# Job queue')
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(
    '[Page](./page.HTML?raw=1#top) [Sources](/apps/desktop/src) [Notes](../../etc/hosts) [Gone](gone%20now.md)\n',
  )
  await expect(editor).toContainText('[Page]')
  const tab = (name: RegExp) => page.getByRole('tab', { name })
  await tab(/^scratch\.md/).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open preview' }).click()
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  const link = (name: string) => preview.getByRole('link', { name })

  await link('Gone').click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'gone now.md does not exist.' }),
  ).toBeVisible()

  await link('Notes').click()
  const question = page.getByRole('dialog', {
    name: 'Open a file outside the workspace?',
  })
  await expect(question).toContainText('/etc/hosts')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toBeHidden()

  await link('Sources').click()
  await expect(page.getByRole('treeitem', { name: /^src/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  await link('Page').click()
  await expect(tab(/^page\.HTML/)).toHaveAttribute('aria-selected', 'true')
  expect(await page.evaluate(() => window.externalEntries)).toBeUndefined()
})

test('the app setting changes terminal links in a running session and can be cleared or reset', async ({
  page,
}) => {
  await openTerminal(page, 'macos')
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  await settings.click()
  const search = page.getByRole('textbox', { name: 'Search settings' })
  const label = 'Open terminal links in default app'
  const field = page.getByRole('textbox', { name: label })
  for (const word of ['link', 'html', 'browser', 'default app']) {
    await search.fill(word)
    await expect(field).toHaveValue('html, htm')
  }
  await field.fill(' .MD, js ')
  await field.press('Enter')
  await expect(field).toHaveValue('md, js')
  const terminal = page.getByRole('tab', { name: /^zsh/ })
  await terminal.click()
  const click = async (text: string) => {
    await hover(page, text)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, text).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: ['Meta'],
    })
  }
  await click('scratch.md')
  await expect
    .poll(() => page.evaluate(() => window.externalEntries))
    .toEqual([['/code/vvorkflow.terminal-tabs', 'scratch.md', 'open']])
  await page.evaluate(() =>
    window.terminalOutput!('\x1b[2;1H\x1b[2Kdist/index.js'),
  )
  await click('dist/index.js')
  await expect(page.locator('[data-slot="status-notice"]')).toContainText(
    'program or shortcut',
  )
  expect(await page.evaluate(() => window.externalEntries)).toHaveLength(1)
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await field.fill('')
  await field.press('Enter')
  await expect(field).toHaveValue('')
  await terminal.click()
  await click('scratch.md')
  await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toBeVisible()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Reset ' + label }).click()
  await expect(field).toHaveValue('html, htm')
})

for (const [platform, modifier] of [
  ['macos', 'Meta'],
  ['linux', 'Control'],
  ['windows', 'Control'],
] as const) {
  const windows = platform === 'windows'
  const sep = windows ? '\\' : '/'
  const path = (relative: string) => relative.replaceAll('/', sep)

  test(`on ${platform}, ${modifier}+click on a path of the output opens the file at its line, and a click does not`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const reference = path(
      'apps/desktop/src/pages/workbench/editor-area.tsx:3:5',
    )
    await hover(page, reference)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, reference).click({
      force: true,
      position: { x: 12, y: 6 },
    })
    await page.waitForTimeout(100)
    await expect(
      page.getByRole('tab', { name: /^editor-area\.tsx/ }),
    ).toHaveCount(0)

    await line(page, reference).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    await expect(
      page.getByRole('tab', { name: /^editor-area\.tsx/ }),
    ).toBeVisible()
    await expect(
      page.locator('.cm-lineNumbers:visible .cm-activeLineGutter'),
    ).toHaveText('3')
  })

  test(`on ${platform}, a file hyperlink opens in a tab, and a folder shows in the Explorer`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    await hover(page, 'scratch.md')
    await expect(pointer(page)).toHaveCount(1)
    await line(page, 'scratch.md').click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toBeVisible()

    await page.getByRole('tab', { name: windows ? /^pwsh/ : /^zsh/ }).click()
    const folder = path('/apps/desktop/src')
    await hover(page, folder)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, folder).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    const row = page.getByRole('treeitem', { name: /^src\b/ })
    await expect(row).toBeFocused()
    await expect(row).toHaveAttribute('aria-selected', 'true')
  })

  test(`on ${platform}, the menu of a file link opens it in another app, and the menu of a folder link shows it in the file manager`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const reveal = {
      macos: 'Reveal in Finder',
      linux: 'Show in File Manager',
      windows: 'Show in File Explorer',
    }[platform]
    const items = async () =>
      (await page.getByRole('menu').getByRole('menuitem').allTextContents())
        .slice(0, 4)
        .map((text) => text.replace(/(Copy|Paste).*/, '$1'))
    const reference = path(
      'apps/desktop/src/pages/workbench/editor-area.tsx:3:5',
    )
    await hover(page, reference)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, reference).click({
      force: true,
      button: 'right',
      position: { x: 12, y: 6 },
    })
    await expect(page.getByRole('menu')).toBeVisible()
    expect(await items()).toEqual([
      'Open in default app',
      platform === 'macos' ? 'Open with' : 'Open with…',
      reveal,
      'Copy',
    ])
    const action = windows ? 'Open with…' : 'Open in default app'
    await page.getByRole('menuitem', { name: action }).click()
    await expect
      .poll(() => page.evaluate(() => window.externalEntries?.at(-1)?.slice(1)))
      .toEqual([
        'apps/desktop/src/pages/workbench/editor-area.tsx',
        windows ? 'openWith' : 'open',
      ])

    const folder = path('/apps/desktop/src')
    await hover(page, folder)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, folder).click({
      force: true,
      button: 'right',
      position: { x: 12, y: 6 },
    })
    await expect(page.getByRole('menu')).toBeVisible()
    expect((await items()).slice(0, 2)).toEqual([reveal, 'Copy'])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused()
    // A menu from the keyboard has no link.
    await page.keyboard.press('Shift+F10')
    await expect(page.getByRole('menu')).toBeVisible()
    expect((await items())[0]).toBe('Copy')
  })

  test(`on ${platform}, a file outside the open folders opens in a tab after its question, and a missing file is no link`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const missing = path('apps/desktop/src/gone.tsx:1')
    await hover(page, 'scratch.md')
    await expect(pointer(page)).toHaveCount(1)
    await hover(page, missing)
    await page.waitForTimeout(300)
    await expect(pointer(page)).toHaveCount(0)

    const hosts = line(page, 'hosts')
    const point = { force: true, position: { x: 12, y: 6 } }
    // The engine gives the path of Windows in its verbatim form, and the
    // question shows its plain form.
    const file = windows ? 'C:\\Windows\\win.ini' : '/etc/hosts'
    const token = windows ? 'win' : 'hosts'
    const question = page.getByRole('dialog', {
      name: 'Open a file outside the workspace?',
    })
    const tab = page.getByRole('tab', {
      name: windows ? /^win\.ini/ : /^hosts/,
    })
    const calls = () => page.evaluate(() => window.looseCalls)
    await hover(page, 'hosts')
    await expect(pointer(page)).toHaveCount(1)
    await hosts.click({ ...point, modifiers: [modifier] })
    await expect(question).toBeVisible()
    await expect(question).toContainText(file)
    // Cancel has the focus first, so Enter opens nothing.
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(question).toBeHidden()
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused()
    await expect(tab).toHaveCount(0)
    expect(await calls()).toBeUndefined()

    // The dialog covered the screen, and xterm.js looks for a link again only
    // when the pointer reaches another cell of the screen, as a user moves
    // it: a move out of the screen and back to the same cell is not enough.
    await hover(page, 'scratch.md')
    await hover(page, 'hosts')
    await expect(pointer(page)).toHaveCount(1)
    await hosts.click({ ...point, modifiers: [modifier] })
    await question.getByRole('button', { name: 'Open' }).click()
    await expect(tab).toBeVisible()
    const editor = page.locator('.cm-content:visible')
    await expect(editor).toContainText(windows ? '16-bit' : 'localhost')
    await expect(page.locator('p', { hasText: file })).toHaveText(file)
    expect(await calls()).toEqual([`open ${token}`])

    // The tab of an open file shows with no question.
    await page.getByRole('tab', { name: windows ? /^pwsh/ : /^zsh/ }).click()
    await hover(page, 'scratch.md')
    await hover(page, 'hosts')
    await hosts.click({ ...point, modifiers: [modifier] })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(question).toBeHidden()
    await expect(tab).toHaveCount(1)

    // A save writes through the token, and the close of the tab ends it.
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' # edited')
    await expect(tab).toHaveAccessibleDescription('Unsaved changes')
    await page.keyboard.press(`${modifier}+s`)
    await expect(tab).toHaveAccessibleDescription('')
    expect(await calls()).toEqual([`open ${token}`, `write ${token}`])
    await page.keyboard.press(`${modifier}+w`)
    await expect(tab).toHaveCount(0)
    await expect
      .poll(calls)
      .toEqual([`open ${token}`, `write ${token}`, `close ${token}`])

    // While the program requests mouse reports, Shift+right-click opens the
    // menu, whose first item opens the file in a tab.
    await page.getByRole('tab', { name: windows ? /^pwsh/ : /^zsh/ }).click()
    await hover(page, 'pnpm test')
    await page.evaluate(() => window.terminalOutput!('\x1b[?1000h\x1b[?1006h'))
    await hover(page, 'hosts')
    await expect(pointer(page)).toHaveCount(1)
    await hosts.click({ ...point, button: 'right' })
    await expect(page.getByRole('menu')).toBeHidden()
    await hosts.click({ ...point, button: 'right', modifiers: ['Shift'] })
    const first = page.getByRole('menu').getByRole('menuitem').first()
    await expect(first).toHaveText('Open in tab')
    await first.click()
    await expect(question).toBeVisible()
    await question.getByRole('button', { name: 'Cancel' }).click()
    await expect(question).toBeHidden()
  })

  test(`on ${platform}, refused web addresses and hyperlinks have no pointer and do not open`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const opened = () => page.evaluate(() => window.openedLinks ?? [])
    const click = (text: string) =>
      line(page, text).click({
        force: true,
        position: { x: 12, y: 6 },
        modifiers: [modifier],
      })
    for (const text of [
      'https://user:secret@example.com',
      'Private report',
      'Missing slashes',
    ]) {
      await hover(page, 'Public report')
      await expect(pointer(page)).toHaveCount(1)
      await hover(page, text)
      await expect(pointer(page)).toHaveCount(0)
      await expect(page.locator('.xterm-hover')).toHaveCount(0)
      await click(text)
    }
    await hover(page, 'Public report')
    await expect(pointer(page)).toHaveCount(1)
    await click('Public report')
    await expect.poll(opened).toEqual(['https://example.com/a%20b'])
  })

  test(`on ${platform}, a hyperlink shows the address it opens even when its label names another host`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const label = 'https://good.example'
    const target = 'https://xn--bcher-kva.example/a%20b?part=1#top'
    const screen = page.locator('.xterm-screen:visible')
    const preview = screen.getByRole('region', { name: 'Link address' })
    const before = await screen.boundingBox()
    const opened = () => page.evaluate(() => window.openedLinks ?? [])

    const keyboard = page.locator('.xterm-helper-textarea:visible')
    await keyboard.focus()
    const input = () => page.evaluate(() => window.terminalInput ?? [])
    const sent = await input()
    await hover(page, label)
    await expect(preview).toHaveText(target)
    await expect(preview).not.toHaveAttribute('tabindex')
    expect(await screen.boundingBox()).toEqual(before)
    expect(await opened()).toEqual([])
    await preview.hover()
    await expect(preview).toBeVisible()
    await preview.click()
    await expect(keyboard).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    expect(await input()).toEqual(sent)

    await hover(page, 'Public report')
    await expect(preview).toHaveText('https://example.com/a%20b')
    await hover(page, 'scratch.md')
    await expect(preview).toHaveCount(0)
    await hover(page, label)
    await expect(preview).toHaveText(target)
    await line(page, label).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    await expect.poll(opened).toEqual([target])
    await hover(page, 'https://en.wikipedia.org')
    await expect(preview).toHaveCount(0)
  })

  test(`on ${platform}, ${modifier}+click on a web address of the output opens it outside the app, also on the last row of a wrapped address, and a click does not`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const opened = () => page.evaluate(() => window.openedLinks ?? [])
    const wiki = 'https://en.wikipedia.org/wiki/Rust_(programming_language)'
    await hover(page, wiki)
    await expect(pointer(page)).toHaveCount(1)
    await line(page, wiki).click({ force: true, position: { x: 12, y: 6 } })
    await page.waitForTimeout(100)
    expect(await opened()).toEqual([])
    await line(page, wiki).click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    await expect.poll(opened).toEqual([wiki])

    // The last row of the address that wraps is a part of the same link.
    await hover(page, 'pnpm test')
    await expect(pointer(page)).toHaveCount(0)
    await hover(page, '/end')
    await expect(pointer(page)).toHaveCount(1)
    await line(page, '/end').click({
      force: true,
      position: { x: 12, y: 6 },
      modifiers: [modifier],
    })
    await expect
      .poll(opened)
      .toEqual([wiki, `https://example.com/${'a'.repeat(300)}/end`])
  })

  test(`on ${platform}, a program that asks for the mouse gets each click except a ${modifier}+click on a link`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    await askForMouse(page)
    const opened = () => page.evaluate(() => window.openedLinks ?? [])
    const terminal = page.getByRole('tab', {
      name: windows ? /^pwsh/ : /^zsh/,
    })
    const point = { force: true, position: { x: 12, y: 6 } }
    const click = async (text: string) => {
      await hover(page, 'pnpm test')
      await hover(page, text)
      await expect(pointer(page)).toHaveCount(1)
      await line(page, text).click({ ...point, modifiers: [modifier] })
    }
    const wiki = 'https://en.wikipedia.org/wiki/Rust_(programming_language)'
    await click(wiki)
    await expect.poll(opened).toEqual([wiki])
    expect(await mouseReports(page), 'web address').toEqual([])
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused()
    await click('Public report')
    await expect.poll(opened).toEqual([wiki, 'https://example.com/a%20b'])
    expect(await mouseReports(page), 'web hyperlink').toEqual([])
    await click('scratch.md')
    await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toBeVisible()
    expect(await mouseReports(page), 'file hyperlink').toEqual([])
    await terminal.click()
    await click(path('apps/desktop/src/pages/workbench/editor-area.tsx:3:5'))
    await expect(
      page.getByRole('tab', { name: /^editor-area\.tsx/ }),
    ).toBeVisible()
    expect(await mouseReports(page), 'path').toEqual([])
    await terminal.click()

    // Ctrl is 16 in a report, and a report cannot tell Command.
    const held = modifier === 'Control' ? 16 : 0
    await hover(page, wiki)
    await line(page, wiki).click(point)
    expect(await mouseReports(page), 'no modifier').toEqual(['0M', '0m'])
    await line(page, 'pnpm test').click({ ...point, modifiers: [modifier] })
    expect(await mouseReports(page), 'no link').toEqual([
      `${held}M`,
      `${held}m`,
    ])
    expect(await opened()).toHaveLength(2)
  })

  test(`on ${platform}, a program gets a whole ${modifier}+click or no part of it when the link changes during the click`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      // The check of a path answers after the press.
      window.locateDelay = 1500
      // On Linux the browser pastes the selection of the system with the
      // middle button, which another test can fill at the same time.
      window.addEventListener(
        'paste',
        (event) => {
          event.preventDefault()
          event.stopImmediatePropagation()
        },
        true,
      )
    })
    await openTerminal(page, platform)
    await askForMouse(page)
    const opened = () => page.evaluate(() => window.openedLinks ?? [])
    const wiki = 'https://en.wikipedia.org/wiki/Rust_(programming_language)'
    const held = modifier === 'Control' ? 16 : 0
    const whole = [`${held}M`, `${held + 32}M`, `${held}m`]
    await page.keyboard.down(modifier)

    // The release is not on the link.
    await hover(page, wiki)
    await expect(pointer(page)).toHaveCount(1)
    await page.mouse.down()
    await hover(page, 'pnpm test')
    // Another button during the click is a part of the click.
    await page.mouse.down({ button: 'middle' })
    await page.mouse.up()
    await page.mouse.up({ button: 'middle' })
    expect(await mouseReports(page), 'release elsewhere').toEqual([])

    // The press is not on the link.
    await page.mouse.down()
    await hover(page, wiki)
    await page.mouse.up()
    expect(await mouseReports(page), 'press elsewhere').toEqual(
      expect.arrayContaining(whole),
    )

    // The program takes the link away during the press.
    await hover(page, 'pnpm test')
    await hover(page, wiki)
    await expect(pointer(page)).toHaveCount(1)
    await page.mouse.down()
    await page.evaluate(() => window.terminalOutput!('\x1b[2J\x1b[H$ '))
    await expect(pointer(page)).toHaveCount(0)
    await page.mouse.up()
    expect(await mouseReports(page), 'link gone').toEqual([])
    expect(await opened()).toEqual([])

    // The check of the path answers between the press and the release.
    const file = '~/notes/plan.md is the plan'
    await page.evaluate(
      (file) => window.terminalOutput!(`\x1b[3;1H${file}`),
      file,
    )
    await hover(page, file)
    await page.mouse.down()
    await expect(pointer(page)).toHaveCount(1)
    await page.mouse.up()
    await page.keyboard.up(modifier)
    expect(await mouseReports(page), 'late check').toEqual([
      `${held}M`,
      `${held}m`,
    ])
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}

test('the program gets both releases, drags and the next click after two buttons go down', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  await askForMouse(page)
  await hover(page, 'pnpm test')
  const buttons = ['left', 'middle', 'right'] as const
  for (const [first, second, release, last] of [
    [0, 2, 2, 0],
    [0, 2, 0, 2],
    [2, 0, 0, 2],
    [2, 0, 2, 0],
    [0, 1, 1, 0],
    [1, 2, 1, 2],
  ] as const) {
    await page.mouse.down({ button: buttons[first] })
    await page.mouse.down({ button: buttons[second] })
    await page.mouse.up({ button: buttons[release] })
    await page.mouse.up({ button: buttons[last] })
    await page.mouse.down()
    await page.mouse.up()
    expect(await mouseReports(page)).toEqual([
      first + 'M',
      second + 'M',
      release + 'm',
      last + 'm',
      '0M',
      '0m',
    ])
  }
  const row = await line(page, 'pnpm test').boundingBox()
  await page.mouse.down()
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(row!.x + 55, row!.y + 6)
  await page.mouse.up({ button: 'right' })
  await page.mouse.move(row!.x + 80, row!.y + 6)
  await page.mouse.up()
  expect(await mouseReports(page)).toEqual([
    '0M',
    '2M',
    '32M',
    '2m',
    '32M',
    '0m',
  ])
  // A mode change during a press must still remove the document listeners.
  await page.mouse.down()
  await page.mouse.down({ button: 'right' })
  await page.evaluate(() => window.terminalOutput!('\x1b[?1002l'))
  await page.mouse.up()
  await page.mouse.up({ button: 'right' })
  expect(await mouseReports(page)).toEqual(['0M', '2M'])
  // Chromium asks for the menu on release, after reporting stopped.
  // WebKit can ask on press, while the program still owns the mouse.
  const menu = page.getByRole('menu')
  if (await menu.isVisible()) {
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
  }
  await hover(page, 'pnpm test')
  await page.evaluate(() => window.terminalOutput!('\x1b[?1000h'))
  await page.mouse.down()
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(row!.x + 120, row!.y + 6)
  await page.mouse.up()
  await page.mouse.up({ button: 'right' })
  expect(await mouseReports(page)).toEqual(['0M', '2M', '0m', '2m'])
})

test('the first Escape closes the command palette with the pointer still on a hyperlink', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  const input = page.locator('.xterm-helper-textarea:visible')
  await input.focus()
  await hover(page, 'Public report')
  const preview = page.locator('.xterm-hover')
  await expect(preview).toBeVisible()
  await page.keyboard.press('Control+Shift+P')
  const palette = page.getByRole('combobox', { name: 'Command' })
  await expect(palette).toBeFocused()
  await expect(preview).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  await expect(input).toBeFocused()
})

test('a hyperlink under the pointer leaves Escape to the focused find field', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  const input = page.locator('.xterm-helper-textarea:visible')
  await input.focus()
  await hover(page, 'Public report')
  const preview = page.locator('.xterm-hover')
  await expect(preview).toBeVisible()
  await page.keyboard.press('Control+Shift+F')
  const field = page.getByRole('textbox', { name: 'Find in terminal' })
  await expect(field).toBeFocused()
  await expect(preview).toHaveCount(0)
  await hover(page, 'https://good.example')
  await expect(preview).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(field).toBeHidden()
  await expect(preview).toHaveCount(0)
  await expect(input).toBeFocused()
})

test('Win32 and Kitty get only the next Escape after the address closes', async ({
  page,
}) => {
  await openTerminal(page, 'windows')
  await page.locator('.xterm-helper-textarea:visible').focus()
  const preview = page.getByRole('region', { name: 'Link address' })
  for (const [mode, expected] of [
    ['\x1b[?9001h', '\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_'],
    ['\x1b[>3u', '\x1b[27u\x1b[27;1:3u'],
  ] as const) {
    await page.evaluate((mode) => {
      window.terminalInput = []
      return window.terminalOutput!(mode)
    }, mode)
    await hover(page, 'Public report')
    await expect(preview).toBeVisible()
    await page.keyboard.down('Escape')
    await expect(preview).toHaveCount(0)
    await page.keyboard.down('Escape')
    await page.keyboard.up('Escape')
    await page.keyboard.press('Escape')
    await expect
      .poll(() => page.evaluate(() => window.terminalInput!.join('')))
      .toBe(expected)
    await hover(page, 'pnpm test')
  }
})

test('a long hyperlink at the bottom right scrolls inside the preview without sending mouse reports', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 530 })
  await openTerminal(page, 'linux')
  await expect(line(page, 'good.example')).toBeVisible()
  const url = 'https://example.org:8080/' + 'a'.repeat(1000)
  // Ask for mouse reports and put a link in the last three cells.
  await page.evaluate(
    (url) =>
      window.terminalOutput!(
        `\x1b[?1000h\x1b[?1006h\x1b[999;999H\x1b[2D\x1b]8;;${url}\x07DOC\x1b]8;;\x07`,
      ),
    url,
  )
  const screen = page.locator('.xterm-screen:visible')
  const grid = (await screen.boundingBox())!
  const row = (await line(page, 'DOC').boundingBox())!
  const x = row.x + row.width - 12
  await page.mouse.move(x, row.y + row.height / 2)
  const preview = screen.getByRole('region', { name: 'Link address' })
  await expect(preview).toHaveText(url)
  const box = (await preview.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(grid.x)
  expect(box.x + box.width).toBeLessThanOrEqual(grid.x + grid.width)
  expect(box.height).toBeLessThan(grid.height / 2)
  // Cross the exact row boundary with the pointer, then read the rest.
  await page.mouse.move(x, row.y)
  await preview.click()
  await expect(preview).toHaveAttribute('tabindex', '0')
  await expect(preview).toBeFocused()
  const results = await audit(page).include('.xterm-hover').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  await page.mouse.wheel(0, 120)
  const scroll = () => preview.evaluate((el) => el.scrollTop)
  await expect.poll(scroll).toBeGreaterThan(0)
  const afterWheel = await scroll()
  await page.keyboard.press('PageDown')
  await expect.poll(scroll).toBeGreaterThan(afterWheel)
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
  expect(await screen.boundingBox()).toEqual(grid)
  await page.evaluate(() => window.terminalOutput!('\r\nNext'.repeat(10)))
  await expect(preview).toHaveCount(0)
  await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused()
})

test('a file link keeps its pointer and underline while the program draws its row again, as Claude Code does', async ({
  page,
}) => {
  // Each check of a path waits as long as a request to the engine.
  await page.addInitScript(() => {
    window.locateDelay = 80
  })
  await openTerminal(page, 'linux')
  const text = '~/notes/plan.md is the plan'
  // A screen of a TUI: the path on row 3, and a spinner on row 5.
  await page.evaluate(
    (text) => window.terminalOutput!(`\x1b[2J\x1b[3;1H${text}\x1b[5;1H|`),
    text,
  )
  await hover(page, text)
  await expect(pointer(page)).toHaveCount(1)
  // The program draws the row of the link and the spinner again at the rate
  // of a TUI, with the same text, while the pointer stays. Each frame tells
  // the pointer of the screen and the underline of the row. The draws go on
  // until 20 draws and 40 frames have passed, whatever the frame rate of the
  // browser, and stop after 300 draws.
  const frames = await page.evaluate(async (text) => {
    const screen = [...document.querySelectorAll('.xterm-screen')].find(
      (element) => element.checkVisibility(),
    )!
    const shown: { pointer: boolean; underline: boolean }[] = []
    let drawing = true
    const sample = () => {
      const row = [...screen.querySelectorAll('.xterm-rows > div')].find(
        (element) => element.textContent?.includes(text),
      )
      shown.push({
        pointer: screen.classList.contains('xterm-cursor-pointer'),
        underline: !!row?.querySelector('span[style*="underline"]'),
      })
      if (drawing) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    for (let draw = 0; draw < 300 && (draw < 20 || shown.length < 40); draw++) {
      await window.terminalOutput!(
        `\x1b[3;1H${text}\x1b[K\x1b[5;1H${'|/-\\'[draw % 4]}`,
      )
      await new Promise((done) => setTimeout(done, 50))
    }
    drawing = false
    return shown
  }, text)
  expect(frames.length).toBeGreaterThanOrEqual(40)
  expect(frames.filter(({ pointer }) => !pointer)).toEqual([])
  expect(frames.filter(({ underline }) => !underline)).toEqual([])
  await expect(pointer(page)).toHaveCount(1)
})
