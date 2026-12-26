import { expect, test } from '@playwright/test'

declare global {
  interface Window {
    externalBranchChange?: (tree: string, name: string) => void
    /** The text of each write to the clipboard, in this test. */
    copied?: string[]
  }
}

const story =
  '/iframe.html?id=screens-workbench--source-control&viewMode=story&globals=a11y.manual:!true'

// Each section of the side bar folds as a whole, with one header
// (docs/conventions/design.md, "Side bar views").
test('the sections of Source Control fold as a whole, and Graph opens the history', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  const staged = side.getByRole('button', { name: /^Staged Changes/ })
  const changes = side.getByRole('button', { name: /^Changes/ })
  const history = side.getByRole('button', { name: 'Recent Commits' })
  const diff = side.getByRole('button', { name: 'Working diff scratch.md' })
  const commit = side.getByRole('button', { name: /Add the job queue/ })
  await expect(staged).toContainText('0')
  await expect(changes).toContainText('1')
  await changes.click()
  await expect(changes).toHaveAttribute('aria-expanded', 'false')
  await expect(diff).toHaveCount(0)
  await expect(staged).toHaveAttribute('aria-expanded', 'true')
  await changes.press('Enter')
  await expect(diff).toBeVisible()
  await history.click()
  await expect(history).toHaveAttribute('aria-expanded', 'false')
  await expect(commit).toHaveCount(0)
  await side.getByRole('button', { name: 'Graph', exact: true }).click()
  const graph = side.getByRole('button', { name: 'Commit graph' })
  await expect(graph).toHaveAttribute('aria-expanded', 'true')
  await expect(commit).toBeVisible()
})

test('a section header of Source Control and of Pager is the same as one of Agents', async ({
  page,
}) => {
  const header = (name: string | RegExp) =>
    page.getByRole('button', { name }).evaluate((button) => {
      const style = getComputedStyle(button)
      return {
        height: button.getBoundingClientRect().height,
        weight: style.fontWeight,
        padding: style.paddingLeft,
        size: style.fontSize,
      }
    })
  await page.goto(
    '/iframe.html?id=screens-workbench--agents&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  const agents = await header('Allowance')
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  expect(await header(/^Staged Changes/)).toEqual(agents)
  expect(await header(/^Changes/)).toEqual(agents)
  expect(await header('Recent Commits')).toEqual(agents)
  await page.goto(
    '/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  expect(await header(/^Rooms/)).toEqual(agents)
  expect(await header(/^Messages/)).toEqual(agents)
})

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

test('a Git action error stays in Source Control and appears in notifications', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await side.getByRole('button', { name: 'Open file scratch.md' }).click()
  await page.locator('.cm-content[contenteditable=true]').press('x')
  await side
    .getByRole('button', { name: 'Stage scratch.md', exact: true })
    .click()
  const problem = 'Save the file before staging its changes.'
  await expect(side.getByRole('alert')).toHaveText(problem)
  await page
    .getByRole('button', { name: 'Notifications, 1 unseen error' })
    .click()
  const entry = page
    .getByRole('list', { name: 'Recent notices' })
    .getByRole('listitem')
  await expect(entry).toContainText('Git')
  await expect(entry).toContainText(problem)
  await expect(side.getByRole('alert')).toHaveText(problem)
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
  const compare = page.getByRole('dialog').getByRole('button', {
    name: 'Compare scratch.md at a1b2c3d4',
  })
  // A file closes the dialog and opens its comparison.
  await compare.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-diff-host]:visible')).toContainText(
    'committed text',
  )
  await entry.click()
  await compare.click()
  await expect(
    page.getByRole('tab', { name: /scratch.md .*a1b2c3d4/ }),
  ).toHaveCount(1)
  await expect(
    side.getByRole('button', { name: 'Stage scratch.md' }),
  ).toBeVisible()
  await expect(page.getByRole('dialog')).not.toBeVisible()
})

test('a commit opens its details in a modal dialog, and the list does not move', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  // The side bar, also while the dialog hides it from assistive technology.
  const rows = () =>
    page.locator('[data-region="side-bar"]').evaluate((panel) =>
      [...panel.querySelectorAll('h3, button')].map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
  const entry = side.getByRole('button', { name: /Add the job queue/ })
  await expect(entry).toBeVisible()
  // A row opens a dialog, and does not fold out.
  await expect(entry).toHaveAttribute('aria-haspopup', 'dialog')
  const before = await rows()
  await entry.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Commit details' })
  await expect(dialog).toContainText(
    'Add the job queue\n\nThe queue runs one job at a time.\nA failed job runs again until it has used all its attempts.',
    { useInnerText: true },
  )
  await expect(dialog).toContainText('Commit' + 'a1b2c3d4'.repeat(5))
  await expect(dialog).toContainText('AuthorAlex Kim')
  await expect(dialog).toContainText('Rangebbbbbbbb..a1b2c3d4')
  await expect(dialog).not.toContainText('Merge of')
  await expect(
    dialog.getByRole('region', { name: 'Changed files' }).getByRole('button'),
  ).toHaveText(['scratch.md'])
  expect(await rows()).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(entry).toBeFocused()

  await side
    .getByRole('button', { name: /Merge 'retry' into the queue/ })
    .click()
  await expect(dialog).toContainText('Merge ofa1b2c3d4, dddddddd')
  await expect(dialog).toContainText('Rangea1b2c3d4..c0ffee00')
})

