import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

declare global {
  interface Window {
    newWindows?: number
    quits?: number
    workspaceRefreshes?: number
    refuseWorkspaceSwitch?: string
    runTriggerBlurChecks?: () => number
  }
}

// The menu bar of the title bar on Windows and Linux (docs/architecture.md,
// "Menus").
const windowsStory =
  '/iframe.html?id=screens-workbench--windows-dark&viewMode=story&globals=a11y.manual:!true'

/**
 * Waits for the end of the animations that run now. A menu opens a submenu
 * on hover only after the pointer moves over it once it is open
 * (`allowMouseEnter` of Base UI), so a test that moves the pointer once
 * first waits for the open popup and then for its animation.
 */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )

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
    menu.getByRole('menuitem', { name: /^New text file/ }),
  ).toContainText('Ctrl+N')
  // New project has no key, as in VS Code.
  await expect(
    menu.getByRole('menuitem', { name: /^New project…/ }),
  ).not.toContainText('Ctrl+')
  // No tab has unsaved edits, so Save cannot run.
  await expect(menu.getByRole('menuitem', { name: /^Save/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await settled(page)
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

test('a click with Alt held, such as Alt+click to open to the side, ends Alt alone', async ({
  page,
}) => {
  const welcome = page
    .getByRole('main', { name: 'Editor' })
    .getByRole('tab', { name: 'Welcome' })
  // A click on the tab gives the focus to its content, also with Alt held,
  // and the release of Alt then leaves the focus there.
  await page.keyboard.down('Alt')
  await welcome.click()
  await page.keyboard.up('Alt')
  await expect(
    page
      .getByRole('tabpanel', { name: 'Welcome' })
      .getByRole('region', { name: 'Welcome' }),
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

  // A dialog keeps the keys: New window does not run under it.
  await page.keyboard.press('F1')
  await command.fill('new project')
  await command.press('Enter')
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
    'Keyboard shortcuts',
    'Check for updates',
    'About vvorkflow',
  ])
  await expect(menu.getByRole('separator')).toHaveCount(1)
  await menu.getByRole('menuitem', { name: 'About vvorkflow' }).press('Enter')

  const dialog = page.getByRole('dialog', { name: 'About vvorkflow' })
  await expect(dialog.getByRole('button', { name: 'OK' })).toBeFocused()
  await expect(dialog).toContainText('0.19.0-dev.12+a1b2c3d')
  await expect(dialog).toContainText('0.19.0-dev.10+123abcd, protocol 19')
  await expect(dialog).toContainText('Windows 10.0.26100, x86_64')
  await expect(dialog).toContainText('WebView2 143.0.3650.80')
  await expect(dialog).toContainText('GNU Affero General Public License v3.0')
  await expect(
    dialog.getByRole('link', { name: 'Source code of this version' }),
  ).toHaveAttribute(
    'href',
    'https://github.com/vulpes-facility/vvorkflow/tree/a1b2c3d',
  )
  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await dialog.getByRole('button', { name: 'Copy' }).click()
    await expect(dialog.getByRole('status')).toHaveText(
      'Copied to the clipboard',
    )
    // The clipboard of Windows ends each line with CR LF.
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied.replaceAll('\r\n', '\n')).toContain(
      'vvorkflow 0.19.0-dev.12+a1b2c3d\nEngine: 0.19.0-dev.10+123abcd, protocol 19',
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

test('Third-party licenses opens over About, scrolls by keyboard, and Escape gives the focus back to its button', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--about&viewMode=story&globals=a11y.manual:!true',
  )
  await openAbout(page)
  const about = page.getByRole('dialog', { name: 'About vvorkflow' })
  await expect(about.getByRole('button', { name: 'OK' })).toBeFocused()
  const button = about.getByRole('button', { name: 'Third-party licenses' })
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')

  const licenses = page.getByRole('dialog', { name: 'Third-party licenses' })
  await expect(licenses.getByRole('button', { name: 'Close' })).toBeFocused()
  const text = licenses.getByRole('region', { name: 'License texts' })
  await expect(text).toContainText('Third-party software in vvorkflow 0.19.0')
  await page.keyboard.press('Shift+Tab')
  await expect(text).toBeFocused()
  await page.keyboard.press('PageDown')
  await expect
    .poll(() => text.evaluate((box) => box.scrollTop))
    .toBeGreaterThan(0)

  await page.keyboard.press('Escape')
  await expect(licenses).toBeHidden()
  await expect(about).toBeVisible()
  await expect(button).toBeFocused()
})

test('a development build tells that it has no third-party notices', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--third-party-licenses-dev-build&viewMode=story&globals=a11y.manual:!true',
  )
  await openAbout(page)
  await page
    .getByRole('dialog', { name: 'About vvorkflow' })
    .getByRole('button', { name: 'Third-party licenses' })
    .click()
  const licenses = page.getByRole('dialog', { name: 'Third-party licenses' })
  await expect(licenses.getByRole('status')).toHaveText(
    /This development build has no third-party notices\./,
  )
  await expect(licenses.getByRole('region')).toHaveCount(0)
})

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

