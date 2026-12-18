import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { tabToControl } from './keyboard.js'

declare global {
  interface Window {
    usageReads?: string[]
  }
}

async function configureCodex(page: Page) {
  await page.getByRole('button', { name: 'Open harness settings' }).click()
  const codex = page.getByRole('group', { name: 'Codex', exact: true })
  await codex.getByLabel('Path', { exact: true }).fill('/custom/codex')
  await codex.getByRole('button', { name: 'Save', exact: true }).click()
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
  const configure = page.getByRole('button', { name: 'Open harness settings' })
  const form = page.getByRole('group', { name: 'Antigravity', exact: true })
  const program = form.getByLabel('Path', { exact: true })
  const args = form.getByLabel('Arguments', { exact: true })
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
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await program.fill('/custom path/agy')
  await args.fill('--agent "custom agent"')
  const search = page.getByLabel('Search settings')
  await search.fill('codex')
  await expect(form).toBeHidden()
  await expect(
    page.getByRole('group', { name: 'Codex', exact: true }),
  ).toBeVisible()
  await search.clear()
  await expect(program).toHaveValue('/custom path/agy')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('/custom path/agy')).toBeVisible()
  await page.getByRole('tab', { name: 'Explorer' }).click()
  await page.getByRole('tab', { name: 'Agents' }).click()
  await configure.click()
  await expect(search).toBeFocused()
  await expect(args).toHaveValue('--agent "custom agent"')
  await program.fill('discard')
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('tab', { name: 'Settings', exact: true }),
  ).toHaveCount(1)
  await expect(program).toHaveValue('/custom path/agy')
  await form.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(page.getByText('Not found', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: /terminal/i })).toHaveCount(0)
})

test('Start combines the executable with a single line of shell arguments only on click', async ({
  page,
}) => {
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  await page.getByRole('button', { name: 'Open harness settings' }).click()
  const form = page.getByRole('group', { name: 'Claude Code', exact: true })
  const args = form.getByLabel('Arguments', { exact: true })
  await expect(args).toHaveJSProperty('tagName', 'INPUT')
  await args.fill('--model sonnet --name "review team"')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const start = page.getByRole('button', {
    name: 'Start Claude Code',
    exact: true,
  })
  expect(await commands()).toEqual([])
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  await expect(
    page.getByRole('region', { name: 'Claude Code usage' }),
  ).toContainText('76.5% left')
  await start.click()
  expect(await commands()).toEqual([
    '/usr/local/bin/claude --model sonnet --name "review team"',
  ])
  await form.getByLabel('Path', { exact: true }).fill('/custom path/claude')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await start.click()
  expect(await commands()).toEqual([
    '/usr/local/bin/claude --model sonnet --name "review team"',
    `'/custom path/claude' --model sonnet --name "review team"`,
  ])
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

test('Start gives Codex the Kitty hint without a daemon flag or custom profile', async ({
  page,
}) => {
  const start = page.getByRole('button', { name: 'Start Codex', exact: true })
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  await expect(start).toBeVisible()
  await page.getByRole('button', { name: 'Refresh agent paths' }).click()
  expect(await commands()).toEqual([])
  await start.click()
  expect(await commands()).toEqual([
    'env KITTY_WINDOW_ID=0 /Users/dev/.local/bin/codex',
  ])
  await configureCodex(page)
  await start.click()
  expect(await commands()).toEqual([
    'env KITTY_WINDOW_ID=0 /Users/dev/.local/bin/codex',
    'env KITTY_WINDOW_ID=0 /custom/codex',
  ])
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
})

test('user instructions reuse a read-only editor tab and leave the project draft alone', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'AGENTS.md', exact: true }).click()
  const project = page.getByRole('textbox', { name: 'AGENTS.md', exact: true })
  await project.press('Meta+a')
  await page.keyboard.insertText('my draft')
  const file = page.getByRole('button', {
    name: '~/.codex/AGENTS.md',
    exact: true,
  })
  await file.click()
  const tab = page.getByRole('tab', { name: 'AGENTS.md (read-only)' })
  const editor = page.getByRole('textbox', { name: '~/.codex/AGENTS.md' })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveAttribute('aria-readonly', 'true')
  await editor.press('Meta+a')
  await page.keyboard.type('ignored')
  await editor.press('Meta+s')
  await expect(editor).toHaveText('# User instructions for ~/.codex/AGENTS.md')
  await editor.press('Meta+f')
  await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Show replace' })).toHaveCount(
    0,
  )
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: 'AGENTS.md', exact: true }).click()
  await expect(project).toHaveText('my draft')
  await file.click()
  await expect(tab).toHaveCount(1)
  await expect(editor).toBeFocused()
  await editor.press('Meta+w')
  await expect(tab).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(project).toHaveText('my draft')
  await page.getByRole('button', { name: /Agent files in/ }).click()
  await page.getByRole('option', { name: 'vvorkflow (main)' }).click()
  await expect(file).toBeVisible()
})