test('the file menu and Source Control keep distinct diff tabs for one path', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  // A double-click keeps the diff, which a click opens in preview.
  await side.getByRole('button', { name: 'Working diff scratch.md' }).dblclick()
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

test('a change opens its diff in preview on a click, keeps it on a double-click, opens it to the side on Alt+click, and has a menu', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          ;(window.copied ??= []).push(text)
          return Promise.resolve()
        },
      },
    })
  })
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  const change = side.getByRole('button', { name: 'Working diff scratch.md' })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  await change.click()
  await expect(tab('scratch.md (Working Tree), preview')).toBeVisible()
  await change.dblclick()
  await expect(tab('scratch.md (Working Tree)')).toBeVisible()
  await expect(tab('scratch.md (Working Tree), preview')).toHaveCount(0)

  // Alt+click opens a normal tab in a new group on the right.
  const groups = page.locator('.dv-groupview')
  const before = await groups.count()
  await change.click({ modifiers: ['Alt'] })
  await expect(groups).toHaveCount(before + 1)
  await expect(
    page.locator('.dv-active-group [role="tab"][aria-selected="true"]'),
  ).toHaveAttribute('aria-label', 'scratch.md (Working Tree)')

  // The menu keys open the menu of the focused change, as a right-click
  // does, and the focus goes back to the change.
  await change.focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  for (const item of [
    'Open changes',
    'Open changes to the side',
    'Open file',
    'Stage',
    'Copy path',
    'Copy relative path',
    'Reveal in Explorer',
  ])
    await expect(
      menu.getByRole('menuitem', { name: item, exact: true }),
    ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(change).toBeFocused()
  await change.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Copy relative path' }).click()
  await expect
    .poll(() => page.evaluate(() => window.copied))
    .toEqual(['scratch.md'])
  await change.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Stage', exact: true }).click()
  const staged = side.getByRole('button', { name: 'Staged diff scratch.md' })
  await staged.click({ button: 'right' })
  await expect(
    menu.getByRole('menuitem', { name: 'Unstage', exact: true }),
  ).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Reveal in Explorer' }).click()
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await expect(row).toBeFocused()
  await expect(row).toHaveAttribute('aria-selected', 'true')
})

test('line attribution follows the cursor, marks edits and never enters saved text', async ({
  page,
}) => {
  await page.goto(story)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  const editor = page.locator('.cm-content[contenteditable=true]')
  const note = page.locator('.cm-line-blame')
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
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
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

test('the line history marks the commit of the line, whose details open over it', async ({
  page,
}) => {
  await page.goto(story)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await page.locator('.cm-line-blame').click()
  const history = page.getByRole('dialog', { name: 'scratch.md' })
  const current = history.locator('[aria-current="true"]')
  await expect(current).toHaveCount(1)
  await expect(current).toContainText('Add the job queue')
  await current.click()
  const details = page.getByRole('dialog', { name: 'Commit details' })
  await expect(details).toContainText('The queue runs one job at a time.')
  // A file closes both dialogs and opens its comparison.
  await details.getByRole('button', { name: /Compare scratch/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-diff-host]:visible')).toContainText(
    'committed text',
  )
})

test('graph compares two commits without checking either out', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Source Control' }).click()
  const side = page.getByRole('tabpanel', { name: 'Source Control' })
  await side.getByRole('button', { name: 'Graph', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Commit details' })
  await side.getByRole('button', { name: /Initial queue/ }).click()
  await dialog.getByRole('button', { name: 'Set as comparison base' }).click()
  await expect(dialog).toContainText('(comparison base)')
  await page.keyboard.press('Escape')
  await expect(side.getByText('Clear comparison base bbbbbbbb')).toBeVisible()
  await side.getByRole('button', { name: /Add the job queue/ }).click()
  await expect(dialog).toContainText('Rangebbbbbbbb..a1b2c3d4')
  await dialog.getByRole('button', { name: /Compare scratch/ }).click()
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
