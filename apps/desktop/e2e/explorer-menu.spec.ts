import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

declare global {
  interface Window {
    openedFolders?: string[]
    externalEntries?: string[][]
    handlerRequests?: number
  }
}

// The menu of a row of the Explorer: new files and folders, renames, and
// the trash (docs/architecture.md, "Files", "Entries").
const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

const row = (page: Page, name: RegExp) => page.getByRole('treeitem', { name })

/**
 * Opens the menu of a row with the keyboard, and waits until the menu has the
 * focus: a key before that goes to the row.
 */
async function menuOf(page: Page, name: RegExp) {
  await row(page, name).focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu).toBeFocused()
  return menu
}

// A command can take effect while the menu is still closing. Wait for the
// menu to return focus to its row before sending keys to another row.
async function chooseAndReturn(page: Page, name: RegExp, command: string) {
  const menu = await menuOf(page, name)
  await menu.getByRole('menuitem', { name: command, exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(row(page, name)).toBeFocused()
}

test('a right click on a file opens its menu, which renames the file', async ({
  page,
}, testInfo) => {
  await page.goto(story('explorer'))
  await row(page, /^scratch\.md/).click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Open',
    'Open to the side',
    'New file…',
    'New folder…',
    'Cut',
    'Copy',
    'Copy path',
    'Copy relative path',
    'Rename…',
    'Move to trash',
    'Open in default app',
    'Open with',
    'Reveal in Finder',
  ])
  // The popup fades in, and its colors are final only after the animation.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await audit(page).include('[role="menu"]').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  await page.screenshot({
    path: `screens/${testInfo.project.name}/explorer-menu.png`,
  })

  await menu.getByRole('menuitem', { name: 'Rename…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rename scratch.md' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  // The part before the extension is selected, so typing keeps `.md`.
  await page.keyboard.type('notes')
  await expect(name).toHaveValue('notes.md')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(row(page, /^notes\.md/)).toBeFocused()
  await expect(row(page, /^scratch\.md/)).toHaveCount(0)
})

test('local actions send the selected entry and worktree to the app core', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const worktree = '~/code/vvorkflow.terminal-tabs'
  for (const [rowName, command] of [
    [/^editor-area\.tsx/, 'Open in default app'],
    [/^scratch\.md/, 'Reveal in Finder'],
    [/^desktop\b/, 'Reveal in Finder'],
    [/^feat\/terminal-tabs/, 'Reveal in Finder'],
  ] as const) {
    await chooseAndReturn(page, rowName, command)
  }
  expect(await page.evaluate(() => window.externalEntries)).toEqual([
    [worktree, 'apps/desktop/src/pages/workbench/editor-area.tsx', 'open'],
    [worktree, 'scratch.md', 'reveal'],
    [worktree, 'apps/desktop', 'reveal'],
    [worktree, '', 'reveal'],
  ])
})

test('the Mac submenu opens a listed app or asks for another app', async ({
  page,
}) => {
  await page.goto(story('open-with-apps'))
  for (const name of ['TextEdit', 'Other…']) {
    const menu = await menuOf(page, /^scratch\.md/)
    const trigger = menu.getByRole('menuitem', { name: 'Open with' })
    const before = name === 'TextEdit' ? 0 : 1
    expect(await page.evaluate(() => window.handlerRequests ?? 0)).toBe(before)
    await trigger.focus()
    await page.keyboard.press('ArrowRight')
    await page.getByRole('menuitem', { name }).click()
    expect(await page.evaluate(() => window.handlerRequests)).toBe(before + 1)
    await expect(row(page, /^scratch\.md/)).toBeFocused()
  }
  expect(await page.evaluate(() => window.externalEntries)).toEqual([
    [
      '~/code/vvorkflow.terminal-tabs',
      'scratch.md',
      'file:///System/Applications/TextEdit.app/',
    ],
    ['~/code/vvorkflow.terminal-tabs', 'scratch.md', 'openWith'],
  ])
})

