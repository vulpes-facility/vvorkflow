import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    openedLinks?: string[]
    externalEntries?: string[][]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The files and the web addresses that a program names in a terminal: a
// click with the modifier of the system opens a file at its line, shows a
// folder in the Explorer, tells why a file outside the open folders does not
// open, and opens a web address outside the app
// (docs/architecture/terminals.md, "Links").
const story = (platform: 'macos' | 'linux' | 'windows') =>
  `/iframe.html?id=screens-workbench--terminal-links&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

async function openTerminal(
  page: Page,
  platform: 'macos' | 'linux' | 'windows',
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
  await page.goto(story(platform))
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

  test(`on ${platform}, a file outside the open folders tells why it does not open, and a missing file is no link`, async ({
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
    const file = windows ? 'C:/Windows/win.ini' : '/etc/hosts'
    for (const tracking of [false, true]) {
      if (tracking) {
        await hover(page, 'pnpm test')
        await page.evaluate(() =>
          window.terminalOutput!('\x1b[?1000h\x1b[?1006h'),
        )
      }
      await hover(page, 'hosts')
      await expect(pointer(page)).toHaveCount(1)
      await hosts.click({ ...point, modifiers: [modifier] })
      const gesture = tracking ? 'Shift+right-click' : 'Right-click'
      await expect(page.getByRole('contentinfo')).toContainText(
        `${file} is not in an open folder of the workspace. ${gesture} the link to open it in another app.`,
      )
      if (tracking) {
        await hosts.click({ ...point, button: 'right' })
        await expect(page.getByRole('menu')).toBeHidden()
      }
      await hosts.click({
        ...point,
        button: 'right',
        modifiers: tracking ? ['Shift'] : [],
      })
      await expect(
        page.getByRole('menuitem', { name: 'Open in default app' }),
      ).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toBeHidden()
    }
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
      await click(text)
    }
    await hover(page, 'Public report')
    await expect(pointer(page)).toHaveCount(1)
    await click('Public report')
    await expect.poll(opened).toEqual(['https://example.com/a%20b'])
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
}
