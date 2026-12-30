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
})
