import { expect, test } from '@playwright/test'

declare global {
  interface Window {
    externalBranchChange?: (tree: string, name: string) => void
  }
}

const story =
  '/iframe.html?id=screens-workbench--source-control&viewMode=story&globals=a11y.manual:!true'

test('Source Control separates staged changes and requires a confirmed commit', async ({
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
  const diff = page.locator('[data-diff-host]:visible')
  await expect(dialog).not.toBeVisible()
  await expect(diff).toContainText('index text')
  await expect(diff).toContainText('working text')
  // CodeMirror keeps both sides focusable for selection and copying.
  const panes = diff.locator('.cm-content')
  await expect(panes.locator('visible=true')).toHaveCount(2)
  await expect(panes.last()).toBeFocused()
  for (const pane of await panes.all()) {
    await expect(pane).toHaveAttribute('aria-readonly', 'true')
    const before = await pane.textContent()
    await pane.press('x')
    await expect(pane).toHaveText(before!)
  }
  await button('Stage scratch.md').click()
  await button('Staged diff scratch.md').click()
  await expect(diff).toContainText('original text')
  await expect(diff).toContainText('index text')
  await expect(diff).not.toContainText('working text')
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
})

test('the current branch is read-only and follows an external switch', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await expect(
    side.getByText('feat/terminal-tabs', { exact: true }),
  ).toBeVisible()
  await expect(
    side.getByRole('button', { name: /branch|feat\/terminal-tabs/i }),
  ).toHaveCount(0)
  await side.getByRole('button', { name: 'Stage scratch.md' }).click()
  await side.getByLabel('Commit message').fill('Check the current branch')
  await side.getByRole('button', { name: 'Commit staged (1)' }).click()
  const dialog = page.getByRole('dialog')
  const commit = dialog.getByRole('button', { name: 'Commit', exact: true })
  await expect(commit).toBeEnabled()
  await page.evaluate(() => {
    window.externalBranchChange!('~/code/vvorkflow.terminal-tabs', 'demo')
  })
  await expect(commit).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(side.getByText('demo', { exact: true })).toBeVisible()
  await expect(side.getByLabel('Commit message')).toHaveValue(
    'Check the current branch',
  )
})

test('the Git worktree palette switches the Source Control view', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const worktree = page.getByRole('button', { name: /Git worktree/ })
  await worktree.press('Enter')
  const filter = page.getByRole('combobox', { name: 'Git worktree' })
  await filter.fill('vvorkflow.explorer')
  await filter.press('Enter')
  await expect(worktree).toHaveText('~/code/vvorkflow.explorer')
  await expect(worktree).toBeFocused()
})

test('recent commits open read-only comparisons beside the editable file', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await side.getByRole('button', { name: 'Open file scratch.md' }).click()
  await expect(page.locator('.cm-content[contenteditable=true]')).toBeVisible()
  const entry = side.getByRole('button', { name: /Add the job queue/ })
  await expect(entry).not.toContainText('\u00b7')
  await expect(entry.locator('time')).toBeVisible()
  await entry.click()
  const compare = side.getByRole('button', {
    name: 'Compare scratch.md at a1b2c3d4',
  })
  await compare.click()
  await expect(page.locator('[data-diff-host]:visible')).toContainText(
    'committed text',
  )
  await compare.click()
  await expect(
    page.getByRole('tab', { name: /scratch.md .*a1b2c3d4/ }),
  ).toHaveCount(1)
  await expect(
    side.getByRole('button', { name: 'Stage scratch.md' }),
  ).toBeVisible()
  await expect(page.getByRole('dialog')).not.toBeVisible()
})

test('the file menu and Source Control keep distinct diff tabs for one path', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await side.getByRole('button', { name: 'Working diff scratch.md' }).click()
  const review = page.getByRole('tab', {
    name: 'scratch.md (Working Tree)',
    exact: true,
  })
  await expect(review).toBeVisible()
  await side.getByRole('button', { name: 'Open file scratch.md' }).click()
  await page
    .getByRole('tab', { name: 'scratch.md', exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open changes' }).click()
  const changes = page.getByRole('tab', {
    name: 'scratch.md (changes)',
    exact: true,
  })
  await expect(changes).toBeVisible()
  const right = page.locator('[data-diff-host]:visible .cm-content').last()
  await expect(right).toContainText('Job queue')
  await right.press('x')
  await expect(right).toContainText('x# Job queue')
  await review.click()
  await expect(right).toContainText('working text')
  await changes.click()
  await expect(right).toContainText('x# Job queue')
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
  await expect(note.locator('span')).toHaveCount(4)
  await expect(note).not.toContainText('\u00b7')
  await expect(note).not.toHaveAttribute('title', /\u00b7/)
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

test('selecting a hunk only stages it on explicit activation', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await button('Working diff scratch.md').click()
  await button('Select lines').click()
  await page.getByRole('checkbox', { name: /Select hunk/ }).check()
  await expect(button('Stage scratch.md')).toBeVisible()
  await page.getByRole('checkbox', { name: '+working text' }).uncheck()
  await button('Stage selected lines (1)').click()
  await expect(button('Unstage scratch.md')).toBeVisible()
})

test('line annotation and gutter open read-only history and live changes', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Enter')
  await page.locator('.cm-line-blame').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Line history')).toBeVisible()
  await dialog.getByText('Show file revisions').click()
  await expect(dialog.getByText('File revisions')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await page.locator('.cm-changed-lines [title]:visible').first().click()
  await expect(page.locator('[data-diff-host]:visible')).toBeVisible()
})

test('graph compares two commits without checking either out', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await side.getByRole('button', { name: 'Graph', exact: true }).click()
  await side.getByRole('button', { name: /Initial queue/ }).click()
  await side.getByText('Set as comparison base').click()
  await side.getByRole('button', { name: /Add the job queue/ }).click()
  await side.getByRole('button', { name: /Compare scratch/ }).click()
  await expect(
    page.getByRole('tab', { name: /bbbbbbbb → a1b2c3d4/ }),
  ).toBeVisible()
})

test('the read-only review divider keeps both sides visible and leaves Git untouched', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  await page.getByRole('button', { name: 'Working diff scratch.md' }).click()
  const divider = page.getByRole('separator', { name: 'Resize diff panes' })
  const rect = (await divider.boundingBox())!
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 50)
  await page.mouse.down()
  await page.mouse.move(rect.x + 600, rect.y + 50, { steps: 4 })
  await page.mouse.up()
  await expect(divider).toHaveAttribute('aria-valuenow', '80')
  await divider.press('Home')
  await expect(divider).toHaveAttribute('aria-valuenow', '20')
  await expect(
    page.locator('[data-diff-host] .cm-content[aria-readonly=true]:visible'),
  ).toHaveCount(2)
  await expect(
    page.getByRole('button', { name: 'Stage scratch.md' }),
  ).toBeVisible()
})