async function recentWorkspaceMenu(page: Page, platform: string) {
  await page.goto(
    `/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
  )
  const item = (name: string) =>
    page.getByRole('menuitem', { name, exact: true })
  const file = item('File')
  const recent = item('Open Recent')
  await expect(file).toBeVisible()
  const origin = page.getByRole('tab', { name: 'Welcome' })
  const open = async () => {
    await origin.focus()
    const before = await page.evaluate(() => window.workspaceRefreshes ?? 0)
    await page.keyboard.press('F10')
    await expect(file).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(recent).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => window.workspaceRefreshes))
      .toBe(before + 1)
    // Wait for the popup to take focus before sending the navigation keys.
    await expect(
      page.getByRole('menuitem', { name: /^New window/ }),
    ).toBeFocused()
    // New text file, New project, Quick Open, Open folder, Open workspace
    // and Open Recent follow New window.
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown')
    await expect(recent).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(item('atlas-api')).toBeFocused()
  }
  return { item, file, recent, origin, open }
}

for (const platform of ['windows', 'linux']) {
  test(`Open Recent on ${platform} returns focus on F10, Alt and a failed switch`, async ({
    page,
  }) => {
    const { open, origin } = await recentWorkspaceMenu(page, platform)
    for (const key of ['F10', 'Alt', 'Enter']) {
      await open()
      if (key === 'Enter')
        await page.evaluate(() => {
          window.refuseWorkspaceSwitch = 'Could not switch workspaces.'
        })
      await page.keyboard.press(key)
      await expect(page.getByRole('menu')).toHaveCount(0)
      await expect(origin).toBeFocused()
      if (key === 'Enter')
        await expect(
          page.getByRole('button', { name: 'Could not switch workspaces.' }),
        ).toBeVisible()
    }
  })

  test(`Open Recent on ${platform} follows the keyboard and the live workspace list`, async ({
    page,
  }) => {
    const { item, file, recent, origin, open } = await recentWorkspaceMenu(
      page,
      platform,
    )
    await open()
    await expect(item('Local engine')).toHaveAttribute('aria-disabled', 'true')
    await expect(item('vvorkflow')).toHaveAttribute('aria-disabled', 'true')
    await expect(item('Build box')).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByRole('menuitem', { name: /^More…/ })).toContainText(
      'Ctrl+R',
    )
    await settled(page)
    // File has its own audit above. While the submenu is open its WebKit
    // focus guards are direct children of File, as for the bar itself.
    expect(
      (
        await audit(page).include('[role="menu"][data-side="right"]').analyze()
      ).violations.map((v) => v.id),
    ).toEqual([])
    await page.keyboard.press('Escape')
    await expect(item('runner')).toBeHidden()
    await expect(recent).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(file).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(origin).toBeFocused()
    // The open File menu, not the File menu of the step before, which can
    // still run its exit animation.
    const fileOpened = async () => {
      await expect(
        page.locator('[role="menu"][data-open]').filter({ has: recent }),
      ).toBeVisible()
      await settled(page)
    }
    await file.click()
    await fileOpened()
    await recent.hover()
    await expect(item('atlas-api')).toBeVisible()
    const bounds = await file.boundingBox()
    await page.evaluate(() =>
      window.reorderWorkspaces!(['~/code/notes', '~/code/atlas-web']),
    )
    await expect(item('atlas-api')).toBeHidden()
    await expect(item('notes')).toBeVisible()
    expect(await file.boundingBox()).toEqual(bounds)
    await item('notes').click()
    await expect
      .poll(() => page.evaluate(() => window.workspaceActions))
      .toEqual([['switch', null, '~/code/notes']])
    await file.click()
    await fileOpened()
    await recent.click()
    await page.getByRole('menuitem', { name: /^More…/ }).click()
    await expect(page.getByRole('option', { name: /runner/ })).toBeVisible()
  })
}

test('a menu stays open when the blur check of its trigger runs after the focus reached a submenu', async ({
  page,
}) => {
  // A loaded renderer runs queued keys before timers. Base UI checks the
  // focus a zero-delay timer after a trigger of the bar loses it. This holds
  // that timer until the focus is in the submenu of Open Recent.
  await page.addInitScript(() => {
    const held = new Map<number, () => void>()
    let next = 2 ** 30
    const { setTimeout, clearTimeout } = window
    window.setTimeout = ((
      handler: TimerHandler,
      timeout?: number,
      ...args: unknown[]
    ) => {
      const event = window.event
      if (
        !timeout &&
        typeof handler === 'function' &&
        event?.type === 'focusout' &&
        event.target instanceof Element &&
        event.target.matches('[data-slot="menubar-trigger"]')
      ) {
        const id = next++
        held.set(id, () => handler(...args))
        return id
      }
      return setTimeout(handler, timeout, ...args)
    }) as typeof window.setTimeout
    window.clearTimeout = (id) => {
      if (!held.delete(id as number)) clearTimeout(id)
    }
    window.runTriggerBlurChecks = () => {
      const checks = [...held.values()]
      held.clear()
      for (const check of checks) check()
      return checks.length
    }
  })
  const { item, open, origin } = await recentWorkspaceMenu(page, 'linux')
  await open()
  expect(await page.evaluate(() => window.runTriggerBlurChecks!())).toBe(1)
  await expect(page.locator('[role="menu"][data-open]')).toHaveCount(2)
  await expect(item('atlas-api')).toBeFocused()
  await page.keyboard.press('F10')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(origin).toBeFocused()
})
