import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The Search view (docs/architecture.md, "Tools", "Search").
const story =
  '/iframe.html?id=screens-workbench--search&viewMode=story&globals=a11y.manual:!true'

async function searchFor(page: Page, text: string) {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Search' }).click()
  const field = page.getByRole('searchbox', { name: 'Search text' })
  await field.fill(text)
  await field.press('Enter')
  return field
}

test('the Search view finds a text, and a match opens its file with the match selected', async ({
  page,
}) => {
  await searchFor(page, 'RETRY_DELAY_MS')
  const status = page.getByRole('status').filter({ hasText: /results? in/ })
  await expect(status).toHaveText(/^\d+ results? in \d+ files?\.$/)
  const results = page.getByRole('tree', { name: 'Results' })
  const items = results.getByRole('treeitem')
  await expect(items.first()).toHaveAttribute('aria-level', '1')

  const panel = page.getByRole('tabpanel', { name: 'Search' })
  const axe = await new AxeBuilder({ page })
    .include('[data-region="side-bar"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(axe.violations.map(({ id }) => id)).toEqual([])
  await expect(panel).toBeVisible()

  // One tab stop: the arrow keys move to the first match, and Enter opens it.
  await items.first().focus()
  await page.keyboard.press('ArrowDown')
  const match = items.nth(1)
  await expect(match).toBeFocused()
  await expect(match).toHaveAttribute('aria-level', '2')
  const path = await items.first().textContent()
  await page.keyboard.press('Enter')
  const editor = page.locator('.cm-content[contenteditable="true"]').first()
  await expect(editor).toBeFocused()
  await expect
    .poll(() => page.evaluate(() => document.getSelection()?.toString()))
    .toBe('RETRY_DELAY_MS')
  expect(path).toBeTruthy()

  // The Left key goes from a match back to its file, and closes the file.
  await match.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(items.first()).toHaveAttribute('aria-expanded', 'false')
})

test('a match that the Search view opens in the drawer of a narrow window closes the drawer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await searchFor(page, 'RETRY_DELAY_MS')
  const items = page
    .getByRole('tree', { name: 'Results' })
    .getByRole('treeitem')
  await items.nth(1).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tabpanel', { name: 'Search' })).toBeHidden()
  await expect(
    page.locator('.cm-content[contenteditable="true"]').first(),
  ).toBeFocused()
})

// The engine stops at 2,000 matches. A list that long renders only the rows
// near the scroll area, so that a search draws in one frame, and each row
// still tells its place in the tree (docs/architecture/tools.md, "Search").
test('a long result list renders only the rows near the scroll area, and the keyboard reaches each row', async ({
  page,
}) => {
  await searchFor(page, 'e')
  const panel = page.getByRole('tabpanel', { name: 'Search' })
  await expect(panel.getByRole('status')).toHaveText(
    '1944 results in 19 files.',
  )
  const items = panel
    .getByRole('tree', { name: 'Results' })
    .getByRole('treeitem')
  const first = items.first()
  await expect(first).toBeVisible()
  expect(await items.count()).toBeLessThan(200)
  await expect(first).toHaveAttribute('aria-posinset', '1')
  await expect(first).toHaveAttribute('aria-setsize', '19')

  // End goes to the last match, which tells its place in its file.
  await first.focus()
  await page.keyboard.press('End')
  const last = page.locator(':focus')
  await expect(last).toHaveAttribute('aria-level', '2')
  const size = await last.getAttribute('aria-setsize')
  await expect(last).toHaveAttribute('aria-posinset', size!)
  await expect(last).toBeInViewport()
  expect(await items.count()).toBeLessThan(200)

  // Home goes back to the first file.
  await page.keyboard.press('Home')
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport()
})

test('a query that is not a valid expression tells why, and no result is no result', async ({
  page,
}) => {
  const field = await searchFor(page, 'no such text anywhere')
  await expect(
    page.getByRole('status').filter({ hasText: 'No results.' }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Use regular expression' }).click()
  await field.fill('(')
  await field.press('Enter')
  const panel = page.getByRole('tabpanel', { name: 'Search' })
  await expect(panel.getByRole('alert')).toContainText(
    'The query is not a valid expression',
  )
  await expect(field).toHaveAttribute('aria-invalid', 'true')
})

test('the scope palette filters worktrees without starting a search', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Search' }).click()
  const panel = page.getByRole('tabpanel', { name: 'Search' })
  const field = panel.getByRole('searchbox', { name: 'Search text' })
  await field.fill('Job queue')
  await panel.getByRole('button', { name: 'Filters' }).click()
  const scope = panel.getByRole('button', { name: /Search in/ })
  await scope.press('Enter')
  const filter = page.getByRole('combobox', { name: 'Search in' })
  await filter.fill('terminal-tabs')
  await filter.press('Enter')
  await expect(scope).toHaveText('~/code/vvorkflow.terminal-tabs')
  await expect(scope).toBeFocused()
  await panel.getByRole('button', { name: /Filters/ }).click()
  await expect(panel.getByRole('button', { name: /Filters/ })).toHaveText(
    /Filters\s*1/,
  )
  await expect(panel.getByRole('treeitem')).toHaveCount(0)
  await field.press('Enter')
  await expect(panel.getByRole('treeitem').first()).toBeVisible()
})

test('filters scope Replace All, which needs confirmation and skips changed files', async ({
  page,
}) => {
  const field = await searchFor(page, 'Job queue')
  const panel = page.getByRole('tabpanel', { name: 'Search' })
  await panel.getByRole('button', { name: 'Filters' }).click()
  await panel.getByLabel('Files to include').fill('scratch.md')
  const exclude = panel.getByLabel('Files to exclude')
  await exclude.fill('*.md')
  await exclude.press('Enter')
  await expect(panel.getByText('No results.')).toBeVisible()
  await exclude.clear()
  await field.press('Enter')
  await expect(panel.getByRole('treeitem', { level: 1 })).toHaveCount(1)
  await panel.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(panel.getByLabel('Replace with')).toBeFocused()
  await page.keyboard.insertText('New title')
  const request = panel.getByRole('button', { name: 'Replace All…' })
  await request.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Cancel').click()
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
  await expect.poll(disk).toContain('Job queue')
  await request.click()
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Job queue changed'),
  )
  await dialog.getByRole('button', { name: 'Replace All' }).click()
  await expect(panel.getByText(/Skipped 1/)).toBeVisible()
  const report = panel.getByRole('status').filter({ hasText: 'Skipped 1' })
  await expect(report.getByText('scratch.md', { exact: true })).toBeVisible()
  await expect(report).not.toContainText('\u00b7')
  await expect.poll(disk).toBe('Job queue changed')
  await request.click()
  await dialog.getByRole('button', { name: 'Replace All' }).click()
  await expect.poll(disk).toBe('New title changed')
})
