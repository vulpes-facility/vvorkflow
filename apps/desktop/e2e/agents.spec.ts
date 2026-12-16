import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

declare global {
  interface Window {
    usageReads?: string[]
  }
}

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

test('one installer terminal offers only eligible default agents', async ({
  page,
}) => {
  const started = () => page.evaluate(() => window.startedProfiles ?? [])
  const install = page.getByRole('button', {
    name: 'Install mail plugin in a new terminal',
  })
  await expect(install).toHaveText('Install')
  await page.getByText('Mail plugin', { exact: true }).click()
  await expect(page.getByText('Minimum 1.2.1')).toBeVisible()
  await expect(page.getByText('Not installed', { exact: true })).toHaveCount(2)
  await expect(
    page.getByText(/Switch to vulpes|vvorkflow marketplace/),
  ).toHaveCount(0)
  await expect(page.getByRole('button', { name: /mail plugin/i })).toHaveCount(
    1,
  )
  expect(await started()).toEqual([])
  await install.click()
  expect(await started()).toEqual(['vvorkflow/plugin/setup/claude,codex'])
  await page.getByRole('button', { name: 'Configure Codex' }).click()
  await page.getByLabel('Executable path or command').fill('/custom/codex')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('/custom/codex')).toBeVisible()
  await install.click()
  expect(await started()).toEqual([
    'vvorkflow/plugin/setup/claude,codex',
    'vvorkflow/plugin/setup/claude',
  ])
  await page.getByRole('button', { name: 'Configure Claude Code' }).click()
  await page.getByLabel('Executable path or command').fill('/custom/claude')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(install).toBeDisabled()
  expect(await started()).toHaveLength(2)
})

test('limits show local resets and accept a Claude status event without launching an agent', async ({
  page,
}) => {
  const codex = page.getByRole('region', { name: 'Codex usage', exact: true })
  const claude = page.getByRole('region', {
    name: 'Claude Code usage',
    exact: true,
  })
  await expect(codex).toContainText('62% left')
  await expect(codex).toContainText('88% left')
  await expect(codex.locator('time')).toHaveCount(2)
  await expect(codex.locator('time').first()).toHaveAttribute('datetime', /Z$/)
  await codex.locator('summary').click()
  await expect(codex.getByText(/Lifetime tokens/)).toBeVisible()
  await expect(claude).toContainText('Usage unavailable')
  await claude.locator('summary').click()
  await expect(claude.getByText(/usage claude/)).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  await expect(claude).toContainText('76.5% left')
  await expect(claude).toContainText('Session cost')
  await expect(claude).not.toContainText('Usage unavailable')
  await page
    .getByRole('button', { name: 'Refresh agent paths and usage' })
    .click()
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
})

test('usage survives view changes, expires on demand and refreshes one agent at a time', async ({
  page,
}) => {
  const agents = page.getByRole('tab', { name: 'Agents' })
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  const codex = page.getByRole('region', { name: 'Codex usage' })
  const claude = page.getByRole('region', { name: 'Claude Code usage' })
  const reads = () => page.evaluate(() => [...(window.usageReads ?? [])].sort())
  await expect(codex).toContainText('62% left')
  await expect(claude).toContainText('Usage unavailable')
  await page.clock.install()
  await explorer.click()
  await page.clock.fastForward(10 * 60_000)
  await agents.click()
  await expect(codex).toContainText('62% left')
  expect(await reads()).toEqual(['claude', 'codex'])
  await explorer.click()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  expect(await reads()).toEqual(['claude', 'claude', 'codex'])
  await page.clock.fastForward(6 * 60_000)
  expect(await reads()).toEqual(['claude', 'claude', 'codex'])
  await agents.click()
  await expect(claude).toContainText('76.5% left')
  await expect(codex).toContainText('Updated')
  expect(await reads()).toEqual(['claude', 'claude', 'codex', 'codex'])
  await codex.getByRole('button', { name: 'Refresh Codex usage' }).click()
  expect(await reads()).toEqual(['claude', 'claude', 'codex', 'codex', 'codex'])
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
})

test('a stale Antigravity balance retains model groups and a real zero', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-usage&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  const quotas = page.getByRole('region', { name: 'Antigravity usage' })
  await expect(quotas).toContainText('Stale')
  await expect(quotas.getByText('Gemini Models')).toHaveCount(1)
  await expect(quotas.getByText('0% left', { exact: true })).toBeVisible()
  await expect(quotas).not.toContainText('Usage unavailable')
  await expect(quotas.locator('time')).toHaveCount(2)
  const sidebar = page.locator('[data-region="side-bar"]')
  expect(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
})
