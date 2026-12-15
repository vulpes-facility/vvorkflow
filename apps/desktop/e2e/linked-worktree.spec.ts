import { expect, test } from '@playwright/test'

test('an external checkout only opens after confirmation', async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--linked-worktree&viewMode=story&globals=a11y.manual:!true',
  )
  const picker = page.getByRole('button', { name: /Open linked worktree/ })
  const row = page.getByRole('treeitem', { name: /review/ })
  await expect(picker).toBeVisible()
  for (const action of ['Cancel', 'Open worktree']) {
    await expect(row).toHaveCount(0)
    await picker.click()
    await page.getByRole('option', { name: '/outside/review' }).click()
    const dialog = page.getByRole('dialog', { name: 'Open linked worktree?' })
    await expect(dialog).toContainText('/outside/review')
    await dialog.getByRole('button', { name: action, exact: true }).click()
    await expect(dialog).toBeHidden()
  }
  await expect(row).toBeVisible()
  await expect(picker).toHaveCount(0)
})

test('the local worktree folder can be selected and reset', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--linked-worktree&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Source Control' })
    .click()
  const group = page.getByRole('group', { name: 'Git worktrees' })
  await group.getByRole('button', { name: 'Choose folder…' }).click()
  await expect(group).toContainText('/code/linked')
  await group.getByRole('button', { name: 'Reset' }).click()
  await expect(group).toContainText('.worktrees in the projects root')
})
