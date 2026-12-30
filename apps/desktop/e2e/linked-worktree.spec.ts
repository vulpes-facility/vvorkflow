import { expect, test } from '@playwright/test'

test('an external checkout appears collapsed beside the current one', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--linked-worktree&viewMode=story&globals=a11y.manual:!true',
  )
  const row = page.getByRole('treeitem', { name: /review/ })
  await expect(row).toBeVisible()
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('treeitem', { name: /main/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(
    page.getByRole('button', { name: /Open linked worktree/ }),
  ).toHaveCount(0)
  await row.focus()
  await page.keyboard.press('ArrowRight')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(
    page.getByRole('treeitem', { name: /^notes\.txt/ }),
  ).toBeVisible()
})

test('Quick Open and text search answer with a watch that never finishes', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--linked-worktree&viewMode=story&globals=a11y.manual:!true&args=platform:linux',
  )
  await page.getByRole('treeitem', { name: /review/ }).focus()
  await page.keyboard.press('Control+p')
  const field = page.getByRole('combobox', { name: 'File name or path' })
  await field.fill('notes')
  await expect(page.getByRole('option', { name: /^notes\.txt/ })).toBeVisible()
  await field.press('Escape')
  await page.getByRole('tab', { name: 'Search' }).click()
  const query = page.getByRole('searchbox', { name: 'Search text' })
  await query.fill('RETRY_DELAY_MS')
  await query.press('Enter')
  const results = page.getByRole('tree', { name: 'Results' })
  await expect(results.getByRole('treeitem').first()).toContainText('notes.txt')
})