test('agent sections open by default and restore each choice after reload', async ({
  page,
}) => {
  const codex = page.getByRole('button', { name: 'Codex', exact: true })
  const claude = page.getByRole('region', { name: 'Claude Code usage' })
  const first = page.getByRole('button', { name: 'Mail plugin', exact: true })
  const plugin = page.getByRole('button', {
    name: 'Install mail plugin for Claude Code',
  })
  const path = page.getByText('/Users/dev/.local/bin/codex')
  const details = claude.getByText(/usage claude/)
  await expect(path).toBeVisible()
  await expect(details).toBeHidden()
  await claude.getByRole('button', { name: 'Usage unavailable' }).click()
  await expect(details).toBeVisible()
  await expect(plugin).toBeVisible()
  await first.click()
  await claude.getByRole('button', { name: 'Usage unavailable' }).press('Space')
  await codex.click()
  await expect(plugin).toBeHidden()
  await expect(path).toBeHidden()
  await expect(details).toBeHidden()
  await page.getByRole('tab', { name: 'Explorer' }).click()
  await page.getByRole('tab', { name: 'Agents' }).click()
  await expect(first).toBeVisible()
  await expect(plugin).toBeHidden()
  await expect(path).toBeHidden()
  await expect(details).toBeHidden()
  await first.press('Enter')
  await expect(plugin).toBeVisible()
  await page.reload()
  await page.getByRole('tab', { name: 'Agents' }).click()
  await expect(plugin).toBeVisible()
  await expect(claude).toBeVisible()
  await expect(path).toBeHidden()
  await expect(details).toBeHidden()
  await codex.click()
  await expect(path).toBeVisible()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('only bundled commands run in a new terminal', async ({ page }) => {
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  const install = page.getByRole('button', {
    name: 'Install mail plugin for Claude Code',
  })
  const uninstall = page.getByRole('button', {
    name: 'Uninstall mail plugin for Codex',
  })
  await expect(
    page.getByRole('button', { name: /mail plugin for/ }),
  ).toHaveCount(3)
  await expect(install).toHaveText('Install')
  await expect(uninstall).toHaveText('Uninstall')
  await expect(page.getByText('1.2.1', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Uninstall mail plugin for Antigravity' }),
  ).toBeDisabled()
  expect(await commands()).toEqual([])
  await install.click()
  await uninstall.click()
  expect(await commands()).toEqual([
    'vv plugin install claude',
    'vv plugin uninstall codex',
  ])
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
  await configureCodex(page)
  await expect(page.getByText('/custom/codex')).toBeVisible()
  await expect(uninstall).toBeDisabled()
  await expect(install).toBeEnabled()
  expect(await commands()).toHaveLength(2)
})

test('legacy uninstall and new installs use the bundled CLI', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-plugins&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  await page
    .getByRole('button', { name: 'Uninstall mail plugin for Claude Code' })
    .click()
  await page
    .getByRole('button', { name: 'Install mail plugin for Codex', exact: true })
    .click()
  await page
    .getByRole('button', {
      name: 'Install mail plugin for Antigravity',
      exact: true,
    })
    .click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin uninstall claude',
    'vv plugin install codex',
    'vv plugin install agy',
  ])
  // The CLI changed its registration while the shell remained open.
  await expect(
    page.getByRole('button', { name: 'Uninstall mail plugin for Codex' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', {
      name: 'Install mail plugin for Codex',
      exact: true,
    }),
  ).toHaveCount(0)
  expect(await page.evaluate(() => window.terminalInput)).toHaveLength(3)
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
  const short = codex.getByRole('meter', { name: '5h' })
  await expect(short).toHaveAttribute('aria-valuenow', '62')
  await expect(codex.getByRole('meter', { name: 'Weekly' })).toHaveAttribute(
    'aria-valuetext',
    '88% left',
  )
  await expect(codex.locator('time').first()).toBeHidden()
  await expect(codex.getByText(/Lifetime tokens/)).toBeHidden()
  await codex.getByRole('button', { name: 'Usage details' }).click()
  await expect(codex.locator('time')).toHaveCount(2)
  await expect(codex.locator('time').first()).toHaveAttribute('datetime', /Z$/)
  await expect(codex.getByText(/Lifetime tokens/)).toBeVisible()
  await expect(claude).toContainText('Usage unavailable')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await claude.getByRole('button', { name: 'Usage unavailable' }).click()
  await expect(claude.getByText(/vv usage claude/)).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('example-status-line', { detail: 'waiting' }),
    ),
  )
  await expect(claude).toContainText('Waiting for limits')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await expect(claude.getByText('/usage', { exact: true })).toBeVisible()
  await expect(claude.getByText(/vv usage claude/)).toBeHidden()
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
  await expect(codex).toContainText('Usage details')
  expect(await reads()).toEqual(['claude', 'claude', 'codex', 'codex'])
  const refresh = page.getByRole('button', { name: 'Refresh Codex usage' })
  const start = page.getByRole('button', { name: 'Start Codex' })
  await expect(refresh).toBeVisible()
  await expect(start).toBeVisible()
  expect((await refresh.boundingBox())?.y).toBe((await start.boundingBox())?.y)
  await refresh.click()
  expect(await reads()).toEqual(['claude', 'claude', 'codex', 'codex', 'codex'])
  const foldout = page.getByRole('button', { name: 'Codex', exact: true })
  await foldout.click()
  await expect(codex).toBeHidden()
  await refresh.click()
  await expect(codex).toBeHidden()
  await foldout.click()
  await expect(codex.getByRole('meter', { name: '5h' })).toBeVisible()
  expect((await reads()).filter((agent) => agent === 'codex')).toHaveLength(4)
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
  await expect(
    quotas.getByRole('meter', { name: 'Claude and GPT models Weekly' }),
  ).toHaveAttribute('aria-valuenow', '0')
  await quotas.getByRole('button', { name: /Stale/ }).click()
  await expect(quotas.locator('time')).toHaveCount(2)
  await page
    .getByRole('button', { name: 'Uninstall mail plugin for Antigravity' })
    .click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin uninstall agy',
  ])
  const sidebar = page.locator('[data-region="side-bar"]')
  expect(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
})

