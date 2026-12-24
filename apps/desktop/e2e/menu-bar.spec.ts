import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

declare global {
  interface Window {
    newWindows?: number
    quits?: number
  }
}

// The menu bar of the title bar on Windows and Linux (docs/architecture.md,
// "Menus").
const windowsStory =
  '/iframe.html?id=screens-workbench--windows-dark&viewMode=story&globals=a11y.manual:!true'

test.beforeEach(async ({ page }) => {
  await page.goto(windowsStory)
  await page.locator('#storybook-root > *').first().waitFor()
})

test('F10 gives the focus to the menu bar, whose menus show their shortcuts and disabled items', async ({
  page,
}, testInfo) => {
  const bar = page.getByRole('menubar', { name: 'Menu' })
  await expect(bar.getByRole('menuitem')).toHaveText([
    'File',
    'Edit',
    'View',
    'Help',
  ])
  await page.locator('body').press('F10')
  const file = bar.getByRole('menuitem', { name: 'File' })
  await expect(file).toBeFocused()

  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(
    menu.getByRole('menuitem', { name: /^New project…/ }),
  ).toContainText('Ctrl+N')
  // No tab has unsaved edits, so Save cannot run.
  await expect(menu.getByRole('menuitem', { name: /^Save/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const violations = async (selector: string) =>
    (await audit(page).include(selector).analyze()).violations.map(
      ({ id }) => id,
    )
  expect(await violations('[role="menu"]')).toEqual([])
  await page.screenshot({
    path: `screens/${testInfo.project.name}/menu-bar.png`,
  })

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(file).toBeFocused()
  // While a menu is open, Base UI adds focus guards with no name in WebKit.
  expect(await violations('[role="menubar"]')).toEqual([])
  await page.keyboard.press('Escape')
  await expect(file).not.toBeFocused()
})

test('Alt pressed and released alone gives the focus to the menu bar', async ({
  page,
}) => {
  await page.locator('body').press('Alt')
  await expect(
    page.getByRole('menubar', { name: 'Menu' }).getByRole('menuitem', {
      name: 'File',
    }),
  ).toBeFocused()
})

test('Alt and F10 in the menu bar with no open menu leave it and give the focus back', async ({
  page,
}) => {
  const welcome = page
    .getByRole('main', { name: 'Editor' })
    .getByRole('tab', { name: 'Welcome' })
  const file = page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'File' })
  // As in the menu bars of Windows and GTK: the key ends the menu mode.
  for (const key of ['Alt', 'F10']) {
    await welcome.focus()
    await page.keyboard.press('F10')
    await expect(file).toBeFocused()
    await page.keyboard.press(key)
    await expect(welcome).toBeFocused()
  }
})

test('Alt and F10 close an open menu and give the focus back, and F6 stays in it', async ({
  page,
}) => {
  const welcome = page
    .getByRole('main', { name: 'Editor' })
    .getByRole('tab', { name: 'Welcome' })
  const file = page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'File' })
  const menu = page.getByRole('menu')
  const focused = () =>
    menu.evaluate((element) => element.contains(document.activeElement))
  // As in the menus of Windows and GTK: the key leaves the menu and does
  // not give the focus to the menu bar.
  for (const key of ['Alt', 'F10']) {
    await welcome.click({ button: 'right' })
    await expect.poll(focused).toBe(true)
    await page.keyboard.press(key)
    await expect(menu).toBeHidden()
    await expect(welcome).toBeFocused()

    await welcome.focus()
    await page.keyboard.press('F10')
    await page.keyboard.press('ArrowDown')
    await expect.poll(focused).toBe(true)
    await page.keyboard.press(key)
    await expect(menu).toBeHidden()
    await expect(welcome).toBeFocused()
    await expect(file).not.toBeFocused()
  }

  await welcome.click({ button: 'right' })
  await expect.poll(focused).toBe(true)
  await page.keyboard.press('F6')
  expect(await focused()).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
})

test('an item of a menu runs its command', async ({ page }) => {
  const sideBar = page.locator('[data-region="side-bar"]')
  await expect(sideBar).toBeVisible()
  await page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'View' })
    .click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Toggle side bar/ })
    .click()
  await expect(sideBar).toBeHidden()
})

test('New window runs once from File, the palette and its shortcut and respects a modal dialog', async ({
  page,
}) => {
  const count = () => page.evaluate(() => window.newWindows ?? 0)
  await page.getByRole('menuitem', { name: 'File' }).click()
  const item = page.getByRole('menuitem', { name: /^New window/ })
  await expect(item).toContainText('Ctrl+Shift+N')
  await item.click()
  await expect.poll(count).toBe(1)
  await expect(page.locator('[role="menu"]')).toHaveCount(0)

  await page.keyboard.press('F1')
  const command = page.getByRole('combobox', { name: 'Command' })
  await command.fill('new window')
  await command.press('Enter')
  await expect.poll(count).toBe(2)
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await page.keyboard.press('Control+Shift+n')
  await expect.poll(count).toBe(3)

  await page.keyboard.press('Control+n')
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Control+Shift+n')
  await expect(dialog).toBeVisible()
  expect(await count()).toBe(3)
})

// The app core closes each window, with the question about its unsaved
// edits, and ends the app after the last one (docs/architecture/workbench.md,
// "Tray").
test('File > Exit quits the app', async ({ page }) => {
  await page.getByRole('menuitem', { name: 'File' }).click()
  await page.getByRole('menuitem', { name: 'Exit' }).click()
  await expect.poll(() => page.evaluate(() => window.quits)).toBe(1)
})

