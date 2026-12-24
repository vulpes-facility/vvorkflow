import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

declare global {
  interface Window {
    usageReads?: string[]
    usageRefreshes?: string[]
  }
}

// The Agents view: the allowance of each agent and its freshness, and the
// instruction files that the agents read (docs/architecture/workbench.md,
// "Agents"; docs/conventions/design.md, "Agents").
const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

test.beforeEach(async ({ page }) => {
  await page.goto(story('agents'))
  await page.getByRole('tab', { name: 'Agents' }).click()
})

/** The row of an agent in Allowance. */
const row = (page: Page, agent: string) =>
  page
    .getByRole('list', { name: 'Agents' })
    .getByRole('listitem')
    .filter({
      has: page.getByRole('button', { name: new RegExp('^' + agent) }),
    })
const reads = (page: Page) =>
  page.evaluate(() => [...(window.usageReads ?? [])].sort())
/** The boxes of the headings, the rows and the buttons of the side bar. */
const layout = (page: Page) =>
  page.locator('[data-region="side-bar"]').evaluate((bar) =>
    [...bar.querySelectorAll('h3, li, button')].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height]
    }),
  )

test('the view has three sections that fold as a whole and open again after a reload', async ({
  page,
}) => {
  const sections = ['Allowance', 'Workspace', 'User']
  const header = (name: string) =>
    page.getByRole('button', { name, exact: true })
  for (const name of sections)
    await expect(header(name)).toHaveAttribute('aria-expanded', 'true')
  await expect(
    page.getByRole('button', { name: 'Refresh Agents' }),
  ).toBeVisible()
  // No foldout in the content: only the sections fold.
  await expect(
    page.locator(
      '[data-region="side-bar"] [aria-expanded]:not([aria-haspopup])',
    ),
  ).toHaveCount(3)
  // The paths, the custom commands and the Pager state are in Settings.
  const content = page.getByRole('region', { name: 'Agents content' })
  for (const text of [
    '/Users/dev/.local/bin/codex',
    'Custom command',
    'Pager',
    'Settings > Plugins',
    'Local engine',
  ])
    await expect(content).not.toContainText(text)
  await expect(
    (await audit(page).include('[data-region="side-bar"]').analyze())
      .violations,
  ).toEqual([])

  await header('Allowance').click()
  await header('User').press('Enter')
  await expect(header('Allowance')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('list', { name: 'Agents' })).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: '~/.codex/AGENTS.md' }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'AGENTS.md', exact: true }),
  ).toBeVisible()
  await page.reload()
  await page.getByRole('tab', { name: 'Agents' }).click()
  for (const name of sections)
    await expect(header(name)).toHaveAttribute('aria-expanded', 'true')
  await expect(row(page, 'Codex')).toBeVisible()
  expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
})

test('each limit window shows a meter with its local reset, and a Claude status event updates it', async ({
  page,
}) => {
  const codex = row(page, 'Codex')
  const claude = row(page, 'Claude Code')
  await expect(codex.getByRole('button')).toHaveAccessibleName(
    /^Codex Updated /,
  )
  await expect(codex).toContainText('62% left')
  await expect(codex).toContainText('88% left')
  await expect(codex.getByRole('meter', { name: '5h' })).toHaveAttribute(
    'aria-valuenow',
    '62',
  )
  await expect(codex.getByRole('meter', { name: 'Weekly' })).toHaveAttribute(
    'aria-valuetext',
    '88% left',
  )
  await expect(codex.locator('time')).toHaveCount(2)
  await expect(codex.locator('time').first()).toHaveAttribute('datetime', /Z$/)
  await expect(row(page, 'Antigravity')).toContainText('Not installed')
  await expect(claude).toContainText('Usage unavailable')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('example-status-line', { detail: 'waiting' }),
    ),
  )
  await expect(claude).toContainText('Waiting for limits')
  await expect(claude.getByRole('meter')).toHaveCount(0)
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  await expect(claude).toContainText('76.5% left')
  await expect(claude).not.toContainText('Usage unavailable')
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
})

test('a row opens its usage details in a popover without moving the view', async ({
  page,
}) => {
  const codex = row(page, 'Codex')
  const trigger = codex.getByRole('button')
  await expect(codex).toContainText('62% left')
  const before = await layout(page)
  await trigger.press('Enter')
  const details = page.getByRole('dialog', { name: 'Codex usage' })
  await expect(details).toContainText(/Status\s*Updated /)
  await expect(details).toContainText('SourceCodex app server')
  await expect(details).toContainText('EngineLocal engine')
  await expect(details).toContainText('Updated')
  await expect(details).toContainText('Lifetime tokens23,000')
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
  await expect(trigger).toBeFocused()

  // A click anywhere on the row opens it, also on a meter.
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  const claude = row(page, 'Claude Code')
  await expect(claude).toContainText('76.5% left')
  await claude.click()
  const cost = page.getByRole('dialog', { name: 'Claude Code usage' })
  await expect(cost).toContainText('SourceClaude Code status line')
  await expect(cost).toContainText('Input tokens1,200')
  await expect(cost).toContainText('Output tokens458')
  await expect(cost).toContainText('Session cost$0.1425')
  await page.keyboard.press('Escape')
  await row(page, 'Antigravity').click()
  const missing = page.getByRole('dialog', { name: 'Antigravity usage' })
  await expect(missing).toContainText('StatusNot installed')
  await expect(missing).not.toContainText('Source')
})

