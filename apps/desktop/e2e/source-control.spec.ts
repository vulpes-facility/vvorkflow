import { expect, test } from '@playwright/test'
const story =
  '/iframe.html?id=screens-workbench--source-control&viewMode=story&globals=a11y.manual:!true'

test('Source Control separates staged changes and requires a confirmed commit and branch switch', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('Control+Shift+g')
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  const button = (name: string) =>
    side.getByRole('button', { name, exact: true })
  await button('Working diff scratch.md').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('+new')
  await page.keyboard.press('Escape')
  await button('Stage scratch.md').click()
  await button('Unstage scratch.md').click()
  await button('Stage scratch.md').click()
  const message = side.getByLabel('Commit message')
  await message.fill('Review a staged change')
  await message.press('Enter')
  await expect(dialog).not.toBeVisible()
  await button('Commit staged (1)').click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await button('Commit staged (1)').click()
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click()
  await expect(side.getByText('No changes')).toBeVisible()
  await side.getByLabel('Local branch').selectOption('demo')
  await button('Switch').click()
  await dialog.getByRole('button', { name: 'Switch branch' }).click()
  await expect(side.getByText('demo', { exact: true })).toBeVisible()
})
test('line attribution follows the cursor, marks edits and never enters saved text', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Enter')
  const editor = page.locator('.cm-content[contenteditable=true]')
  const note = editor.locator('.cm-line-blame')
  await expect(note).toContainText('Author 1')
  await expect(note).toContainText('a1b2c3d4')
  await expect(note).toContainText('On feat/terminal-tabs')
  await expect(note).toHaveAttribute(
    'title',
    /Current branch: feat\/terminal-tabs\nLocal branches containing this commit: feat\/terminal-tabs, demo/,
  )
  await editor.press('ArrowDown')
  await expect(note).toContainText('Author 2')
  await page.keyboard.insertText('edited text')
  await expect(note).toContainText('Uncommitted')
  await editor.press('Meta+s')
  const disk = () =>
    page.evaluate(
      async () =>
        (
          await window.sampleFiles!.read(
            '~/code/vvorkflow.terminal-tabs',
            'scratch.md',
          )
        ).text,
    )
  await expect.poll(disk).toContain('edited text')
  expect(await disk()).not.toContain('Uncommitted')
})
