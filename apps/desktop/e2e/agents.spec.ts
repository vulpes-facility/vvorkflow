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

test('agent files use the active worktree and reuse an edited file tab', async ({
  page,
}) => {
  const rules = page.getByRole('button', { name: 'AGENTS.md', exact: true })
  await rules.click()
  const editor = page.getByRole('textbox', { name: 'AGENTS.md' })
  await expect(editor).toContainText('# Job queue')
  await editor.press('Meta+a')
  await page.keyboard.insertText('my draft')
  await page.getByRole('button', { name: '.claude/settings.json' }).click()
  await expect(
    page.getByRole('textbox', { name: 'settings.json' }),
  ).toBeVisible()
  await rules.click()
  await expect(editor).toContainText('my draft')
  await expect(page.getByRole('tab', { name: /AGENTS\.md/ })).toHaveCount(1)
  await page.getByRole('button', { name: /Agent files in/ }).click()
  await page.getByRole('option', { name: 'vvorkflow (main)' }).click()
  await expect(rules).toHaveCount(0)
  await expect(editor).toContainText('my draft')
})

test('only the mail button starts the detected Codex profile', async ({
  page,
}) => {
  const start = page.getByRole('button', { name: 'Start Codex with mail' })
  const started = () => page.evaluate(() => window.startedProfiles ?? [])
  await expect(start).toBeVisible()
  await page.getByRole('button', { name: 'Refresh agent paths' }).click()
  expect(await started()).toEqual([])
  await start.click()
  expect(await started()).toEqual(['codex-mail-fixture'])
  await page.getByRole('button', { name: 'Configure Codex' }).click()
  await page.getByLabel('Executable path or command').fill('/custom/codex')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(start).toHaveCount(0)
  expect(await started()).toEqual(['codex-mail-fixture'])
})

test('user instructions are read-only and separate from the project', async ({
  page,
}) => {
  const file = page.getByRole('button', {
    name: '~/.codex/AGENTS.md',
    exact: true,
  })
  await file.click()
  const dialog = page.getByRole('dialog', { name: '~/.codex/AGENTS.md' })
  await expect(dialog).toContainText(
    '# User instructions for ~/.codex/AGENTS.md',
  )
  await expect(dialog).toContainText('read-only')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('tab', { name: /AGENTS\.md/ })).toHaveCount(0)
  await page.getByRole('button', { name: /Agent files in/ }).click()
  await page.getByRole('option', { name: 'vvorkflow (main)' }).click()
  await expect(file).toBeVisible()
})

test('only a plugin action starts its dedicated installation terminal', async ({
  page,
}) => {
  const started = () => page.evaluate(() => window.startedProfiles ?? [])
  const update = page.getByRole('button', {
    name: 'Switch Codex mail plugin to vulpes in a new terminal',
  })
  await expect(update).toBeHidden()
  await page.getByText('Mail plugin', { exact: true }).click()
  await expect(update).toHaveText('Switch to vulpes')
  await expect(page.getByText('Minimum 1.2.1')).toBeVisible()
  await expect(page.getByText('vvorkflow marketplace')).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Update Antigravity/ }),
  ).toHaveCount(0)
  expect(await started()).toEqual([])
  await update.click()
  expect(await started()).toEqual(['vvorkflow/plugin/codex'])
  await page
    .getByRole('button', { name: /Install Claude Code mail plugin/ })
    .click()
  expect(await started()).toEqual([
    'vvorkflow/plugin/codex',
    'vvorkflow/plugin/claude',
  ])
  await page.getByRole('button', { name: 'Configure Codex' }).click()
  await page.getByLabel('Executable path or command').fill('/custom/codex')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(update).toHaveCount(0)
})
