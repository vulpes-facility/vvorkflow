import { expect, test, type Page } from '@playwright/test'

// The tabs of the workspaces: they come back with their workspace, the
// window asks about unsaved edits before the workspace changes, a closed
// terminal tab comes back from the command palette, and the Welcome tab and
// the Explorer have the actions of the workspaces (docs/architecture.md,
// "Workspaces").
declare global {
  interface Window {
    /** The kept tabs of each sample workspace (`fixtures/workspaces.ts`). */
    savedWorkspaces?: Record<
      string,
      { groups: { tabs: { kind: string }[]; active?: number }[] }
    >
    removedProjects?: string[]
    shownTerminals?: string[]
    endedTerminals?: string[]
  }
}

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

const vvorkflow = '~/code/vvorkflow.vvorkflow-workspace'
const tab = (page: Page, name: string | RegExp) =>
  page.getByRole('tab', { name, exact: typeof name === 'string' })
const readme = (page: Page) => tab(page, 'README.md')
const scratch = (page: Page) => tab(page, 'scratch.md')
const agent = (page: Page) => tab(page, /^codex · feat\/explorer/)
const shell = (page: Page) => tab(page, /^zsh · feat\/terminal-tabs/)

/** Opens a recent workspace from the Welcome tab. */
async function openRecent(page: Page, name: string) {
  await tab(page, 'Welcome').click()
  await page
    .getByRole('region', { name: 'Recent' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click()
}

test.beforeEach(async ({ page }) => {
  await page.goto(story('workspaces'))
  await expect(readme(page)).toBeVisible()
})

test('the tabs of a workspace come back with it, and the tabs of no workspace stay', async ({
  page,
}) => {
  // The kept tabs, and each session of the workspace, have tabs.
  await expect(agent(page)).toBeVisible()
  await expect(shell(page)).toBeVisible()
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  await expect(scratch(page)).toHaveAttribute('aria-selected', 'true')

  await openRecent(page, 'atlas-api')
  await expect(readme(page)).toHaveCount(0)
  await expect(agent(page)).toHaveCount(0)
  await expect(shell(page)).toHaveCount(0)
  await expect(scratch(page)).toBeVisible()
  await expect(tab(page, 'Welcome')).toBeVisible()
  const saved = await page.evaluate(
    (key) => window.savedWorkspaces?.[key],
    vvorkflow,
  )
  expect(saved?.groups[0]?.tabs.map((kept) => kept.kind)).toEqual([
    'file',
    'terminal',
    'terminal',
    'file',
  ])

  await openRecent(page, 'vvorkflow')
  await expect(readme(page)).toBeVisible()
  await expect(agent(page)).toBeVisible()
  await expect(shell(page)).toBeVisible()
  await expect(scratch(page)).toHaveAttribute('aria-selected', 'true')
})

test('the window asks about unsaved edits before the workspace changes', async ({
  page,
}) => {
  await readme(page).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.click()
  await page.keyboard.type('More text. ')
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')

  await openRecent(page, 'atlas-api')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')

  await openRecent(page, 'atlas-api')
  await dialog.getByRole('button', { name: 'Do not save' }).click()
  await expect(readme(page)).toHaveCount(0)
  await expect(scratch(page)).toBeVisible()
})

test('the close of a terminal tab asks first, and ends its terminal', async ({
  page,
}) => {
  const close = async () => {
    await shell(page).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click()
  }
  const question = page.getByRole('dialog', { name: /^End the terminal zsh/ })
  const ended = () => page.evaluate(() => window.endedTerminals ?? [])

  await close()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toBeHidden()
  await expect(shell(page)).toBeVisible()
  expect(await ended()).toEqual([])

  await close()
  await question.getByRole('button', { name: 'End terminal' }).click()
  await expect(question).toBeHidden()
  await expect(shell(page)).toHaveCount(0)
  expect(await ended()).toHaveLength(1)
})

test('Remove from workspace is in the menu of a project', async ({ page }) => {
  const project = page.getByRole('treeitem', { name: /^vvorkflow/ }).first()
  await project.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['Remove from workspace'])
  await menu.getByRole('menuitem', { name: 'Remove from workspace' }).click()
  expect(await page.evaluate(() => window.removedProjects)).toEqual([
    'vvorkflow',
  ])
})

test('the Welcome tab shows the recent workspaces and the terminals of no workspace', async ({
  page,
}) => {
  await page.goto(story('recent-workspaces'))
  const welcome = page.getByRole('region', { name: 'Welcome' })
  const recent = welcome.getByRole('region', { name: 'Recent' })
  await expect(recent.getByRole('button')).toHaveText([
    /^vvorkflow~\/code\/vvorkflow\.vvorkflow-workspace$/,
    /^atlas-api~\/code\/atlas-api$/,
  ])
  await expect(
    welcome.getByRole('button', { name: 'Open workspace…' }),
  ).toBeVisible()
  await welcome
    .getByRole('region', { name: 'Terminals' })
    .getByRole('button', { name: /^codex · feat\/explorer/ })
    .click()
  expect(await page.evaluate(() => window.shownTerminals)).toEqual([
    'agent-explorer',
  ])
})
