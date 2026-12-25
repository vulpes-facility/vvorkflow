import { expect, test, type Page } from '@playwright/test'

// Split editor and the focus of the editor groups
// (docs/architecture/workbench.md, "Tabs"). The stories are of macOS.
const files =
  '/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true'
const split =
  '/iframe.html?id=screens-workbench--split-file&viewMode=story&globals=a11y.manual:!true'
const worktree = '~/code/vvorkflow.terminal-tabs'

const editors = (page: Page) =>
  page.getByRole('textbox', { name: 'scratch.md' })
const scratchTabs = (page: Page) =>
  page.getByRole('tab', { name: /^scratch\.md(, preview)?$/ })
const disk = (page: Page) =>
  page.evaluate(
    async (worktree) =>
      (await window.sampleFiles!.read(worktree, 'scratch.md')).text,
    worktree,
  )

const palette = (page: Page) => page.getByRole('combobox', { name: 'Command' })
const commands = (page: Page) =>
  page.getByRole('listbox', { name: 'Commands' }).getByRole('option')

/** Runs a command of the palette by its name, with the keyboard. */
async function runCommand(page: Page, name: string) {
  await page.keyboard.press('F1')
  await palette(page).fill(name)
  await expect(commands(page)).toHaveText([new RegExp(`^${name}`)])
  await page.keyboard.press('Enter')
}

test('Split editor right shows a file in a new pane with one text, and only its last pane asks at the close', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')

  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toBeFocused()
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('Both. ')
  await expect(left).toContainText('Both. # Job queue')
  for (const tab of await scratchTabs(page).all())
    await expect(tab).toHaveAccessibleDescription('Unsaved changes')

  // The left pane keeps the edits, so the close of the right pane asks
  // nothing.
  await page.keyboard.press('Meta+W')
  await expect(editors(page)).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(scratchTabs(page)).toHaveAccessibleDescription('Unsaved changes')
  await expect(left).toContainText('Both. # Job queue')

  await left.focus()
  await page.keyboard.press('Meta+W')
  await page
    .getByRole('dialog', { name: 'Save the changes to scratch.md?' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await expect(scratchTabs(page)).toHaveCount(0)
  expect(await disk(page)).toMatch(/^Both\. # Job queue/)
})

test('a split of a file with edits past the end of the disk text starts at the cursor of the tab', async ({
  page,
}) => {
  // A story with a workspace, whose journal reads the cursor of a tab.
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  await page.keyboard.press('Meta+1')
  await expect(editors(page).first()).toBeFocused()
  await page.keyboard.press('Meta+End')
  await page.keyboard.type('\nA new line\nAnd one more')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')

  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(3)
  await page.keyboard.type('|')
  await expect(editors(page).first()).toContainText('And one mo|re')
})

test('a split keeps the word wrap of the tab, and each pane toggles its own', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')
  const wraps = /\bcm-lineWrapping\b/
  await page.keyboard.press('Alt+z')
  await expect(editors(page)).toHaveClass(wraps)
  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toBeFocused()
  await expect(left).toHaveClass(wraps)
  await expect(right).toHaveClass(wraps)

  // Alt+Z in one pane changes only that pane.
  await page.keyboard.press('Alt+z')
  await expect(right).not.toHaveClass(wraps)
  await expect(left).toHaveClass(wraps)
  await left.focus()
  await page.keyboard.press('Alt+z')
  await expect(left).not.toHaveClass(wraps)
  await expect(right).not.toHaveClass(wraps)
  await right.focus()
  await page.keyboard.press('Alt+z')
  await expect(right).toHaveClass(wraps)
  await expect(left).not.toHaveClass(wraps)
})

test('the panes of a restored split keep their own cursors, and the group keys move the focus between them', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toContainText('# Job queue')

  // The right pane starts on the second line, and the left one on the first.
  await page.keyboard.press('Meta+2')
  await expect(right).toBeFocused()
  await page.keyboard.type('Two ')
  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.type('One ')
  for (const editor of [left, right])
    await expect(editor).toContainText('One # Job queueTwo ')

  // Focus next editor group goes from the last group to the first one.
  await page.keyboard.press('Meta+2')
  await runCommand(page, 'Focus next editor group')
  await expect(left).toBeFocused()
  await runCommand(page, 'Focus previous editor group')
  await expect(right).toBeFocused()
})

test('an undo in either pane undoes the last edit of the file, whichever pane made it', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toContainText('# Job queue')
  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.type('One ')
  await page.keyboard.press('Meta+2')
  await expect(right).toBeFocused()
  await page.keyboard.type('Two ')

  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.press('Meta+z')
  for (const editor of [left, right]) {
    await expect(editor).toContainText('One # Job queue')
    await expect(editor).not.toContainText('Two ')
  }
  await page.keyboard.press('Meta+2')
  await page.keyboard.press('Meta+z')
  for (const editor of [left, right])
    await expect(editor).not.toContainText('One ')
  await page.keyboard.press('Meta+Shift+z')
  for (const editor of [left, right])
    await expect(editor).toContainText('One # Job queue')
})

test('Split editor moves another tab only away from the other tabs of its group', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')
  const welcome = page.getByRole('tab', { name: 'Welcome', exact: true })
  await welcome.click()

  await runCommand(page, 'Split editor down')
  const scratch = scratchTabs(page)
  await expect
    .poll(async () => {
      const [above, below] = [
        await scratch.boundingBox(),
        await welcome.boundingBox(),
      ]
      return above && below && below.y > above.y
    })
    .toBe(true)

  // The Welcome tab is alone in its group now.
  await welcome.click()
  await page.keyboard.press('F1')
  await palette(page).fill('Split editor')
  await expect(commands(page)).toHaveCount(0)
})