test('usage survives view changes, expires on demand, and the header Refresh reads every agent', async ({
  page,
}) => {
  const agents = page.getByRole('tab', { name: 'Agents' })
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  const codex = row(page, 'Codex')
  const claude = row(page, 'Claude Code')
  await expect(codex).toContainText('62% left')
  await expect(claude).toContainText('Usage unavailable')
  await page.clock.install()
  await explorer.click()
  await page.clock.fastForward(10 * 60_000)
  await agents.click()
  await expect(codex).toContainText('62% left')
  expect(await reads(page)).toEqual(['claude', 'codex'])
  await explorer.click()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-status-line')),
  )
  expect(await reads(page)).toEqual(['claude', 'codex'])
  await page.clock.fastForward(6 * 60_000)
  expect(await reads(page)).toEqual(['claude', 'codex'])
  await agents.click()
  await expect(claude).toContainText('76.5% left')
  await expect
    .poll(() => reads(page))
    .toEqual(['claude', 'claude', 'codex', 'codex'])
  await expect(codex).toContainText(/Updated /)

  // One Refresh reads every agent again. No row has its own.
  const refresh = page.getByRole('button', { name: 'Refresh Agents' })
  await expect(
    page.getByRole('button', { name: /^Refresh .+ usage$/ }),
  ).toHaveCount(0)
  await refresh.click()
  await expect
    .poll(() => reads(page))
    .toEqual(['claude', 'claude', 'claude', 'codex', 'codex', 'codex'])
  expect(await page.evaluate(() => window.usageRefreshes)).toEqual(['codex'])
  // A folded Allowance reads nothing until it opens again.
  const allowance = page.getByRole('button', { name: 'Allowance', exact: true })
  await allowance.click()
  await expect(refresh).toBeEnabled()
  await refresh.click()
  await expect(refresh).toBeEnabled()
  expect(await reads(page)).toHaveLength(6)
  await allowance.click()
  await expect(codex.getByRole('meter', { name: '5h' })).toBeVisible()
  await expect.poll(async () => (await reads(page)).length).toBe(8)
  expect(await page.evaluate(() => window.startedProfiles ?? [])).toEqual([])
})

test('a refresh in another window updates the visible report without forcing another fetch', async ({
  page,
}) => {
  const codex = row(page, 'Codex')
  await expect(codex).toContainText('62% left')
  await page.getByRole('button', { name: 'Refresh Agents' }).click()
  await expect
    .poll(() => page.evaluate(() => window.usageRefreshes))
    .toEqual(['codex'])
  await expect(
    page.getByRole('button', { name: 'Refresh Agents' }),
  ).toBeEnabled()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('example-usage-refresh')),
  )
  await expect(codex).toContainText('41% left')
  expect(await page.evaluate(() => window.usageRefreshes)).toEqual(['codex'])
})

test('a stale Antigravity balance keeps its model groups and a real zero', async ({
  page,
}) => {
  await page.goto(story('agents-usage'))
  await page.getByRole('tab', { name: 'Agents' }).click()
  const quotas = row(page, 'Antigravity')
  await expect(quotas.getByRole('button')).toHaveAccessibleName(
    /^Antigravity Stale as of /,
  )
  await expect(quotas.getByText('Gemini Models')).toHaveCount(1)
  await expect(quotas.getByText('0% left', { exact: true })).toBeVisible()
  await expect(quotas).not.toContainText('Usage unavailable')
  await expect(
    quotas.getByRole('meter', { name: 'Claude and GPT models Weekly' }),
  ).toHaveAttribute('aria-valuenow', '0')
  await expect(quotas.locator('time')).toHaveCount(2)
  const sidebar = page.locator('[data-region="side-bar"]')
  expect(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
  await page.getByRole('button', { name: 'Refresh Agents' }).click()
  await expect
    .poll(() => page.evaluate(() => window.usageRefreshes?.sort()))
    .toEqual(['agy', 'codex'])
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

test('on a remote engine, User says that only the local engine shows user instructions', async ({
  page,
}) => {
  await page.goto(story('agents-remote'))
  await page.getByRole('tab', { name: 'Agents' }).click()
  const user = page.getByRole('region', { name: 'User' })
  await expect(user).toContainText(
    'Only the local engine shows user instructions',
  )
  await expect(user).not.toContainText('No user instructions')
})
