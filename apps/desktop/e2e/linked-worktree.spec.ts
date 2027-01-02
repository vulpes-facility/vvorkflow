import { expect, test, type Page, type Locator } from '@playwright/test'
import { drag, rowEdge } from './explorer-drag.js'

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

test('the main worktree has its own icon, name and tooltip', async ({
  page,
}) => {
  await page.goto(story())
  const row = page.getByRole('treeitem', {
    name: 'main , main worktree ~/code/vvorkflow',
    exact: true,
  })
  await expect(row.locator('.lucide-house')).toBeVisible()
  await expect(row.locator('.lucide-git-branch')).toHaveCount(0)
  await expect(row.getByTitle('Main worktree · ~/code/vvorkflow')).toBeVisible()
  const linked = active(page)
  await expect(linked).not.toHaveAccessibleName(/main worktree/)
  await expect(linked.locator('.lucide-git-branch')).toBeVisible()
  await expect(linked.getByTitle(/^Linked worktree · /)).toBeVisible()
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

declare global {
  interface Window {
    searchWatchPaths?: string[]
  }
}

const story = (id = 'worktree-order') =>
  '/iframe.html?id=screens-workbench--' +
  id +
  '&viewMode=story&globals=a11y.manual:!true'
const projects = (page: Page) => page.locator('[data-node-kind="repository"]')
const trees = (page: Page) => page.locator('[data-node-kind="worktree"]')
const active = (page: Page) =>
  page.getByRole('treeitem', { name: /^feat\/terminal-tabs/ })
const project = (page: Page) => projects(page).filter({ hasText: 'vvorkflow' })
const main = (page: Page) =>
  trees(page)
    .filter({ hasText: '~/code/vvorkflow' })
    .filter({ hasText: /^main/ })
const eye = (row: Locator) => row.locator('[data-pointer-target]')

async function choose(page: Page, row: Locator, command: string) {
  await row.focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeFocused()
  const item = menu.getByRole('menuitem', { name: command, exact: true })
  await item.focus()
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
}

test('the eye keeps its space and never selects, opens or drags the row', async ({
  page,
}) => {
  await page.goto(story())
  const row = main(page)
  const button = eye(row)
  await expect(button).toHaveCSS('opacity', '0')
  await expect(eye(project(page))).toHaveCount(0)
  const label = row.getByText('main', { exact: true })
  const width = await label.boundingBox()
  await row.hover()
  await expect(button).toHaveCSS('opacity', '1')
  expect(await label.boundingBox()).toEqual(width)
  const target = (await button.boundingBox())!
  expect(target.width).toBeGreaterThanOrEqual(24)
  expect(target.height).toBeGreaterThanOrEqual(24)
  await active(page).focus()
  await button.click()
  await expect(row).toHaveCount(0)
  await expect(active(page)).toBeFocused()
  await expect(eye(project(page))).toHaveText('1')
  await expect(page.getByRole('treeitem', { name: /^README\.md/ })).toHaveCount(
    1,
  )
  await expect(page.locator('html[data-explorer-drag]')).toHaveCount(0)
})

test('keyboard hide advances focus and an all-hidden project restores just one row', async ({
  page,
}) => {
  await page.goto(story())
  const first = active(page)
  await first.focus()
  await expect(eye(first)).toHaveCSS('opacity', '1')
  await choose(page, first, 'Hide from Explorer')
  await expect(first).toHaveCount(0)
  await expect(main(page)).toBeFocused()
  await choose(page, main(page), 'Hide from Explorer')
  const last = page.getByRole('treeitem', { name: /^feat\/explorer/ })
  await expect(last).toBeFocused()
  await choose(page, last, 'Hide from Explorer')
  await expect(last).toHaveCount(0)
  await expect(project(page)).toBeFocused()
  await expect(eye(project(page))).toHaveText('3')
  await choose(page, project(page), 'Show hidden worktrees')
  await expect(trees(page).locator('[title^="Show in Explorer"]')).toHaveCount(
    3,
  )
  await expect(
    page.getByRole('treeitem', { name: /^scratch\.md/ }),
  ).toHaveCount(0)
  await choose(page, main(page), 'Show in Explorer')
  await expect(eye(project(page))).toHaveText('2')
  await choose(page, project(page), 'Hide hidden worktrees')
  await expect(main(page)).toBeVisible()
  await expect(first).toHaveCount(0)
  await expect(last).toHaveCount(0)
  await eye(project(page)).click()
  await eye(first).click()
  await expect(eye(project(page))).toHaveText('1')
  await expect(
    page.getByRole('treeitem', { name: /^scratch\.md/ }),
  ).toBeVisible()
  await eye(last).click()
  await expect(eye(project(page))).toHaveCount(0)
})

test('revealing hidden worktrees does not put them back in Quick Open, Search or Source Control', async ({
  page,
}) => {
  await page.goto(story('worktrees-revealed'))
  await expect(eye(main(page))).toHaveAttribute('title', /^Show in Explorer/)
  const record = () =>
    page.evaluate(() => {
      window.searchWatchPaths = []
    })
  const watched = () =>
    page.evaluate(() => [...new Set(window.searchWatchPaths)])
  const visible = [
    '~/code/vvorkflow.terminal-tabs',
    '~/code/atlas/api',
    '~/code/atlas/api.order-cancel',
    '~/code/atlas/api.billing',
  ]
  await record()
  await active(page).focus()
  await page.keyboard.press('Meta+p')
  const files = page.getByRole('combobox', { name: 'File name or path' })
  await files.fill('readme')
  await expect(page.getByRole('option', { name: /^README\.md/ })).toHaveCount(1)
  await expect(page.getByRole('option', { name: /^README\.md/ })).toContainText(
    'terminal-tabs',
  )
  await expect.poll(watched).toEqual(visible)
  await files.press('Escape')
  await record()
  for (const [tab, scope] of [
    ['Search', 'Search in'],
    ['Source Control', 'Git worktree'],
  ] as const) {
    await page.getByRole('tab', { name: tab }).click()
    if (tab === 'Search') {
      const query = page.getByRole('searchbox', { name: 'Search text' })
      await query.fill('Job queue')
      await query.press('Enter')
      await expect.poll(watched).toEqual(visible)
      await page.getByRole('button', { name: 'Filters' }).click()
    }
    await page.getByRole('button', { name: new RegExp(scope) }).press('Enter')
    const box = page.getByRole('combobox', { name: scope })
    await expect(box).toBeVisible()
    await expect(
      page.getByRole('option').filter({ hasText: 'terminal-tabs' }),
    ).toHaveCount(1)
    await expect(
      page.getByRole('option').filter({ hasText: 'vvorkflow.explorer' }),
    ).toHaveCount(0)
    await box.press('Escape')
  }
})

test('a hidden checkout keeps an open editor and its unsaved draft', async ({
  page,
}) => {
  await page.goto(story())
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.press('Control+Home')
  await page.keyboard.type('Keep my draft. ')
  await eye(active(page)).click()
  await expect(active(page)).toHaveCount(0)
  await expect(editor).toContainText('Keep my draft.')
  await eye(project(page)).click()
  await eye(active(page)).click()
  await expect(editor).toContainText('Keep my draft.')
})

test('project and checkout moves share keyboard and pointer order without crossing a project', async ({
  page,
}) => {
  await page.goto(story())
  await choose(page, main(page), 'Move up')
  await expect(trees(page).first()).toContainText('main')
  await choose(page, main(page), 'Move down')
  await expect(trees(page).first()).toContainText('terminal-tabs')
  const last = page.getByRole('treeitem', { name: /^feat\/explorer/ })
  await drag(page, last, active(page), { at: rowEdge('before') })
  await expect(trees(page).first()).toContainText('feat/explorer')
  await drag(page, last, trees(page).last(), { at: rowEdge('after') })
  await expect(trees(page).first()).toContainText('feat/explorer')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const web = projects(page).filter({ hasText: 'atlas-api' })
  await drag(page, project(page), web, { at: rowEdge('after') })
  await expect(projects(page).first()).toHaveText('atlas-api')
  await choose(page, project(page), 'Move up')
  await expect(projects(page).first()).toHaveText('vvorkflow')
  await expect(trees(page).first()).toContainText('feat/explorer')
})

test('project order stays unavailable on a read-only connection while local view choices work', async ({
  page,
}) => {
  await page.goto(story('worktree-read-only'))
  await expect(eye(active(page))).toHaveCount(1)
  await project(page).focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await drag(page, project(page), projects(page).last(), {
    at: rowEdge('after'),
  })
  await expect(projects(page).first()).toHaveText('vvorkflow')
  await choose(page, active(page), 'Hide from Explorer')
  await expect(eye(project(page))).toHaveText('1')
})

test('a hidden search scope keeps its query without repeating it across other trees', async ({
  page,
}) => {
  await page.goto(story())
  const search = page.getByRole('tab', { name: 'Search' })
  const panel = page.getByRole('tabpanel', { name: 'Search' })
  const field = panel.getByRole('searchbox', { name: 'Search text' })
  await search.click()
  await field.fill('Job queue')
  await panel.getByRole('button', { name: 'Filters' }).click()
  const scope = panel.getByRole('button', { name: /Search in/ })
  await scope.press('Enter')
  const filter = page.getByRole('combobox', { name: 'Search in' })
  await filter.fill('vvorkflow.explorer')
  await filter.press('Enter')
  await expect(scope).toHaveText('~/code/vvorkflow.explorer')
  await page.getByRole('tab', { name: 'Explorer' }).click()
  const linked = page.getByRole('treeitem', { name: /^feat\/explorer/ })
  await eye(linked).click()
  await expect(linked).toHaveCount(0)
  await search.click()
  await expect(field).toHaveValue('Job queue')
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await expect(panel.getByRole('treeitem')).toHaveCount(0)
  await field.press('Enter')
  await expect(panel.getByRole('treeitem').first()).toBeVisible()
})
