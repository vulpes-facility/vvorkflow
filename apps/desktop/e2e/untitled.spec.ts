import { expect, test, type Page } from '@playwright/test'

// Untitled tabs: a new text file with no path, its draft, the question
// before its close, and its save with the name dialog of the app, as in a
// window of a remote engine, which has no save dialog of the system
// (docs/architecture/workbench.md, "Untitled files").

const story =
  '/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true'
const worktree = '~/code/vvorkflow.terminal-tabs'

/** The empty part of the tab strip of the first group, after its tabs. */
const emptyStrip = (page: Page) => page.locator('.dv-void-container').first()
const untitledTab = (page: Page, name: string) =>
  page.getByRole('tab', { name, exact: true })
const untitledEditor = (page: Page, name: string) =>
  page.getByRole('textbox', { name, exact: true })
const disk = (page: Page, path: string) =>
  page.evaluate(
    async ([tree, file]) => (await window.sampleFiles!.read(tree!, file!)).text,
    [worktree, path],
  )

test('a double-click on the empty tab strip opens an untitled tab with the focus, and New text file opens the next one', async ({
  page,
}) => {
  await page.goto(story)
  await emptyStrip(page).dblclick()
  const first = untitledEditor(page, 'Untitled-1')
  await expect(first).toBeFocused()
  await expect(untitledTab(page, 'Untitled-1')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await page.keyboard.type('first notes')
  await expect(untitledTab(page, 'Untitled-1')).toHaveAccessibleDescription(
    'Unsaved changes',
  )

  // A double-click on a tab opens no new tab.
  await untitledTab(page, 'Untitled-1').dblclick()
  await expect(page.getByRole('tab', { name: /^Untitled-/ })).toHaveCount(1)

  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('new text file')
  await page.keyboard.press('Enter')
  await expect(untitledEditor(page, 'Untitled-2')).toBeFocused()
  await expect(first).toBeHidden()
  await untitledTab(page, 'Untitled-1').click()
  await expect(first).toContainText('first notes')
})

// Each point of a group header that is not a tab or a control opens an
// untitled tab, also right after a tab that cuts a long title, and at the
// right end of the header.
test('a double-click right after the last tab and at the right end of the header opens an untitled tab', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2160, height: 900 })
  await page.goto(
    '/iframe.html?id=screens-workbench--long-tab-names&viewMode=story&globals=a11y.manual:!true',
  )
  const header = page.locator('.dv-tabs-and-actions-container').first()
  await expect(header.locator('.dv-tab').first()).toBeVisible()
  const points = await header.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const end = Math.max(
      ...[...element.querySelectorAll('.dv-tab')].map(
        (tab) => tab.getBoundingClientRect().right,
      ),
    )
    const y = box.top + box.height / 2
    return {
      room: box.right - end,
      after: [end + 20, y],
      right: [box.right - 4, y],
    }
  })
  expect(points.room).toBeGreaterThan(40)
  await page.mouse.dblclick(points.after[0]!, points.after[1]!)
  await expect(untitledEditor(page, 'Untitled-1')).toBeFocused()
  await page.mouse.dblclick(points.right[0]!, points.right[1]!)
  await expect(untitledEditor(page, 'Untitled-2')).toBeFocused()
})

test('an untitled tab with text asks before it closes, and an empty one closes with no question', async ({
  page,
}) => {
  await page.goto(story)
  await emptyStrip(page).dblclick()
  await expect(untitledEditor(page, 'Untitled-1')).toBeFocused()
  await page.keyboard.type('draft')
  await page.keyboard.press('Meta+W')
  const dialog = page.getByRole('dialog', {
    name: 'Save the changes to Untitled-1?',
  })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(untitledEditor(page, 'Untitled-1')).toContainText('draft')
  await page.keyboard.press('Meta+W')
  await dialog.getByRole('button', { name: 'Do not save' }).click()
  await expect(untitledTab(page, 'Untitled-1')).toHaveCount(0)

  // The lowest free name comes back, and an empty tab asks nothing.
  await emptyStrip(page).dblclick()
  await expect(untitledEditor(page, 'Untitled-1')).toBeFocused()
  await page.keyboard.press('Meta+W')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(untitledTab(page, 'Untitled-1')).toHaveCount(0)
})

test('Save asks for a path in the selected folder, refuses a file that is there, and shows the saved file in place of the tab', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^desktop\b/ }).click()
  // A file that is there.
  await disk(page, 'apps/desktop/scratch.md')
  await emptyStrip(page).dblclick()
  await expect(untitledEditor(page, 'Untitled-1')).toBeFocused()
  await page.keyboard.type('saved notes')
  await page.keyboard.press('Meta+S')

  const dialog = page.getByRole('dialog', {
    name: 'Save Untitled-1 in vvorkflow.terminal-tabs',
  })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue('apps/desktop/Untitled-1.txt')
  await expect(name).toBeFocused()
  // Only the stem of the last name is selected.
  expect(
    await name.evaluate((input: HTMLInputElement) => [
      input.selectionStart,
      input.selectionEnd,
    ]),
  ).toEqual(['apps/desktop/'.length, 'apps/desktop/Untitled-1'.length])

  await name.fill('apps/desktop/scratch.md')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(name).toHaveAccessibleDescription(
    'apps/desktop/scratch.md is there already.',
  )

  await name.fill('apps/desktop/notes.txt')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(untitledTab(page, 'Untitled-1')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'notes.txt' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const editor = page.getByRole('textbox', { name: 'apps/desktop/notes.txt' })
  await expect(editor).toContainText('saved notes')
  expect(await disk(page, 'apps/desktop/notes.txt')).toBe('saved notes')
})

test('Save in the question before a close writes the file and closes the tab', async ({
  page,
}) => {
  await page.goto(story)
  await emptyStrip(page).dblclick()
  await expect(untitledEditor(page, 'Untitled-1')).toBeFocused()
  await page.keyboard.type('closing notes')
  await page.keyboard.press('Meta+W')
  await page
    .getByRole('dialog', { name: 'Save the changes to Untitled-1?' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()

  const dialog = page.getByRole('dialog', {
    name: 'Save Untitled-1 in vvorkflow.terminal-tabs',
  })
  // With no selected row, the root of the worktree.
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue('Untitled-1.txt')
  await name.fill('closed.txt')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(untitledTab(page, 'Untitled-1')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'closed.txt' })).toHaveCount(0)
  expect(await disk(page, 'closed.txt')).toBe('closing notes')
})