test('Escape leaves the app submenu and returns focus to the file', async ({
  page,
}) => {
  await page.goto(story('open-with-apps'))
  const menu = await menuOf(page, /^scratch\.md/)
  const trigger = menu.getByRole('menuitem', { name: 'Open with' })
  await trigger.focus()
  await page.keyboard.press('ArrowRight')
  await page.getByRole('menuitem', { name: 'TextEdit' }).waitFor()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: 'TextEdit' })).toBeHidden()
  if (await menu.isVisible()) await page.keyboard.press('Escape')
  await expect(row(page, /^scratch\.md/)).toBeFocused()
  expect(await page.evaluate(() => window.externalEntries)).toBeUndefined()
})

test('Linux requires a portal with the app chooser', async ({ page }) => {
  await page.goto(story('open-with-unavailable'))
  const menu = await menuOf(page, /^scratch\.md/)
  await expect(
    menu.getByRole('menuitem', { name: /desktop portal unavailable/ }),
  ).toBeDisabled()
  await page.goto(story('explorer') + '&args=platform:linux')
  await chooseAndReturn(page, /^scratch\.md/, 'Open with…')
  expect(await page.evaluate(() => window.externalEntries)).toEqual([
    ['~/code/vvorkflow.terminal-tabs', 'scratch.md', 'openWith'],
  ])
})

// The chooser of Windows opens a file with the app that the user picks
// (docs/architecture/files.md, "External apps and file managers").
test('on Windows, Open with… sends a file to the chooser, and a folder has no such item', async ({
  page,
}) => {
  await page.goto(`${story('explorer')}&args=platform:windows`)
  const menu = await menuOf(page, /^scratch\.md/)
  await expect(
    menu.getByRole('menuitem').filter({ hasText: /^Open|^Show/ }),
  ).toHaveText([
    'Open',
    'Open to the side',
    'Open in default app',
    'Open with…',
    'Show in File Explorer',
  ])
  await menu.getByRole('menuitem', { name: 'Open with…' }).click()
  await expect(menu).toBeHidden()
  await expect(row(page, /^scratch\.md/)).toBeFocused()
  expect(await page.evaluate(() => window.externalEntries)).toEqual([
    ['~/code/vvorkflow.terminal-tabs', 'scratch.md', 'openWith'],
  ])
  const folder = await menuOf(page, /^desktop\b/)
  await expect(
    folder.getByRole('menuitem', { name: 'Open with…' }),
  ).toHaveCount(0)
})

test('a failed open shows the reason and returns focus to the file', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const menu = await menuOf(page, /^old-shell\.tsx/)
  await menu.getByRole('menuitem', { name: 'Open in default app' }).click()
  const dialog = page.getByRole('dialog', { name: 'Could not open the item' })
  await expect(dialog).toContainText('old-shell.tsx does not exist.')
  await page.keyboard.press('Escape')
  await expect(row(page, /^old-shell\.tsx/)).toBeFocused()
})

for (const [platform, label] of [
  ['windows', 'Show in File Explorer'],
  ['linux', 'Show in File Manager'],
]) {
  test(`the ${platform} menu names the file manager`, async ({ page }) => {
    await page.goto(story('explorer') + `&args=platform:${platform}`)
    const menu = await menuOf(page, /^scratch\.md/)
    await expect(menu.getByRole('menuitem', { name: label })).toBeVisible()
  })
}

test('a remote Explorer transfers files and omits local launch actions', async ({
  page,
}) => {
  await page.goto(story('remote-explorer'))
  await expect(page.getByText('Build box', { exact: true })).toBeVisible()
  const menu = await menuOf(page, /^scratch\.md/)
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Open',
    'Open to the side',
    'New file…',
    'New folder…',
    'Cut',
    'Copy',
    'Copy path',
    'Copy relative path',
    'Download…',
    'Upload files…',
    'Upload folder…',
    'Rename…',
    'Move to trash',
  ])
})

test('the menu of a worktree or a folder opens it in the external terminal', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const menu = await menuOf(page, /^feat\/terminal-tabs/)
  await menu
    .getByRole('menuitem', { name: 'Open in external terminal' })
    .click()
  await expect(menu).toBeHidden()
  const folder = await menuOf(page, /^desktop\b/)
  await folder
    .getByRole('menuitem', { name: 'Open in external terminal' })
    .click()
  const worktree = '~/code/vvorkflow.terminal-tabs'
  await expect
    .poll(() => page.evaluate(() => window.openedFolders ?? []))
    .toEqual([worktree, `${worktree}/apps/desktop`])
})

