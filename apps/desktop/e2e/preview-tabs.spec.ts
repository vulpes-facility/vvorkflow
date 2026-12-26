import { expect, test, type Page } from '@playwright/test'
import { drag, groups } from './tab-strip.js'

// Preview tabs (docs/architecture/workbench.md, "Tabs"): a single click in
// the Explorer, a match of the Search and Quick Open open a file in the
// preview tab of the active group, which the next one replaces in its place.
// An edit in the IDE, a double-click, a drag or a move, and Keep open make it
// a normal tab; a change on the disk and a switch to another tab do not.

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

/** The Explorer row of a file of the current worktree. */
const row = (page: Page, name: string) =>
  page.getByRole('treeitem', { name: new RegExp(`^${name}`) }).first()
/** The tab of a file, by its whole name. */
const tab = (page: Page, name: string) =>
  page.getByRole('tab', { name, exact: true })
/** The names of the tabs of the active group, in the order of the strip. */
const strip = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.dv-active-group [role="tab"]')].map((tab) =>
      tab.getAttribute('aria-label'),
    ),
  )

test('a click opens a preview tab, which the next click replaces in its place', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  const preview = tab(page, 'scratch.md, preview')
  await expect(preview).toHaveAttribute('aria-selected', 'true')
  await expect(preview.getByText('scratch.md', { exact: true })).toHaveCSS(
    'font-style',
    'italic',
  )
  await expect(page.getByRole('textbox', { name: 'scratch.md' })).toBeFocused()
  // The tooltip says that it is a preview.
  await preview.locator('[data-slot="tooltip-trigger"]').hover()
  const tooltip = page.locator('[data-slot="tooltip-content"]')
  await expect(tooltip.getByText('Preview', { exact: true })).toBeVisible()
  await page.mouse.move(0, 0)

  // The first click of a double-click replaces the preview too, as in VS Code.
  await row(page, 'status-bar\\.tsx').dblclick()
  expect(await strip(page)).toEqual(['Welcome', 'status-bar.tsx'])
  await row(page, 'scratch\\.md').click()
  // A move of a normal tab leaves the preview tab a preview.
  await tab(page, 'status-bar.tsx').click()
  await page.keyboard.press('Control+Shift+PageDown')
  await expect
    .poll(() => strip(page))
    .toEqual(['Welcome', 'scratch.md, preview', 'status-bar.tsx'])
  await row(page, 'README\\.md').click()
  await expect(tab(page, 'README.md, preview')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  expect(await strip(page)).toEqual([
    'Welcome',
    'README.md, preview',
    'status-bar.tsx',
  ])
  // A click on the file of the preview shows it, and keeps it a preview.
  await tab(page, 'Welcome').click()
  await row(page, 'README\\.md').click()
  await expect(tab(page, 'README.md, preview')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  // A click on a file of a normal tab never makes it a preview.
  await row(page, 'status-bar\\.tsx').click()
  await expect(tab(page, 'status-bar.tsx')).toHaveAttribute(
    'aria-selected',
    'true',
  )
  expect(await strip(page)).toHaveLength(3)
})

test('Alt+click on a file of the Explorer and Open to the side open a normal tab in the group on the right', async ({
  page,
}) => {
  await page.goto(story('files'))
  const groups = page.locator('.dv-groupview')
  await expect(groups).toHaveCount(1)
  await row(page, 'scratch\\.md').click({ modifiers: ['Alt'] })
  await expect(groups).toHaveCount(2)
  expect(await strip(page)).toEqual(['scratch.md'])
  // From the last group on the right, an Alt double-click adds one group.
  await row(page, 'README\\.md').dblclick({ modifiers: ['Alt'] })
  await expect(groups).toHaveCount(3)
  expect(await strip(page)).toEqual(['README.md'])

  // From the first group, Open to the side uses the group on its right.
  await tab(page, 'Welcome').click()
  await row(page, 'status-bar\\.tsx').click({ button: 'right' })
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: 'Open to the side', exact: true })
    .click()
  await expect(groups).toHaveCount(3)
  expect(await strip(page)).toEqual(['scratch.md', 'status-bar.tsx'])
})