test('an incompatible plugin cannot launch an installer or block removal', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-incompatible&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  const install = page.getByRole('button', {
    name: 'Install mail plugin for Antigravity',
  })
  const header = page.getByRole('button', { name: 'Mail plugin', exact: true })
  const warning = page.getByRole('button', {
    name: 'Antigravity mail plugin warning',
  })
  const message =
    'Mail plugin 1.7.1 requires engine 0.15.0 or later. Update vvorkflow (current engine 0.14.0).'
  const tooltip = page.locator('[data-slot="tooltip-content"]')
  await expect(warning).toHaveCount(0)
  await install.click()
  await expect(warning).toBeVisible()
  await expect(tooltip).toBeHidden()
  await expect(
    page.locator('[data-region="side-bar"]').getByRole('alert'),
  ).toHaveText(message)
  await expect(install.locator('..')).not.toContainText(message)
  await warning.hover()
  await expect(tooltip).toHaveText(message)
  await header.click()
  await expect(install).toBeHidden()
  await header.focus()
  await tabToControl(page)
  await expect(warning).toBeFocused()
  await expect(tooltip).toHaveText(message)
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
  await header.click()
  await expect(install).toBeEnabled()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
  await page
    .getByRole('button', { name: 'Uninstall mail plugin for Claude Code' })
    .click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin uninstall claude',
  ])
})

test('switch to the IDE version keeps removal available and launches only the bundled CLI', async ({
  page,
}) => {
  const switchSource = page.getByRole('button', {
    name: 'Use 1.8.0 for Codex',
  })
  await expect(switchSource).toBeEnabled()
  await switchSource.click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin install codex',
  ])
  await expect(
    page.getByRole('button', { name: 'Uninstall mail plugin for Codex' }),
  ).toBeEnabled()
})