test('the menu of a worktree makes a folder, and a name that is there stays in the dialog', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  // Let the menu and its dialog finish closing in the same frame.
  await page.addStyleTag({
    content: `
      [data-slot="context-menu-content"][data-closed],
      [data-slot="dialog-content"][data-closed] {
        animation-duration: 30s !important;
      }
    `,
  })
  const menu = await menuOf(page, /^feat\/terminal-tabs/)
  // A worktree itself is not renamed or deleted.
  await expect(menu.getByRole('menuitem')).toHaveText([
    'New file…',
    'New folder…',
    'Copy path',
    'Open in external terminal',
    'Reveal in Finder',
  ])
  await menu.getByRole('menuitem', { name: 'New folder…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New folder' })
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused()
  await page.keyboard.type('dist')
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Name error' })).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('docs')
  await page.keyboard.press('Enter')
  const closing = page.locator(
    '[data-slot="dialog-content"][data-closed], [data-slot="context-menu-content"][data-closed]',
  )
  await expect(closing).toHaveCount(2)
  await closing.evaluateAll((elements) => {
    for (const element of elements.reverse())
      for (const animation of element.getAnimations()) animation.finish()
  })
  await expect(closing).toHaveCount(0)
  await expect(dialog).toBeHidden()
  await expect(row(page, /^docs/)).toBeFocused()
})

test('Move to trash asks first, and the row goes away', async ({ page }) => {
  await page.goto(story('explorer'))
  const menu = await menuOf(page, /^scratch\.md/)
  await menu.getByRole('menuitem', { name: 'Move to trash' }).click()
  const dialog = page.getByRole('dialog', {
    name: 'Move scratch.md to the trash?',
  })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(row(page, /^scratch\.md/)).toBeVisible()

  await (
    await menuOf(page, /^scratch\.md/)
  )
    .getByRole('menuitem', { name: 'Move to trash' })
    .click()
  await dialog.getByRole('button', { name: 'Move to trash' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page, /^scratch\.md/)).toHaveCount(0)
  // The focus goes to the row in its place.
  await expect(page.locator('[role="treeitem"]:focus')).toHaveCount(1)
})

test('a new file opens in a tab', async ({ page }) => {
  await page.goto(story('files'))
  const menu = await menuOf(page, /^README\.md/)
  await menu.getByRole('menuitem', { name: 'New file…' }).click()
  await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused()
  await page.keyboard.type('todo.md')
  await page.keyboard.press('Enter')
  await expect(row(page, /^todo\.md/)).toBeVisible()
  await expect(
    page.getByRole('tab', { name: 'todo.md', exact: true }),
  ).toBeVisible()
})

test('Explorer copy and paste require a new name and preserve the original', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const file = row(page, /^scratch\.md/)
  await file.press('Meta+c')
  await file.press('Meta+v')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByRole('textbox')
  await expect(name).toHaveValue('scratch copy.md')
  await name.fill('scratch.md')
  await name.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Paste' })).toBeEnabled()
  await expect(dialog).toBeVisible()
  await name.fill('copied.md')
  await name.press('Enter')
  await expect(row(page, /^copied\.md/)).toBeVisible()
  await expect(file).toBeVisible()
})

test('a drag to a folder moves the file with no question, and Escape cancels it', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const file = row(page, /^scratch\.md/)
  const folder = row(page, /^desktop\b/)
  const box = (await folder.boundingBox())!
  await file.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 5 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(file).toHaveAttribute('aria-level', '3')
  await file.dragTo(folder)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(file).toHaveAttribute('aria-level', '5')
})