test('Open to the side with several files opens each one in the new group, also a file that is open in another group', async ({
  page,
}) => {
  await page.goto(story('files'))
  // The double-click selects scratch.md, so Command adds the two others.
  await row(page, 'scratch\\.md').dblclick()
  for (const name of ['status-bar\\.tsx', 'README\\.md'])
    await row(page, name).click({ modifiers: ['Meta'] })
  await row(page, 'README\\.md').click({ button: 'right' })
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: 'Open to the side', exact: true })
    .click()
  await expect(page.locator('.dv-groupview')).toHaveCount(2)
  await expect
    .poll(() => strip(page))
    .toEqual(['status-bar.tsx', 'scratch.md', 'README.md'])
  // The first group keeps its tab of the file.
  expect(
    await page
      .locator('.dv-groupview')
      .first()
      .locator('[role="tab"]')
      .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('aria-label'))),
  ).toEqual(['Welcome', 'scratch.md'])
})

test('a split group with only its preview tab stays when the next preview replaces it', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  // Split right opens the file in a new group, as a normal tab.
  await tab(page, 'scratch.md, preview').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Split right' }).click()
  await expect(tab(page, 'scratch.md')).toBeVisible()
  await tab(page, 'scratch.md, preview').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Close', exact: true }).click()
  await expect(tab(page, 'scratch.md, preview')).toHaveCount(0)
  await tab(page, 'scratch.md').click()
  await row(page, 'README\\.md').click()
  await expect(tab(page, 'README.md, preview')).toBeVisible()
  await tab(page, 'scratch.md').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Close', exact: true }).click()
  expect(await groups(page)).toEqual([['Welcome'], ['README.md, preview']])

  await tab(page, 'README.md, preview').click()
  await row(page, 'status-bar\\.tsx').click()
  await expect(tab(page, 'status-bar.tsx, preview')).toBeVisible()
  expect(await groups(page)).toEqual([['Welcome'], ['status-bar.tsx, preview']])
})

test('an edit keeps the tab open, and a change on the disk does not', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await expect(editor).toContainText('# Job queue')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', '# Changed on the disk\n'),
  )
  await expect(editor).toContainText('# Changed on the disk')
  await expect(tab(page, 'scratch.md, preview')).toBeVisible()

  await editor.press('ControlOrMeta+End')
  await page.keyboard.type('Draft')
  await expect(tab(page, 'scratch.md')).toHaveAccessibleDescription(
    'Unsaved changes',
  )
  await row(page, 'README\\.md').click()
  expect(await strip(page)).toEqual([
    'Welcome',
    'scratch.md',
    'README.md, preview',
  ])
})

test('a double-click on the tab or on its row keeps the tab open', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  await tab(page, 'scratch.md, preview').dblclick()
  await expect(tab(page, 'scratch.md')).toBeVisible()
  await row(page, 'README\\.md').dblclick()
  await expect(tab(page, 'README.md')).toBeVisible()
  await row(page, 'status-bar\\.tsx').click()
  expect(await strip(page)).toEqual([
    'Welcome',
    'scratch.md',
    'README.md',
    'status-bar.tsx, preview',
  ])
})

test('a drag, Move tab left, Keep open and Keep tab open keep the tab open', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  await drag(page, tab(page, 'scratch.md, preview'), tab(page, 'Welcome'))
  expect(await strip(page)).toEqual(['scratch.md', 'Welcome'])

  await row(page, 'README\\.md').click()
  await expect(page.getByRole('textbox', { name: 'README.md' })).toBeFocused()
  await page.keyboard.press('Control+Shift+PageUp')
  expect(await strip(page)).toEqual(['scratch.md', 'README.md', 'Welcome'])

  await row(page, 'status-bar\\.tsx').click()
  await tab(page, 'status-bar.tsx, preview').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Keep open' }).click()
  await expect(tab(page, 'status-bar.tsx')).toBeVisible()
  // The menu of a normal tab has no Keep open.
  await tab(page, 'status-bar.tsx').click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Close', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Keep open' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await row(page, 'merge-notes\\.md').click()
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('keep tab open')
  await page.keyboard.press('Enter')
  await expect(tab(page, 'merge-notes.md')).toBeVisible()
})

