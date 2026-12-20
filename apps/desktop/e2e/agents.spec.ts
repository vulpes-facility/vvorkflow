import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { tabToControl } from './keyboard.js'

declare global {
  interface Window {
    usageReads?: string[]
    startedIn?: (string | null)[]
  }
}

async function plugins(page: Page) {
  await page
    .getByRole('button', { name: 'Settings > Plugins', exact: true })
    .click()
  await expect(
    page.getByRole('button', { name: 'Refresh plugins' }),
  ).toBeVisible()
}

async function harnesses(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Search settings')).toBeVisible()
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
}

async function configureCodex(page: Page) {
  await harnesses(page)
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
  await expect(
    page.getByRole('button', { name: 'Open agent settings' }),
  ).toHaveCount(0)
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
  await harnesses(page)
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
  // The Settings tab that is open already gives its content the focus.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(
    page
      .getByRole('tabpanel', { name: 'Settings', exact: true })
      .getByRole('region', { name: 'Settings', exact: true }),
  ).toBeFocused()
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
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
  // A file tab of the current worktree makes it the viewed worktree.
  await page.getByRole('button', { name: 'AGENTS.md', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'AGENTS.md' })).toBeVisible()
  await harnesses(page)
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
  // The terminal starts in the worktree that the user views.
  expect(await page.evaluate(() => window.startedIn)).toEqual([
    '~/code/vvorkflow.terminal-tabs',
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
  await expect(start).toHaveCount(0)
  await page.getByRole('button', { name: 'Refresh agent paths' }).click()
  await harnesses(page)
  await expect(start).toBeVisible()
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
  const path = page.getByText('/Users/dev/.local/bin/codex')
  await expect(path).toBeVisible()
  await expect(claude.getByText(/No status line report/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: /^Start |Pager for/ }),
  ).toHaveCount(0)
  await claude.getByRole('button', { name: 'Usage unavailable' }).press('Space')
  await codex.click()
  await expect(path).toBeHidden()
  await page.reload()
  await page.getByRole('tab', { name: 'Agents' }).click()
  await expect(claude).toBeVisible()
  await expect(claude.getByText(/No status line report/)).toBeHidden()
  await expect(path).toBeHidden()
  await codex.click()
  await expect(path).toBeVisible()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('plugin notices work with hover and focus and status line changes need consent', async ({
  page,
}) => {
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const tip = page.locator('[data-slot="tooltip-content"][data-open]')
  await expect(settings.locator('[data-plugin-notice]')).toHaveCount(1)
  await settings.hover()
  await expect(tip).toContainText('Pager update needed')
  await page.mouse.move(800, 400)
  await page.keyboard.press('Tab')
  await settings.focus()
  await expect(tip).toContainText('Pager update needed')
  await plugins(page)
  const update = page.getByRole('button', { name: 'Codex Pager update needed' })
  await update.hover()
  await expect(tip).toContainText('Installed 1.2.1')
  await page.mouse.move(800, 400)
  await page.keyboard.press('Tab')
  await update.focus()
  await expect(tip).toContainText('IDE Pager 1.8.1')
  const enable = page.getByRole('button', { name: 'Enable status line' })
  await enable.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('usage claude')
  // The same dialog as the other confirmations in Settings.
  await expect(dialog.getByRole('button')).toHaveText(['Cancel', 'Enable'])
  await page.keyboard.press('Escape')
  await expect(enable).toBeFocused()
  await enable.click()
  await dialog.getByRole('button', { name: 'Enable', exact: true }).click()
  await page.getByRole('button', { name: 'Remove status line' }).click()
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(enable).toBeVisible()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('an existing Claude status line stays in place and reports show up live', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-custom-line&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  await plugins(page)
  await expect(page.getByText(/usage claude --passthrough/)).toBeVisible()
  await expect(
    page.getByRole('button', { name: /^(Enable|Remove) status line/ }),
  ).toHaveCount(0)
  await expect(page.getByText('No report received')).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  await expect(page.getByText(/^Last report/)).toBeVisible()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('only bundled commands run in a new terminal', async ({ page }) => {
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  await plugins(page)
  const install = page.getByRole('button', {
    name: 'Install Pager for Claude Code',
  })
  const uninstall = page.getByRole('button', {
    name: 'Uninstall Pager for Codex',
  })
  await expect(page.getByRole('button', { name: /Pager for/ })).toHaveCount(3)
  await expect(install).toHaveText('Install')
  await expect(uninstall).toHaveText('Uninstall')
  await expect(page.getByText('1.2.1', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Uninstall Pager for Antigravity' }),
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
  await plugins(page)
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
  await plugins(page)
  // An install under the old name shows only as an update.
  await expect(
    page.getByRole('button', { name: 'Claude Code Pager update needed' }),
  ).toBeVisible()
  await expect(page.getByText('1.1.0', { exact: true })).toBeVisible()
  await page
    .getByRole('button', { name: 'Uninstall Pager for Claude Code' })
    .click()
  await page
    .getByRole('button', { name: 'Install Pager for Codex', exact: true })
    .click()
  await page
    .getByRole('button', {
      name: 'Install Pager for Antigravity',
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
    page.getByRole('button', { name: 'Uninstall Pager for Codex' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', {
      name: 'Install Pager for Codex',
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
  await expect(codex.locator('time').first()).toBeVisible()
  await expect(codex).toContainText('Codex app server')
  await expect(codex.locator('time')).toHaveCount(2)
  await expect(codex.locator('time').first()).toHaveAttribute('datetime', /Z$/)
  await expect(codex.getByText(/Lifetime tokens/)).toBeVisible()
  await expect(claude).toContainText('Usage unavailable')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await expect(claude.getByText(/Open Plugins settings/)).toBeVisible()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('example-status-line', { detail: 'waiting' }),
    ),
  )
  await expect(claude).toContainText('Waiting for limits')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await expect(claude.getByText('/usage', { exact: true })).toBeVisible()
  await expect(claude.getByText(/Open Plugins settings/)).toBeHidden()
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
  await expect(start).toHaveCount(0)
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
  await plugins(page)
  await expect(quotas.locator('time')).toHaveCount(2)
  await page
    .getByRole('button', { name: 'Uninstall Pager for Antigravity' })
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
  await plugins(page)
  const install = page.getByRole('button', {
    name: 'Install Pager for Antigravity',
  })
  const header = page.getByRole('button', { name: 'Pager', exact: true })
  const warning = page.getByRole('button', {
    name: 'Antigravity Pager warning',
  })
  const message =
    'Pager 1.7.1 requires engine 0.15.0 or later. Update vvorkflow (current engine 0.14.0).'
  const tooltip = page.locator('[data-slot="tooltip-content"]')
  await expect(warning).toHaveCount(0)
  await install.click()
  await expect(warning).toBeVisible()
  await expect(tooltip).toBeHidden()
  await expect(
    page.getByRole('group', { name: 'Pager settings' }).getByRole('alert'),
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
    .getByRole('button', { name: 'Uninstall Pager for Claude Code' })
    .click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin uninstall claude',
  ])
})

test('switch to the IDE version keeps removal available and launches only the bundled CLI', async ({
  page,
}) => {
  await plugins(page)
  const switchSource = page.getByRole('button', {
    name: 'Use 1.8.1 for Codex',
  })
  await expect(switchSource).toBeEnabled()
  await switchSource.click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    'vv plugin install codex',
  ])
  await expect(
    page.getByRole('button', { name: 'Uninstall Pager for Codex' }),
  ).toBeEnabled()
})

test('Pager keeps the Codex approval notice until hooks/list confirms approval', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Agents' }).click()
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const dot = settings.locator('[data-plugin-notice]')
  const tip = page.locator('[data-slot="tooltip-content"][data-open]')
  await expect(dot).toHaveCount(1)
  await settings.hover()
  await expect(tip).toContainText('/hooks in Codex')
  await page.mouse.move(800, 400)
  await page.keyboard.press('Tab')
  await settings.focus()
  await expect(tip).toContainText('six vpager hooks')
  await plugins(page)
  const icon = page.getByRole('button', { name: 'Codex Pager status' })
  await icon.hover()
  await expect(tip).toContainText('/hooks in Codex')
  await page.mouse.move(800, 400)
  await page.keyboard.press('Tab')
  await icon.focus()
  await expect(tip).toContainText('six vpager hooks')
  await page.evaluate(() =>
    document.documentElement.setAttribute('data-approved', ''),
  )
  await page.getByRole('button', { name: 'Refresh plugins' }).click()
  await expect(icon).toHaveCount(0)
  await expect(dot).toHaveCount(0)
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('Pager restart notices list only sessions from before a change in every window', async ({
  page,
  context,
}) => {
  const story =
    '/iframe.html?id=screens-workbench--agents-pager-restart&viewMode=story&globals=a11y.manual:!true'
  const other = await context.newPage()
  const views = [page, other]
  // Both windows read the same engine, so give them the same state.
  const engine = (values: { runs?: string; pager?: string }) =>
    Promise.all(
      views.map((view) =>
        view.evaluate((values) => {
          Object.assign(document.documentElement.dataset, values)
          window.dispatchEvent(new Event('example-runs'))
        }, values),
      ),
    )
  const dot = (view: Page) =>
    view
      .getByRole('button', { name: 'Settings', exact: true })
      .locator('[data-plugin-notice]')
  const icon = page.getByRole('button', { name: 'Codex Pager status' })
  const tip = page.locator('[data-slot="tooltip-content"][data-open]')
  const refresh = page.getByRole('button', { name: 'Refresh plugins' })
  await page.goto(story)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await other.goto(story)
  await expect(other.getByRole('tab', { name: 'Agents' })).toBeVisible()
  await engine({ runs: 'aaaaaaaa-run' })
  await refresh.click()
  await expect(icon).toHaveCount(0)
  await expect(dot(page)).toHaveCount(0)

  await engine({ pager: '1.8.2' })
  await refresh.click()
  await expect(dot(page)).toHaveCount(1)
  await expect(dot(other)).toHaveCount(1)
  await engine({ runs: 'aaaaaaaa-run bbbbbbbb-run' })
  await refresh.click()
  await icon.hover()
  await expect(tip).toContainText('Restart sessions aaaaaaaa.')
  await expect(tip).not.toContainText('bbbbbbbb')

  await engine({ runs: 'bbbbbbbb-run' })
  await refresh.click()
  await expect(dot(page)).toHaveCount(0)
  await expect(dot(other)).toHaveCount(0)
  await other.close()
})

test('Pager waits for Settings or Plugins to open before rechecking idle approval', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto(
    '/iframe.html?id=screens-workbench--agents-pager&viewMode=story&globals=a11y.manual:!true',
  )
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const dot = settings.locator('[data-plugin-notice]')
  await settings.hover()
  await expect(
    page.locator('[data-slot="tooltip-content"][data-open]'),
  ).toContainText('/hooks in Codex')
  await page.evaluate(() =>
    document.documentElement.setAttribute('data-approved', ''),
  )
  await page.clock.fastForward(65_000)
  await expect(dot).toHaveCount(1)
  await settings.click()
  await expect(dot).toHaveCount(0)
  await page.evaluate(() =>
    document.documentElement.removeAttribute('data-approved'),
  )
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Codex Pager status' }),
  ).toBeVisible()
  await expect(dot).toHaveCount(1)
})