for (const platform of ['macos', 'windows', 'linux']) {
  test(
    'Explorer keys ask before a rename or a trash, and a paste moves on ' +
      platform,
    async ({ page }) => {
      await page.goto(story('explorer') + '&args=platform:' + platform)
      const mac = platform === 'macos'
      const mod = mac ? 'Meta' : 'Control'
      const file = row(page, /^scratch\.md/)
      const folder = row(page, /^desktop\b/)
      const dialog = page.getByRole('dialog')
      await file.press(mac ? 'Enter' : 'F2')
      await expect(dialog).toHaveAccessibleName('Rename scratch.md')
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await file.press(mac ? 'Meta+Backspace' : 'Delete')
      await expect(dialog).toHaveAccessibleName('Move scratch.md to the trash?')
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
      await file.press(mod + '+x')
      await expect(file).toHaveAccessibleName(/, cut/)
      await file.press('Escape')
      await expect(file).not.toHaveAccessibleName(/, cut/)
      await chooseAndReturn(page, /^scratch\.md/, 'Cut')
      await expect(file).toHaveAccessibleName(/, cut/)
      // A paste with no name conflict moves with no question.
      await folder.press(mod + '+v')
      await expect(file).toHaveAttribute('aria-level', '5')
      await expect(dialog).toBeHidden()
      await expect(file).not.toHaveAccessibleName(/, cut/)
      await row(page, /^feat\/terminal-tabs/).press(mod + '+v')
      await expect(dialog).toBeHidden()
    },
  )
}

test('Explorer copies paths and reports a clipboard refusal', async ({
  page,
}) => {
  await page.goto(story('remote-explorer'))
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (text === 'scratch.md') throw new Error('Clipboard unavailable')
          document.body.dataset.copied = text
        },
      },
    })
  })
  for (const [command, path] of [
    ['Copy path', '~/code/vvorkflow.terminal-tabs/apps/desktop'],
    ['Copy relative path', 'apps/desktop'],
  ]) {
    await chooseAndReturn(page, /^desktop\b/, command)
    await expect(page.locator('body')).toHaveAttribute('data-copied', path)
  }
  const menu = await menuOf(page, /^scratch\.md/)
  await menu.getByRole('menuitem', { name: 'Copy relative path' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Could not copy the path' }),
  ).toContainText('Clipboard unavailable')
})

test('Find in folder selects the worktree and focuses Search', async ({
  page,
}) => {
  await page.goto(story('files'))
  const search = page.getByRole('searchbox', { name: 'Search text' })
  for (const [item, path] of [
    [/^desktop\b/, 'apps/desktop'],
    [/^feat\/terminal-tabs/, ''],
  ] as const) {
    const menu = await menuOf(page, item)
    await menu.getByRole('menuitem', { name: 'Find in folder…' }).click()
    await expect(search).toBeFocused()
    await expect(
      page.getByRole('textbox', { name: 'Folder', exact: true }),
    ).toHaveValue(path)
    await expect(
      page.getByRole('button', {
        name: 'Search in ~/code/vvorkflow.terminal-tabs',
      }),
    ).toBeVisible()
    await page.getByRole('tab', { name: 'Explorer' }).click()
  }
})

test('the native Edit menu delivers clipboard events to the focused Explorer row', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const file = row(page, /^scratch\.md/)
  const folder = row(page, /^desktop\b/)
  await file.focus()
  await file.dispatchEvent('cut')
  await expect(file).toHaveAccessibleName(/, cut/)
  await folder.focus()
  await folder.dispatchEvent('paste')
  await expect(file).toHaveAttribute('aria-level', '5')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('Explorer clipboard keys follow the layout when a letter changes position', async ({
  page,
}) => {
  await page.goto(story('explorer') + '&args=platform:linux')
  const file = row(page, /^scratch\.md/)
  const folder = row(page, /^desktop\b/)
  await file.focus()
  await file.dispatchEvent('keydown', { key: 'q', code: 'KeyX', ctrlKey: true })
  await expect(file).not.toHaveAccessibleName(/, cut/)
  await file.dispatchEvent('keydown', { key: 'x', code: 'KeyB', ctrlKey: true })
  await expect(file).toHaveAccessibleName(/, cut/)
  await file.dispatchEvent('keydown', { key: 'c', code: 'KeyI', ctrlKey: true })
  await expect(file).not.toHaveAccessibleName(/, cut/)
  await folder.focus()
  await folder.dispatchEvent('keydown', {
    key: 'v',
    code: 'Period',
    ctrlKey: true,
  })
  // A paste copies with no question when the name is free.
  await expect(
    page.getByRole('treeitem', { name: /^scratch\.md/ }),
  ).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