test('New window uses Command on macOS', async ({ page }) => {
  await page.goto(windowsStory.replace('windows-dark', 'macos-dark'))
  await page.getByRole('button', { name: 'New project…' }).waitFor()
  await page.keyboard.press('Control+Shift+n')
  expect(await page.evaluate(() => window.newWindows ?? 0)).toBe(0)
  await page.keyboard.press('Meta+Shift+n')
  await expect.poll(() => page.evaluate(() => window.newWindows)).toBe(1)
})

test('Help ends with About vvorkflow, whose dialog takes the focus, copies its facts and gives the focus back', async ({
  page,
  context,
  browserName,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--about&viewMode=story&globals=a11y.manual:!true',
  )
  const welcome = page
    .getByRole('main', { name: 'Editor' })
    .getByRole('tab', { name: 'Welcome' })
  await welcome.focus()
  await page.keyboard.press('F10')
  const help = page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'Help' })
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowRight')
  await expect(help).toBeFocused()
  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Check for updates',
    'About vvorkflow',
  ])
  await expect(menu.getByRole('separator')).toHaveCount(1)
  await menu.getByRole('menuitem', { name: 'About vvorkflow' }).press('Enter')

  const dialog = page.getByRole('dialog', { name: 'About vvorkflow' })
  await expect(dialog.getByRole('button', { name: 'OK' })).toBeFocused()
  await expect(dialog).toContainText('0.16.0, protocol 15')
  await expect(dialog).toContainText('Windows 10.0.26100, x86_64')
  await expect(dialog).toContainText('WebView2 143.0.3650.80')
  await expect(dialog).toContainText('MIT License')
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await dialog.getByRole('button', { name: 'Copy' }).click()
    await expect(dialog.getByRole('status')).toHaveText(
      'Copied to the clipboard',
    )
    // The clipboard of Windows ends each line with CR LF.
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied.replaceAll('\r\n', '\n')).toContain(
      'vvorkflow 0.16.0\nEngine: 0.16.0, protocol 15',
    )
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(welcome).toBeFocused()
})

async function openAbout(page: Page) {
  await page
    .getByRole('main', { name: 'Editor' })
    .getByRole('tab', { name: 'Welcome' })
    .focus()
  await page.keyboard.press('F1')
  await page.getByRole('combobox').fill('About')
  await page.keyboard.press('Enter')
}

test('a Copy of About that the clipboard refuses after a copy shows its error, and no longer the copy before it', async ({
  page,
}) => {
  // A clipboard that takes the text until the test makes it refuse.
  await page.addInitScript(() => {
    const clipboard = {
      refuse: false,
      copied: [] as string[],
      writeText: async (text: string) => {
        if (clipboard.refuse) throw new Error('The clipboard is busy.')
        clipboard.copied.push(text)
      },
    }
    Object.defineProperty(navigator, 'clipboard', { value: clipboard })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--about&viewMode=story&globals=a11y.manual:!true',
  )
  await openAbout(page)
  const dialog = page.getByRole('dialog', { name: 'About vvorkflow' })
  const copy = dialog.getByRole('button', { name: 'Copy', exact: true })
  const status = dialog.getByRole('status')
  await copy.click()
  await expect(status).toHaveText('Copied to the clipboard')
  await page.evaluate(() => {
    ;(navigator.clipboard as unknown as { refuse: boolean }).refuse = true
  })
  await copy.click()
  await expect(dialog.getByRole('button', { name: 'Copy error' })).toBeVisible()
  await expect(status).toHaveText('')
  // A copy that works again clears the error.
  await page.evaluate(() => {
    ;(navigator.clipboard as unknown as { refuse: boolean }).refuse = false
  })
  await copy.click()
  await expect(status).toHaveText('Copied to the clipboard')
  await expect(dialog.getByRole('button', { name: 'Copy error' })).toHaveCount(
    0,
  )
})

test('About starts a clipboard write in the click and shows a synchronous refusal', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText() {
          document.documentElement.dataset.write = 'started'
          throw new Error('Clipboard unavailable')
        },
      },
    })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--about&viewMode=story&globals=a11y.manual:!true',
  )
  await openAbout(page)
  const dialog = page.getByRole('dialog', { name: 'About vvorkflow' })
  const copy = dialog.getByRole('button', { name: 'Copy', exact: true })
  const started = await copy.evaluate((button: HTMLButtonElement) => {
    button.click()
    return document.documentElement.dataset.write
  })
  expect(started).toBe('started')
  await expect(dialog.getByRole('button', { name: 'Copy error' })).toBeVisible()
  await expect(dialog.getByRole('status')).toHaveText('')
})

test('reopening About ignores a pending clipboard write from the previous dialog', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            window.addEventListener('finish-copy', () => resolve(), {
              once: true,
            })
            document.documentElement.dataset.write = 'pending'
          }),
      },
    })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--about&viewMode=story&globals=a11y.manual:!true',
  )
  await openAbout(page)
  const dialog = page.getByRole('dialog', { name: 'About vvorkflow' })
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-write', 'pending')
  await dialog.getByRole('button', { name: 'OK' }).click()
  await expect(dialog).toBeHidden()
  await openAbout(page)
  await expect(dialog).toBeVisible()
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('finish-copy'))
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
  })
  await expect(dialog.getByRole('status')).toHaveText('')
  await expect(dialog.getByRole('button', { name: 'Copy error' })).toHaveCount(
    0,
  )
})