test('a switch to another tab keeps the preview tab', async ({ page }) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  await tab(page, 'Welcome').click()
  await tab(page, 'scratch.md, preview').click()
  await row(page, 'README\\.md').click()
  expect(await strip(page)).toEqual(['Welcome', 'README.md, preview'])
})

test('a match of the Search and Quick Open open a preview tab', async ({
  page,
}) => {
  await page.goto(story('search') + '&args=platform:linux')
  await page.getByRole('tab', { name: 'Search' }).click()
  const field = page.getByRole('searchbox', { name: 'Search text' })
  await field.fill('RETRY_DELAY_MS')
  await field.press('Enter')
  const match = page
    .getByRole('tree', { name: 'Results' })
    .getByRole('treeitem', { level: 2 })
    .first()
  await match.click()
  await expect(
    page.locator('.dv-active-group [role="tab"][aria-selected="true"]'),
  ).toHaveAttribute('aria-label', /, preview$/)
  const opened = await strip(page)
  // A double-click on a match keeps its tab open.
  await match.dblclick()
  await expect
    .poll(() => strip(page))
    .toEqual(opened.map((name) => name?.replace(/, preview$/, '')))

  await page.getByRole('tab', { name: 'Explorer' }).click()
  await page.keyboard.press('Control+p')
  await page
    .getByRole('combobox', { name: 'File name or path' })
    .fill('scratch')
  await page.keyboard.press('Enter')
  await expect(tab(page, 'scratch.md, preview')).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('with the setting off a click opens a normal tab, and each preview tab is one', async ({
  page,
}) => {
  await page.goto(story('files'))
  await row(page, 'scratch\\.md').click()
  await expect(tab(page, 'scratch.md, preview')).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Editor' })
    .click()
  const setting = page.getByRole('switch', { name: 'Preview tabs' })
  await expect(setting).toBeChecked()
  await setting.click()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as { keptSettings?: { previewTabs?: boolean } }).keptSettings
            ?.previewTabs,
      ),
    )
    .toBe(false)
  await expect(tab(page, 'scratch.md')).toBeVisible()
  await row(page, 'README\\.md').click()
  await expect(tab(page, 'README.md')).toBeVisible()
  await expect(tab(page, 'scratch.md')).toBeVisible()
})

test('a workspace keeps its preview tab', async ({ page }) => {
  await page.goto(story('workspaces'))
  await expect(tab(page, 'README.md')).toBeVisible()
  await row(page, 'status-bar\\.tsx').click()
  await expect(tab(page, 'status-bar.tsx, preview')).toBeVisible()
  const recent = (name: string) =>
    page
      .getByRole('region', { name: 'Recent' })
      .getByRole('button', { name: new RegExp(`^${name}`) })
  await tab(page, 'Welcome').click()
  await recent('atlas-api').click()
  await expect(tab(page, 'README.md')).toHaveCount(0)
  const kept = await page.evaluate(() =>
    (
      window as {
        savedWorkspaces?: Record<
          string,
          { groups: { tabs: { path?: string; preview?: boolean }[] }[] }
        >
      }
    ).savedWorkspaces?.['~/code/vvorkflow.vvorkflow-workspace']?.groups
      .flatMap((group) => group.tabs)
      .filter((kept) => kept.preview),
  )
  expect(kept?.map((kept) => kept.path)).toEqual([
    'apps/desktop/src/pages/workbench/status-bar.tsx',
  ])
  await tab(page, 'Welcome').click()
  await recent('vvorkflow').click()
  await expect(tab(page, 'status-bar.tsx, preview')).toBeVisible()
})
