import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
})
test('agent paths can be configured and reset without starting a terminal', async ({
  page,
}) => {
  const configure = page.getByRole('button', { name: 'Configure Antigravity' })
  const program = page.getByLabel('Executable path or command')
  const args = page.getByLabel('Start arguments')
  await expect(page.getByText('Not found', { exact: true })).toBeVisible()
  await expect(page.getByText('/Users/dev/.local/bin/codex')).toBeVisible()
  await expect(
    (
      await new AxeBuilder({ page })
        .include('[data-region="side-bar"]')
        .analyze()
    ).violations,
  ).toEqual([])
  await configure.click()
  await program.fill('/custom path/agy')
  await args.fill('--agent\ncustom agent')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('/custom path/agy')).toBeVisible()
  await page.getByRole('tab', { name: 'Explorer' }).click()
  await page.getByRole('tab', { name: 'Agents' }).click()
  await configure.click()
  await expect(args).toHaveValue('--agent\ncustom agent')
  await program.fill('discard')
  await page.keyboard.press('Escape')
  await configure.click()
  await expect(program).toHaveValue('/custom path/agy')
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page.getByText('Not found', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: /terminal/i })).toHaveCount(0)
})
