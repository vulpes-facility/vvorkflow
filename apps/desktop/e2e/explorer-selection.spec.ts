import { expect, test, type Locator, type Page } from '@playwright/test'

const story = (id = 'explorer', platform = 'macos') =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`
const row = (page: Page, name: RegExp) => page.getByRole('treeitem', { name })
const selected = (page: Page) => page.getByRole('treeitem', { selected: true })
const scratch = (page: Page) => row(page, /^scratch\.md/)
const readme = (page: Page) => row(page, /^README\.md/)
const desktop = (page: Page) => row(page, /^desktop\b/)
const menuItem = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true })

async function pair(page: Page) {
  await readme(page).press('Space')
  await scratch(page).click({ modifiers: ['Meta'] })
  await expect(selected(page)).toHaveCount(2)
}

for (const platform of ['macos', 'windows', 'linux']) {
  const mac = platform === 'macos'
  const mod = mac ? 'Meta' : 'Control'
  function toggle(item: Locator, extend = false) {
    // On a Mac the host turns Control-click into a context menu, even
    // when the story shows Windows or Linux.
    if (!mac && process.platform === 'darwin')
      return item.locator(':scope > div').dispatchEvent('click', {
        ctrlKey: true,
        shiftKey: extend,
      })
    return item.click({ modifiers: extend ? [mod, 'Shift'] : [mod] })
  }
  test(`${platform} selects ranges without opening files or toggling folders`, async ({
    page,
  }) => {
    await page.goto(story('files', platform))
    const tree = page.getByRole('tree')
    await expect(tree).toHaveAttribute('aria-multiselectable', 'true')
    const file = scratch(page)
    const folder = row(page, /^dist\b/)
    await toggle(file)
    await expect(selected(page)).toHaveCount(1)
    await toggle(folder)
    await expect(folder).toHaveAttribute('aria-expanded', 'true')
    await expect(selected(page)).toHaveCount(2)
    await toggle(folder)
    await expect(folder).toHaveAttribute('aria-selected', 'false')
    await expect(folder).toBeFocused()
    await folder.press(mod + '+Space')
    await expect(selected(page)).toHaveCount(2)
    await readme(page).click({ modifiers: ['Shift'] })
    await expect(selected(page)).toHaveCount(4)
    await page.keyboard.press('Shift+ArrowUp')
    await expect(file).toBeFocused()
    await expect(selected(page)).toHaveCount(3)
    await page.keyboard.press('ArrowUp')
    await expect(selected(page)).toHaveCount(1)
    await toggle(readme(page))
    await toggle(file, true)
    await expect(selected(page)).toHaveCount(3)
    await expect(
      page.getByRole('tab', { name: /^(scratch|README)\.md/ }),
    ).toHaveCount(0)
    await file.press('Space')
    await expect(selected(page)).toHaveCount(1)
    await file.press('Shift+Home')
    await expect(page.getByRole('treeitem').first()).toBeFocused()
    await expect(readme(page)).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press('Shift+End')
    await expect(page.getByRole('treeitem').last()).toBeFocused()
    await expect(file).toHaveAttribute('aria-selected', 'true')
    await expect(folder).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press(mod + '+a')
    await expect(selected(page)).toHaveCount(
      await page.getByRole('treeitem').count(),
    )
    await expect(tree.locator('[tabindex="0"]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(selected(page)).toHaveCount(1)
    await expect(selected(page)).toBeFocused()
  })

  test(`${platform} opens the files as normal tabs in tree order and ignores folders`, async ({
    page,
  }) => {
    await page.goto(story('files', platform))
    await readme(page).press('Space')
    await toggle(row(page, /^dist\b/))
    await toggle(scratch(page))
    await page.keyboard.press(mac ? 'Meta+ArrowDown' : 'Enter')
    await expect(
      page.getByRole('tab', { name: /^(scratch|README)\.md/ }),
    ).toHaveText(['scratch.md', 'README.md'])
    for (const name of ['scratch.md', 'README.md'])
      await expect(page.getByRole('tab', { name, exact: true })).toBeVisible()
    await expect(row(page, /^dist\b/)).toHaveAttribute('aria-expanded', 'true')
  })

  test(`${platform} opens the remaining file when the focused file is toggled off`, async ({
    page,
  }) => {
    await page.goto(story('files', platform))
    await readme(page).press('Space')
    await toggle(scratch(page))
    await toggle(scratch(page))
    await expect(scratch(page)).toBeFocused()
    await expect(selected(page)).toHaveCount(1)
    await expect(readme(page)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press(mac ? 'Meta+ArrowDown' : 'Enter')
    await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toHaveCount(0)
    await expect(
      page.getByRole('tab', { name: 'README.md', exact: true }),
    ).toBeVisible()
  })

  test(`${platform} clears the file selection on a right click outside it even without a menu`, async ({
    page,
  }) => {
    await page.goto(story('explorer', platform))
    await readme(page).press('Space')
    await toggle(scratch(page))
    await expect(selected(page)).toHaveCount(2)
    const root = page.getByRole('treeitem', { level: 1 }).first()
    await root.click({ button: 'right' })
    await expect(root).toBeFocused()
    await expect(root).toHaveAttribute('aria-selected', 'true')
    await expect(selected(page)).toHaveCount(1)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.keyboard.press(mac ? 'Meta+Backspace' : 'Delete')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}

test('a collapsed folder drops hidden entries even after it reopens', async ({
  page,
}) => {
  await page.goto(story())
  await scratch(page).press('Space')
  await row(page, /^editor-area\.tsx/).click({ modifiers: ['Meta'] })
  await desktop(page).click({ modifiers: ['Meta'] })
  await expect(selected(page)).toHaveCount(3)
  await desktop(page).press('ArrowLeft')
  await expect(selected(page)).toHaveCount(2)
  await desktop(page).press('ArrowRight')
  await expect(row(page, /^editor-area\.tsx/)).toHaveAttribute(
    'aria-selected',
    'false',
  )
  await expect(selected(page)).toHaveCount(2)
})

test('a menu preserves the selection inside, copies paths in tree order and replaces it outside', async ({
  page,
}) => {
  await page.goto(story())
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text
        },
      },
    })
  })
  await pair(page)
  await readme(page).click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Open',
    'Open to the side',
    'Cut',
    'Copy',
    'Copy path',
    'Copy relative path',
    'Move to trash',
  ])
  await menuItem(page, 'Copy relative path').click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    'scratch.md\nREADME.md',
  )
  await expect(readme(page)).toBeFocused()
  await readme(page).press('Shift+F10')
  await menuItem(page, 'Copy path').click()
  const root = '~/code/vvorkflow.terminal-tabs/'
  await expect(page.locator('body')).toHaveAttribute(
    'data-copied',
    root + 'scratch.md\n' + root + 'README.md',
  )
  await expect(readme(page)).toBeFocused()
  await desktop(page).click({ button: 'right' })
  await expect(menuItem(page, 'Rename…')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(desktop(page)).toBeFocused()
  await expect(selected(page)).toHaveCount(1)
  await expect(desktop(page)).toHaveAttribute('aria-selected', 'true')
})

test('the rename key only renames the focused entry', async ({ page }) => {
  await page.goto(story())
  await pair(page)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveAccessibleName(
    'Rename scratch.md',
  )
  const input = page.getByRole('textbox', { name: 'Name' })
  await input.fill('note.md')
  await input.press('Enter')
  await expect(row(page, /^note\.md/)).toBeVisible()
  await expect(readme(page)).toBeVisible()
})

test('Escape before the menu takes focus closes only the menu and keeps the copy', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto(story())
  const file = scratch(page)
  await file.press('Space')
  await page.keyboard.press('Meta+c')
  // Hold the frame that moves focus from the row to the menu.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // The open menu hides the tree from assistive technology.
  await expect(page.locator('[role="treeitem"]:focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.clock.resume()
  await expect(menu).toHaveCount(0)
  await expect(file).toBeFocused()
  // The copy stays, so the paste copies, with no question for a free name.
  await desktop(page).press('Meta+v')
  await expect(
    page.getByRole('treeitem', { name: /^scratch\.md/ }),
  ).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('Escape cancels the cut before it collapses the selection', async ({
  page,
}) => {
  await page.goto(story())
  await pair(page)
  await scratch(page).press('Meta+x')
  await expect(page.getByRole('treeitem', { name: /, cut/ })).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('treeitem', { name: /, cut/ })).toHaveCount(0)
  await expect(selected(page)).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(selected(page)).toHaveCount(1)
  await expect(scratch(page)).toBeFocused()
})

test('batch cut and paste applies each move and clears its cut state', async ({
  page,
}) => {
  await page.goto(story())
  await pair(page)
  await page.keyboard.press('Meta+x')
  await expect(page.getByRole('treeitem', { name: /, cut/ })).toHaveCount(2)
  await desktop(page).press('Meta+v')
  for (const file of [scratch(page), readme(page)]) {
    await expect(file).toHaveAttribute('aria-level', '5')
    await expect(file).not.toHaveAccessibleName(/, cut/)
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('skipping a cut conflict moves the remaining item and leaves only the skipped item cut', async ({
  page,
}) => {
  await page.goto(story())
  await scratch(page).press('Space')
  await page.keyboard.press('Meta+c')
  // A paste with no name conflict asks nothing.
  await desktop(page).press('Meta+v')
  const dialog = page.getByRole('dialog')
  await expect(scratch(page)).toHaveCount(2)
  await expect(dialog).toHaveCount(0)

  const original = page.getByRole('treeitem', {
    name: /^scratch\.md/,
    level: 3,
  })
  await original.press('Space')
  await readme(page).click({ modifiers: ['Meta'] })
  await page.keyboard.press('Meta+x')
  await desktop(page).press('Meta+v')
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(
    'scratch copy.md',
  )
  await dialog.getByRole('button', { name: 'Skip' }).click()
  await expect(readme(page)).toHaveAttribute('aria-level', '5')
  await expect(scratch(page)).toHaveCount(2)
  await expect(original).toHaveAccessibleName(/, cut/)
  await expect(page.getByRole('treeitem', { name: /, cut/ })).toHaveCount(1)
  await expect(dialog).toHaveCount(0)
})

test('batch copy never overwrites, suggests a free name and supports Skip and Cancel', async ({
  page,
}) => {
  await page.goto(story())
  await pair(page)
  await page.keyboard.press('Meta+c')
  await desktop(page).press('Meta+v')
  await expect(scratch(page)).toHaveCount(2)
  await expect(readme(page)).toHaveCount(2)
  const dialog = page.getByRole('dialog')
  const paste = dialog.getByRole('button', { name: 'Paste', exact: true })
  const field = dialog.getByRole('textbox', { name: 'Name' })
  await desktop(page).press('Meta+v')
  await expect(field).toHaveValue('scratch copy.md')
  await expect(dialog).toContainText('This name is already in use.')
  await field.fill('scratch.md')
  await paste.click()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await field.fill('scratch copy.md')
  await paste.click()
  await expect(field).toHaveValue('README copy.md')
  await dialog.getByRole('button', { name: 'Skip' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row(page, /^scratch copy\.md/)).toHaveCount(1)
  await expect(row(page, /^README copy\.md/)).toHaveCount(0)
  await desktop(page).press('Meta+v')
  await expect(field).toHaveValue('scratch copy 2.md')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row(page, /^scratch copy 2\.md/)).toHaveCount(0)
  await expect(scratch(page)).toHaveCount(2)
  await expect(readme(page)).toHaveCount(2)
})

test('paste refuses the whole selection across worktrees or into a selected subtree', async ({
  page,
}) => {
  await page.goto(story())
  const folder = row(page, /^apps\b/)
  await scratch(page).press('Space')
  await folder.click({ modifiers: ['Meta'] })
  await page.keyboard.press('Meta+c')
  for (const [target, crossWorktree] of [
    [desktop(page), false],
    [row(page, /^main\b/).first(), true],
  ] as const) {
    await target.click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(menuItem(page, 'Paste')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(target).toBeFocused()
    await target.press('Meta+v')
    if (crossWorktree) {
      await expect(page.getByRole('dialog')).toContainText('same worktree')
      await page.keyboard.press('Escape')
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await expect(scratch(page)).toHaveCount(1)
})

test('trash asks once for topmost items and preserves them on Cancel', async ({
  page,
}) => {
  await page.goto(story())
  const folder = row(page, /^dist\b/)
  await folder.press('Space')
  await scratch(page).click({ modifiers: ['Shift'] })
  await expect(selected(page)).toHaveCount(3)
  await page.keyboard.press('Meta+Backspace')
  const dialog = page.getByRole('dialog', {
    name: 'Move 2 items to the trash?',
  })
  await expect(dialog).toContainText('dist, scratch.md')
  await expect(dialog).not.toContainText('index.js')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(selected(page)).toHaveCount(3)
  await scratch(page).click({ button: 'right' })
  await menuItem(page, 'Move to trash').click()
  await dialog.getByRole('button', { name: 'Move to trash' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(folder).toHaveCount(0)
  await expect(scratch(page)).toHaveCount(0)
  await expect(readme(page)).toBeVisible()
  await expect(page.locator('[role="treeitem"]:focus')).toHaveCount(1)
})

test('Select all includes unmounted rows and only the topmost entries go to the trash dialog', async ({
  page,
}) => {
  await page.goto(story('large-folder'))
  const folder = row(page, /^big\b/)
  await folder.press('ArrowRight')
  const first = row(page, /^file-0001\.ts/)
  await first.press('Meta+a')
  await expect(first).toBeFocused()
  expect(await page.getByRole('treeitem').count()).toBeLessThan(200)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text
        },
      },
    })
  })
  await first.press('Shift+F10')
  await menuItem(page, 'Copy relative path').click()
  await expect(first).toBeFocused()
  const paths = await page.evaluate(() =>
    document.body.dataset.copied?.split('\n'),
  )
  expect(paths).toHaveLength(2002)
  expect(paths?.slice(0, 2)).toEqual(['big', 'big/file-0001.ts'])
  expect(paths?.slice(-2)).toEqual(['big/file-2000.ts', 'README.md'])
  await first.press('Meta+Backspace')
  const question = page.getByRole('dialog', {
    name: 'Move 2 items to the trash?',
  })
  await expect(question).toContainText('big, README.md')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(first).toBeFocused()
})
