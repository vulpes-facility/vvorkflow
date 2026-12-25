import { expect, test, type Page } from '@playwright/test'

// The keys of VS Code and its chords, such as Ctrl+K Ctrl+W
// (docs/architecture/workbench.md, "Commands and input"): the first press
// waits for the second one, which the status bar shows, and Escape or a key
// of no chord ends the wait with no command.

const story = (id: string, platform: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

/** The Explorer row of a file of the current worktree. */
const row = (page: Page, name: string) =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}`) }).first()
/** The tab of a file, by its whole name. */
const tab = (page: Page, name: string) =>
  page.getByRole('tab', { name, exact: true })
const status = (page: Page) => page.getByRole('contentinfo', { name: 'Status' })
const waiting = 'Ctrl+K was pressed. Press the second key of the shortcut'

/** Opens scratch.md in the preview tab, whose editor takes the focus. */
async function openPreview(page: Page, platform: string) {
  await page.goto(story('files', platform))
  await row(page, 'scratch\\.md').click()
  await expect(tab(page, 'scratch.md, preview')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await expect(editor).toBeFocused()
  return editor
}

test('Ctrl+K waits in the status bar with no layout shift, and Ctrl+K Enter keeps the preview tab open', async ({
  page,
}) => {
  const editor = await openPreview(page, 'windows')
  const before = await status(page).boundingBox()
  const area = await editor.boundingBox()
  await page.keyboard.press('Control+k')
  await expect(status(page).getByRole('status')).toContainText(waiting)
  expect(await status(page).boundingBox()).toEqual(before)
  expect(await editor.boundingBox()).toEqual(area)
  await page.keyboard.press('Enter')
  await expect(tab(page, 'scratch.md')).toBeVisible()
  await expect(status(page).getByRole('status')).not.toContainText(waiting)
  // The window took Enter: the editor has no new line.
  await expect(page.locator('.cm-line').first()).toHaveText('# Job queue')
  await expect(editor).toBeFocused()
})

test('Escape and a key of no chord end the wait with no command and reach no editor', async ({
  page,
}) => {
  const editor = await openPreview(page, 'linux')
  await page.keyboard.press('Control+k')
  await expect(status(page).getByRole('status')).toContainText(waiting)
  await page.keyboard.press('Escape')
  await expect(status(page).getByRole('status')).not.toContainText(waiting)
  await expect(tab(page, 'scratch.md, preview')).toBeVisible()
  await expect(editor).toBeFocused()
  await page.keyboard.press('Control+k')
  await page.keyboard.press('x')
  await expect(status(page).getByRole('status')).not.toContainText(waiting)
  await expect(page.locator('.cm-line').first()).toHaveText('# Job queue')
  // The next key is a key of the editor again.
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('x')
  await expect(page.locator('.cm-line').first()).toHaveText('x# Job queue')
})

test('Ctrl+K Ctrl+W closes all tabs, and the reference shows each press of the chord', async ({
  page,
}) => {
  await openPreview(page, 'linux')
  await page.keyboard.press('Control+k')
  await page.keyboard.press('Control+w')
  await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toHaveCount(0)

  await page.keyboard.press('F1')
  const input = page.getByRole('combobox', { name: 'Command' })
  await input.fill('key sho')
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await dialog
    .getByRole('textbox', { name: 'Filter shortcuts' })
    .fill('close all tabs')
  const list = dialog.getByRole('region')
  await expect(list.getByRole('term')).toHaveText('Close all tabs')
  await expect(list.locator('[data-slot="kbd"]')).toHaveText([
    'Ctrl',
    'K',
    'Ctrl',
    'W',
  ])
  expect(await list.ariaSnapshot()).toContain('Control + K, then Control + W')
})

test('the keys of VS Code split the editor, focus a group and go back on Windows', async ({
  page,
}) => {
  const editors = await openPreview(page, 'windows')
  await page.keyboard.press('Control+Backslash')
  await expect(editors).toHaveCount(2)
  await expect(editors.last()).toBeFocused()
  await page.keyboard.press('Control+1')
  await expect(editors.first()).toBeFocused()

  await page.keyboard.press('Control+g')
  const line = page.locator('.cm-goto-line input[name=line]')
  await line.fill('10')
  await line.press('Enter')
  const current = page.locator(
    '.dv-active-group .cm-lineNumbers .cm-activeLineGutter',
  )
  await expect(current).toHaveText('10')
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(current).toHaveText('1')
})
