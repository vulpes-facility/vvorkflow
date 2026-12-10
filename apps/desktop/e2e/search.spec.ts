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
