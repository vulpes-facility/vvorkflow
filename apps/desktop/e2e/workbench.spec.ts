import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    /** Each action of the Workspaces view (`fixtures/workspaces.ts`). */
    workspaceActions?: [string, string | null, string][]
    reorderWorkspaces?: (keys: string[]) => void
    endWorkspaceRefresh?: () => void
    refuseEngineStart?: string
    noEngineFolders?: boolean
    pickedFolders?: { version: string; approve: boolean }[]
    resumeFolderRead?: () => void
    refuseFolderOpen?: string
  }
}

// The keyboard behavior of the activity bar and the side bar.
test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--macos-dark&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Explorer' }).waitFor()
})

test('an arrow key opens the next view and never closes the side bar', async ({
  page,
}) => {
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  const search = page.getByRole('tab', { name: 'Search' })
  await explorer.focus()
  // The view shortcut shows Search and moves the focus into it, as in VS Code.
  await page.keyboard.press('Meta+Shift+F')
  await expect(search).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-region="side-bar"] :focus')).toHaveCount(1)
  await explorer.focus()
  await page.keyboard.press('ArrowDown')
  const workspaces = page.getByRole('tab', { name: 'Workspaces' })
  await expect(workspaces).toBeFocused()
  await expect(workspaces).toHaveAttribute('aria-selected', 'true')
  await expect(workspaces).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('tabpanel', { name: 'Workspaces' })).toBeVisible()
})

test('the open view toggles the side bar, and its tab tells the state', async ({
  page,
}) => {
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await explorer.click()
  await expect(explorer).toHaveAttribute('aria-expanded', 'false')
  await expect(explorer).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeHidden()
  await page.keyboard.press('Meta+B')
  await expect(explorer).toHaveAttribute('aria-expanded', 'true')
  await expect(explorer).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeVisible()
})

test('Home opens the view on the focus, also when the side bar is closed', async ({
  page,
}) => {
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await explorer.click()
  await expect(explorer).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Home')
  await expect(explorer).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeVisible()
})

// WCAG 2.2 SC 1.4.10: at 320 CSS pixels the side bar opens as a drawer over
// the editor area, and nothing scrolls horizontally.
for (const platform of ['macos', 'windows', 'linux'] as const) {
  test(`the side bar opens as a drawer at 320 px (${platform})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 256 })
    const story = {
      macos: 'macos-dark',
      windows: 'windows-dark',
      linux: 'linux-dark',
    }[platform]
    await page.goto(
      `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true`,
    )
    const explorer = page.getByRole('tab', { name: 'Explorer' })
    await expect(explorer).toHaveAttribute('aria-expanded', 'false')

    await explorer.click()
    const panel = page.getByRole('tabpanel', { name: 'Explorer' })
    await expect(panel).toBeVisible()
    const box = await panel.boundingBox()
    expect(box && box.x + box.width).toBeLessThanOrEqual(320)
    // The editor area under the drawer is inert, so the keyboard cannot reach it.
    const editorInert = await page
      .getByRole('tab', { name: 'Welcome' })
      .evaluate((tab) => tab.closest('[inert]') !== null)
    expect(editorInert).toBe(true)
    // The header row stays above the drawer, so the window buttons stay usable.
    if (platform !== 'macos') {
      const close = page.getByRole('button', { name: 'Close' })
      await expect(close).toBeInViewport({ ratio: 1 })
      expect(
        await close.evaluate((button) => button.closest('[inert]') === null),
      ).toBe(true)
    }
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    )
    expect(overflow).toBe(false)

    await page.screenshot({
      path: `screens/${test.info().project.name}/drawer-320-${platform}.png`,
    })

    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(explorer).toBeFocused()
  })
}

test('the separator is off at 320 px, so the keyboard cannot reopen the docked panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await page.goto(
    '/iframe.html?id=screens-workbench--windows-dark&viewMode=story&globals=a11y.manual:!true',
  )
  const separator = page.getByRole('separator')
  await expect(separator).toHaveAttribute('aria-disabled', 'true')
  expect(await separator.getAttribute('tabindex')).toBeNull()
  const close = page.getByRole('button', { name: 'Close' })
  const before = await close.boundingBox()
  await separator.evaluate((element) => element.focus())
  for (let step = 0; step < 10; step++) await page.keyboard.press('ArrowRight')
  expect(await close.boundingBox()).toEqual(before)
})

// WCAG 2.2 SC 2.4.3: when the side bar opens or closes, the focus stays on a
// visible control.
test('mod+B moves the focus out of the side bar that it closes', async ({
  page,
}) => {
  const content = page.getByRole('region', { name: 'Explorer content' })
  await content.focus()
  await page.keyboard.press('Meta+B')
  await expect(content).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Explorer' })).toBeFocused()
})

test('in a narrow window, the drawer takes the focus from the inert editor area, and gives it back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await page.goto(
    '/iframe.html?id=screens-workbench--macos-dark&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('button', { name: 'New project…' }).focus()
  await page.keyboard.press('Meta+B')
  const drawerContent = page.getByRole('region', { name: 'Explorer content' })
  await expect(drawerContent).toBeFocused()

  await page.keyboard.press('Meta+B')
  await expect(drawerContent).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Explorer' })).toBeFocused()
})

const explorerStory =
  '/iframe.html?id=screens-workbench--explorer&viewMode=story&globals=a11y.manual:!true'

test('the Explorer tree has one tab stop and follows the tree keys', async ({
  page,
}) => {
  await page.goto(explorerStory)
  const items = page.getByRole('treeitem')
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1)

  const repository = items.first()
  const worktree = page.getByRole('treeitem', { name: /^feat\/terminal-tabs/ })
  await repository.focus()
  await page.keyboard.press('ArrowDown')
  await expect(worktree).toBeFocused()
  await expect(worktree).toHaveAttribute('aria-selected', 'true')

  // On an open node, Left closes it; on a closed node, Left goes to the parent.
  await page.keyboard.press('ArrowLeft')
  await expect(worktree).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowLeft')
  await expect(repository).toBeFocused()

  // On a closed node, Right opens it; on an open node, Right goes to the first child.
  await page.keyboard.press('ArrowLeft')
  await expect(repository).toHaveAttribute('aria-expanded', 'false')
  await expect(worktree).toBeHidden()
  await page.keyboard.press('ArrowRight')
  await expect(repository).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(worktree).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(worktree).toHaveAttribute('aria-expanded', 'true')

  await page.keyboard.press('End')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(repository).toBeFocused()

  // Meta+ArrowDown opens and closes a folder.
  const dist = page.getByRole('treeitem', { name: /^dist/ })
  await dist.focus()
  await expect(dist).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Meta+ArrowDown')
  await expect(dist).toHaveAttribute('aria-expanded', 'false')
})

// The Workspaces view: one tab stop in each engine, the list keys, Enter to
// switch, and the menu of a row (docs/architecture/workbench.md,
// "Workspaces view").
test('the Workspaces view switches with Enter and keeps a workspace with a terminal', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const local = page.getByRole('listbox', { name: 'Local engine' })
  const rows = local.getByRole('option')
  await expect(rows).toHaveCount(4)
  await expect(page.locator('[role="option"][tabindex="0"]')).toHaveCount(2)
  await expect(rows.first()).toHaveAttribute('aria-current', 'true')
  await expect(rows.nth(1)).toContainText('1 terminal · 1 unsaved edit')
  await expect(page.getByRole('region', { name: 'Lab server' })).toContainText(
    'The engine does not answer.',
  )

  await rows.first().focus()
  await page.keyboard.press('End')
  await expect(rows.last()).toBeFocused()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(1)).toBeFocused()
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect
    .poll(() => page.evaluate(() => window.workspaceActions))
    .toEqual([['switch', null, '~/code/atlas-api']])

  // The menu tells why the workspace stays in the list.
  await page.keyboard.press('Shift+F10')
  const remove = page.getByRole('menuitem', { name: /^Remove from recent/ })
  await expect(remove).toContainText('A terminal of this workspace runs.')
  await expect(remove).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await expect(rows.nth(1)).toBeFocused()

  await rows.last().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove from recent' }).click()
  await page
    .getByRole('listbox', { name: 'Build box' })
    .getByRole('option')
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open in new window' }).click()
  await expect
    .poll(() => page.evaluate(() => window.workspaceActions?.slice(1)))
    .toEqual([
      ['forget', null, '~/code/notes'],
      ['window', 'build', '/srv/ci/runner'],
    ])
})

// A window on a remote engine: the local engine has its section first,
// and does not run until Start, which keeps the window on its engine
// (docs/architecture/workbench.md, "Workspaces view").
const remoteSwitch =
  '/iframe.html?id=screens-workbench--workspace-switch-remote&viewMode=story&globals=a11y.manual:!true'

test('a local engine that does not run starts only with Start, and the focus goes to its first row', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const local = page.getByRole('region', { name: 'Local engine' })
  const start = local.getByRole('button', { name: 'Start' })
  await expect(local).toContainText('Not running')
  // A stopped engine has no count and no actions in its header.
  await expect(local.locator('h3')).toHaveText('Local engine')
  await expect(local.locator('h3').getByRole('button')).toHaveCount(1)
  const build = page.getByRole('region', { name: 'Build box' })
  for (const name of [
    'New workspace on Build box',
    'Open folder on Build box',
  ]) {
    const box = (await build.getByRole('button', { name }).boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
  }
  // An error tells how to go on: Retry, or Engine settings for an access.
  await expect(
    page.getByRole('region', { name: 'Lab server' }).getByRole('button'),
  ).toHaveText(['Lab server', 'Retry'])
  await expect(
    page.getByRole('region', { name: 'Archive' }).getByRole('button'),
  ).toHaveText(['Archive', 'Engine settings'])
  await expect(
    page.getByRole('button', { name: 'Retry Lab server' }),
  ).toBeVisible()

  // A Start that fails keeps the section and tells why in the status bar.
  await page.evaluate(
    () => (window.refuseEngineStart = 'The engine did not start.'),
  )
  await start.click()
  await expect(page.locator('footer[aria-label="Status"]')).toContainText(
    'The engine did not start.',
  )
  await expect(start).toBeVisible()
  await page.evaluate(() => (window.refuseEngineStart = undefined))

  await start.focus()
  await page.keyboard.press('Enter')
  const rows = page
    .getByRole('listbox', { name: 'Local engine' })
    .getByRole('option')
  await expect(rows).toHaveCount(4)
  await expect(rows.first()).toBeFocused()
  await expect(
    local.getByRole('button', { name: 'New workspace on Local engine' }),
  ).toBeVisible()
  await expect(local.locator('h3')).toContainText('4')
  expect(await page.evaluate(() => window.workspaceActions)).toEqual([
    ['start', null, ''],
    ['start', null, ''],
  ])
})

test('New workspace and Open folder act on the engine of their section, and Open folder of a remote window lists its engine', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const actions = () => page.evaluate(() => window.workspaceActions ?? [])
  const newWorkspace = page.getByRole('button', {
    name: 'New workspace on Build box',
  })
  // From the keyboard: a click in WebKit gives a button no focus.
  await newWorkspace.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', {
    name: 'New workspace on Build box',
  })
  const name = dialog.getByRole('textbox')
  // The refusal of the engine stays in the dialog with the name.
  await name.fill('runner')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toContainText('runner is in the projects root already.')
  await expect(name).toHaveValue('runner')
  await name.fill('api')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(newWorkspace).toBeFocused()
  await expect.poll(actions).toEqual([
    ['create', 'build', 'runner'],
    ['create', 'build', 'api'],
    ['folder', 'build', '/srv/ci/api'],
  ])

  const openFolder = page.getByRole('button', {
    name: 'Open folder on Build box',
  })
  await openFolder.focus()
  await page.keyboard.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Open folder on Build box' })
  const path = picker.getByRole('textbox', { name: 'Path' })
  const ok = picker.getByRole('button', { name: 'OK', exact: true })
  await expect(path).toBeFocused()
  await expect(path).toHaveValue('/srv/ci/runner')
  await expect(picker.getByRole('option')).toHaveText(['deploy', 'logs'])
  await path.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(openFolder).toBeFocused()
  await page.keyboard.press('Meta+O')
  await expect(path).toBeFocused()
  await picker.getByRole('button', { name: 'Up', exact: true }).click()
  await expect(path).toHaveValue('/srv/ci')
  await picker.getByRole('option', { name: 'deploy' }).click()
  await expect(path).toHaveValue('/srv/ci/deploy')
  await expect(picker.getByRole('option')).toHaveCount(3)
  expect((await actions()).length).toBe(3)
  await ok.click()
  await expect(picker).toBeHidden()
  await expect
    .poll(async () => (await actions()).slice(-2))
    .toEqual([
      ['focus', 'build', '/srv/ci/deploy'],
      ['folder', 'build', '/srv/ci/deploy'],
    ])
  expect(await page.evaluate(() => window.pickedFolders)).toEqual([
    { version: 'version-/srv/ci/deploy', approve: false },
  ])
  // A folder that another window shows gives it the focus with no open.
  await page.keyboard.press('Meta+O')
  await expect(path).toHaveValue('/srv/ci/runner')
  await ok.click()
  await expect(picker).toBeHidden()
  expect(
    (await actions()).filter(([, , key]) => key === '/srv/ci/runner'),
  ).toEqual([['focus', 'build', '/srv/ci/runner']])
  await page.keyboard.press('Meta+Shift+P')
  await page.keyboard.insertText('Open workspace')
  await expect(
    page.getByRole('option', { name: /^Open workspace/ }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')

  // A projects root with no folders offers a new workspace.
  await page.evaluate(() => (window.noEngineFolders = true))
  await openFolder.click()
  await expect(path).toHaveValue('/srv/ci')
  await expect(picker).toContainText('No subfolders.')
  await expect(ok).toBeEnabled()
  await picker
    .getByRole('button', { name: 'New workspace on Build box' })
    .click()
  await expect(
    page.getByRole('dialog', { name: 'New workspace on Build box' }),
  ).toBeVisible()
})

test('the remote picker navigates by keyboard and confirms an external share once', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  await page.keyboard.press('Meta+O')
  const picker = page.getByRole('dialog', { name: 'Open folder on Build box' })
  const path = picker.getByRole('textbox')
  await expect(path).toHaveValue('/srv/ci/runner')
  await path.press('ArrowDown')
  await picker
    .getByRole('listbox')
    .dispatchEvent('keydown', { key: 'l', altKey: true })
  await expect(path).toHaveValue('/srv/ci/runner/logs')
  await page.keyboard.press('Home')
  await expect(path).toHaveValue('/srv/ci/runner/deploy')
  await page.keyboard.press('End')
  await expect(path).toHaveValue('/srv/ci/runner/logs')
  await page.keyboard.press('Enter')
  await expect(picker).toContainText('No subfolders.')
  await picker.getByRole('button', { name: 'Projects root' }).click()
  await picker.getByRole('option', { name: 'deploy' }).dblclick()
  await expect(picker).toContainText('No subfolders.')
  await expect(path).toHaveValue('/srv/ci/deploy')
  const ok = picker.getByRole('button', { name: 'OK', exact: true })
  const go = async (text: string) => {
    await path.fill(text)
    await path.press('Enter')
  }
  await go('/hidden')
  await expect(ok).toBeDisabled()
  await expect(picker).toContainText('The owner hid')
  await go('/many')
  await expect(picker).toContainText('More folders')
  await go('/denied')
  await expect(picker).toContainText('Folder access denied.')
  await expect(ok).toBeDisabled()
  await go('/offline')
  await expect(picker).toContainText('Connection lost.')
  await expect(ok).toBeDisabled()
  await go('/wait')
  await page.waitForFunction(() => !!window.resumeFolderRead)
  const target = '/home/' + 'nested/'.repeat(50) + 'repo'
  await go(target)
  await expect(picker).toContainText(
    'Each paired device with Read files can see this folder and its files.',
  )
  await page.evaluate(() => window.resumeFolderRead?.())
  await expect(path).toHaveValue(target)
  await ok.click()
  await expect(picker).toBeHidden()
  expect(await page.evaluate(() => window.pickedFolders)).toEqual([
    { version: 'version-' + target, approve: true },
  ])
})

test('the remote picker shows the link target and warning before opening and cancels pending reads', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  await page.keyboard.press('Meta+O')
  const picker = page.getByRole('dialog', { name: 'Open folder on Build box' })
  const path = picker.getByRole('textbox')
  await picker.getByRole('button', { name: 'Projects root' }).click()
  await picker.getByRole('option', { name: 'linked' }).click()
  await expect(path).toHaveValue('/srv/ci/linked')
  await picker.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(path).toHaveValue('/home/build')
  await expect(picker).toContainText('Each paired device with Read files')
  await path.fill('/wait')
  await path.press('Enter')
  await page.waitForFunction(() => !!window.resumeFolderRead)
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await page.evaluate(() => window.resumeFolderRead?.())
  expect(await page.evaluate(() => window.workspaceActions ?? [])).toEqual([])
})

test('the remote picker displays a drive path and uses the engine key for focus and open', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  await page.keyboard.press('Meta+O')
  const picker = page.getByRole('dialog', { name: 'Open folder on Build box' })
  const path = picker.getByRole('textbox')
  await expect(path).toHaveValue('/srv/ci/runner')
  await path.fill('C:\\repo')
  await path.press('Enter')
  await expect(picker).toContainText('No subfolders.')
  await expect(path).toHaveValue('C:\\repo')
  await picker.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(picker).toBeHidden()
  expect(await page.evaluate(() => window.workspaceActions)).toEqual([
    ['focus', 'build', '\\\\?\\C:\\repo'],
    ['folder', 'build', '\\\\?\\C:\\repo'],
  ])
})

test('a picker for another engine starts at its root and lets the user cancel after a refused open', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  await page.getByRole('button', { name: 'Open folder on Build box' }).click()
  const picker = page.getByRole('dialog', { name: 'Open folder on Build box' })
  await expect(picker.getByRole('textbox')).toHaveValue('/srv/ci')
  await page.evaluate(() => {
    window.refuseFolderOpen = 'This folder changed.'
  })
  await picker.getByRole('option', { name: 'deploy' }).click()
  const ok = picker.getByRole('button', { name: 'OK', exact: true })
  await ok.click()
  await expect(picker).toContainText('This folder changed.')
  await expect(ok).toBeDisabled()
  await picker.getByRole('button', { name: 'Cancel' }).click()
  await expect(picker).toBeHidden()
  expect(await page.evaluate(() => window.workspaceActions)).toEqual([
    ['focus', 'build', '/srv/ci/deploy'],
  ])
})

test('Open folder of the local engine picks a folder of this computer', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  await page
    .getByRole('button', { name: 'Open folder on Local engine' })
    .click()
  await expect
    .poll(() => page.evaluate(() => window.workspaceActions))
    .toEqual([
      ['focus', null, '~/code/picked'],
      ['folder', null, '~/code/picked'],
    ])
})

// A new read of the list can move the rows, as when another window opens a
// workspace: the focused workspace stays the active row, and Enter acts on
// it. A workspace that leaves the list gives the tab stop and the focus to
// the first row.
test('a new order of the Workspaces view keeps the focused workspace active', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const local = page.getByRole('listbox', { name: 'Local engine' })
  const rows = local.getByRole('option')
  const row = (name: string) =>
    local.getByRole('option', { name: new RegExp(`^${name}`) })
  await row('atlas-web').focus()
  await expect(row('atlas-web')).toHaveAttribute('aria-selected', 'true')
  const key = (name: string) => `~/code/${name}`
  await page.evaluate(
    (keys) => window.reorderWorkspaces!(keys),
    [
      key('atlas-web'),
      key('vvorkflow.vvorkflow-workspace'),
      key('atlas-api'),
      key('notes'),
    ],
  )
  await expect(rows.first()).toHaveText(/^atlas-web/)
  await expect(row('atlas-web')).toBeFocused()
  await expect(row('atlas-web')).toHaveAttribute('aria-selected', 'true')
  await expect(row('atlas-web')).toHaveAttribute('tabindex', '0')
  await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'false')
  await page.keyboard.press('Enter')
  await expect
    .poll(() => page.evaluate(() => window.workspaceActions))
    .toEqual([['switch', null, key('atlas-web')]])

  await page.evaluate(
    (keys) => window.reorderWorkspaces!(keys),
    [key('atlas-api'), key('notes')],
  )
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toHaveAttribute('tabindex', '0')
  await expect(rows.first()).toHaveAttribute('aria-selected', 'true')
  await expect(rows.first()).toBeFocused()
})

// A row menu that stays open while a new answer comes acts on the row of
// now, and refuses a workspace that left the list
// (docs/architecture/workbench.md, "Workspaces view", rule 4).
test('a row menu that stays open across a new answer refuses a workspace that left the list', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const local = page.getByRole('listbox', { name: 'Local engine' })
  const row = (name: string) =>
    local.getByRole('option', { name: new RegExp(`^${name}`) })
  await row('notes').click({ button: 'right' })
  const switchTo = page.getByRole('menuitem', { name: 'Switch to workspace' })
  await expect(switchTo).toBeVisible()
  await page.evaluate(
    (keys) => window.reorderWorkspaces!(keys),
    [
      '~/code/vvorkflow.vvorkflow-workspace',
      '~/code/atlas-api',
      '~/code/atlas-web',
    ],
  )
  await expect(row('notes')).toHaveCount(0)
  await switchTo.click()
  await expect(page.locator('footer[aria-label="Status"]')).toContainText(
    'notes is no longer a recent workspace.',
  )
  expect(await page.evaluate(() => window.workspaceActions ?? [])).toEqual([])
})

// The view that opens again shows the last answer of each engine at once,
// with a spinner in the place of the count, until the new answer; nothing
// moves (docs/architecture/workbench.md, "Workspaces view", rule 1).
test('a Workspaces view that opens again shows the last answers until the new ones, and nothing moves', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspaces-refreshing&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const section = (name: string) => page.getByRole('region', { name })
  const header = (name: string) =>
    section(name).getByRole('button', { name: new RegExp(`^${name}`) })
  const local = page.getByRole('listbox', { name: 'Local engine' })
  await expect(local.getByRole('option', { name: /^atlas-api/ })).toBeVisible()
  await expect(header('Local engine')).toHaveAccessibleName(/Refreshing$/)
  await expect(local).toHaveAttribute('aria-busy', 'true')
  // The last answer of an engine that did not answer keeps its error.
  await expect(header('Lab server')).toHaveAccessibleName(/Refreshing$/)
  const boxes = () =>
    page.locator('[data-slot="side-bar-section"] h3').evaluateAll((headers) =>
      headers.map((h3) => {
        const { top, height } = h3.getBoundingClientRect()
        return [top, height]
      }),
    )
  const before = await boxes()

  await page.evaluate(() => window.endWorkspaceRefresh!())
  await expect(header('Local engine')).not.toHaveAccessibleName(/Refreshing/)
  await expect(header('Local engine')).toHaveAccessibleName(/\d$/)
  await expect(local).not.toHaveAttribute('aria-busy', 'true')
  await expect(header('Lab server')).not.toHaveAccessibleName(/Refreshing/)
  expect(await boxes()).toEqual(before)
})

// The workspace item and the engine item of the status bar show the
// Workspaces view with the focus on the row of the window or on the section
// of its engine (docs/architecture/workbench.md, "Workspaces view", rule 11).
const statusBar = (page: Page) => page.locator('footer[aria-label="Status"]')
const workspaceItem = (page: Page) =>
  statusBar(page).getByRole('button', {
    name: /: Reveal workspace in Workspaces$/,
  })
const sectionHeader = (page: Page, name: string) =>
  page.getByRole('region', { name }).locator('h3 button').first()

test('the status items reveal the row of the window and the section of its engine', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  const view = page.getByRole('tabpanel', { name: 'Workspaces' })
  const row = page
    .getByRole('listbox', { name: 'Local engine' })
    .getByRole('option', { name: /^vvorkflow/ })
  // The item opens a hidden side bar, and a second press keeps it open.
  await page.getByRole('tab', { name: 'Explorer' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeHidden()
  // WebKit gives no focus to a button on a click, so the keys press it.
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(view).toBeVisible()
  await expect(row).toBeFocused()
  await expect(row).toHaveAttribute('aria-current', 'true')
  await workspaceItem(page).focus()
  await page.keyboard.press('Space')
  await expect(view).toBeVisible()
  await expect(row).toBeFocused()

  // The engine item gives the focus to the header of the section.
  const engine = statusBar(page).getByRole('button', { name: /^Local engine/ })
  await engine.focus()
  await page.keyboard.press('Enter')
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()

  // A folded section opens for the row.
  await sectionHeader(page, 'Local engine').click()
  await expect(row).toHaveCount(0)
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(row).toBeFocused()
  // A reveal switches to no workspace.
  expect(await page.evaluate(() => window.workspaceActions ?? [])).toEqual([])
})

test('the status items of a window on a remote engine reveal its section', async ({
  page,
}) => {
  await page.goto(remoteSwitch)
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(
    page
      .getByRole('listbox', { name: 'Build box' })
      .getByRole('option', { name: /^runner/ }),
  ).toBeFocused()
  await statusBar(page)
    .getByRole('button', { name: /^Build box/ })
    .focus()
  await page.keyboard.press('Enter')
  await expect(sectionHeader(page, 'Build box')).toBeFocused()
})

// The drawer of a narrow window that shows again takes no focus request of
// an earlier drawer, so it never moves the focus of a reveal.
test('a reveal in the drawer of a narrow window keeps its focus after an earlier Show Workspaces', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(remoteSwitch)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('Show Workspaces')
  await expect(page.getByRole('option')).toHaveText([/^Show Workspaces/])
  await page.keyboard.press('Enter')
  const runner = page
    .getByRole('listbox', { name: 'Build box' })
    .getByRole('option', { name: /^runner/ })
  await expect(runner).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(runner).toBeHidden()

  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(runner).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(runner).toBeHidden()
  await statusBar(page)
    .getByRole('button', { name: /^Build box/ })
    .focus()
  await page.keyboard.press('Space')
  await expect(sectionHeader(page, 'Build box')).toBeFocused()
})

// While the section waits for its answer, the header has the focus, and the
// row takes it when the answer brings it, only while the focus stays there.
test('a reveal waits on the header for the row of the window, and never takes a focus that moved', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspaces-refreshing&viewMode=story&globals=a11y.manual:!true',
  )
  const local = page.getByRole('listbox', { name: 'Local engine' })
  const row = (name: string) =>
    local.getByRole('option', { name: new RegExp(`^${name}`) })
  const key = (name: string) => `~/code/${name}`
  const answer = (names: string[]) =>
    page.evaluate((keys) => window.reorderWorkspaces!(keys), names.map(key))
  // The story installs its answers when it shows.
  await expect(workspaceItem(page)).toBeVisible()
  await answer(['atlas-api', 'notes'])
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()
  await answer(['vvorkflow.vvorkflow-workspace', 'atlas-api', 'notes'])
  await expect(row('vvorkflow')).toBeFocused()

  await answer(['atlas-api', 'notes'])
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()
  await row('notes').focus()
  await answer(['vvorkflow.vvorkflow-workspace', 'atlas-api', 'notes'])
  await expect(row('vvorkflow')).toBeVisible()
  await expect(row('notes')).toBeFocused()

  // A blur of the header ends the wait, also when the focus comes back.
  await answer(['atlas-api', 'notes'])
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(sectionHeader(page, 'Local engine')).not.toBeFocused()
  await sectionHeader(page, 'Local engine').focus()
  await answer(['vvorkflow.vvorkflow-workspace', 'atlas-api', 'notes'])
  await expect(row('vvorkflow')).toBeVisible()
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()

  // An answer with no row of the window leaves the focus on the header.
  await answer(['atlas-api', 'notes'])
  await workspaceItem(page).focus()
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.endWorkspaceRefresh!())
  await expect(local).not.toHaveAttribute('aria-busy', 'true')
  await expect(sectionHeader(page, 'Local engine')).toBeFocused()
})

// An engine older than the app has the update of Settings > Engine in the
// header of its section too (docs/architecture/peers.md, "Connection
// manager", rule 7).
test('the section of an older engine has Server update available', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text
        },
      },
    })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch-remote-update&viewMode=story&globals=a11y.manual:!true',
  )
  await statusBar(page)
    .getByRole('button', { name: /^Build box.*Server update available/ })
    .focus()
  await page.keyboard.press('Enter')
  const section = page.getByRole('region', { name: 'Build box' })
  await expect(sectionHeader(page, 'Build box')).toBeFocused()
  const trigger = page.getByRole('button', {
    name: 'Server update available',
    exact: true,
  })
  await expect(trigger).toHaveCount(1)
  await expect(
    section.getByRole('button', {
      name: 'Server update available',
      exact: true,
    }),
  ).toBeVisible()
  await trigger.click()
  const popup = page.getByRole('dialog', { name: 'Server update available' })
  const command = 'vvorkflow-server update apply'
  await popup.getByRole('button', { name: 'Copy ' + command }).click()
  await expect(page.locator('html')).toHaveAttribute('data-copied', command)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

// A folder of 2,000 entries renders only the rows near the scroll area, so
// that it opens in one frame, and each row still tells its place
// (docs/architecture/limits.md, "Explorer").
test('a folder of 2,000 entries renders only the rows near the scroll area, and the keys reach each row', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--large-folder&viewMode=story&globals=a11y.manual:!true',
  )
  const tree = page.getByRole('tree', { name: 'Explorer' })
  const items = tree.getByRole('treeitem')
  const folder = tree.getByRole('treeitem', { name: 'big' })
  await folder.focus()
  await page.keyboard.press('ArrowRight')
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  await expect(
    tree.getByRole('treeitem', { name: 'file-0001.ts' }),
  ).toBeVisible()
  expect(await items.count()).toBeLessThan(200)

  // End goes to the last row, which tells its place among its siblings.
  await page.keyboard.press('End')
  const last = page.locator(':focus')
  await expect(last).toHaveAttribute('aria-posinset', '2')
  await page.keyboard.press('ArrowUp')
  await expect(last).toHaveText('file-2000.ts')
  await expect(last).toHaveAttribute('aria-posinset', '2000')
  await expect(last).toHaveAttribute('aria-setsize', '2000')
  await expect(last).toBeInViewport()
  expect(await items.count()).toBeLessThan(200)

  // Home goes back to the repository.
  await page.keyboard.press('Home')
  await expect(items.first()).toBeFocused()
  await expect(items.first()).toBeInViewport()
})

test('a git status has a shape and a name, not only a color', async ({
  page,
}) => {
  await page.goto(explorerStory)
  // A conflict has a warning shape.
  const conflict = page.getByRole('treeitem', {
    name: /^merge-notes\.md\s*,\s*conflict$/,
  })
  const warning = conflict.locator(
    '[data-git-status="conflict"] svg.lucide-triangle-alert',
  )
  await expect(warning).toBeVisible()
  expect((await warning.boundingBox())?.width).toBeGreaterThanOrEqual(12)

  // A change has a filled dot in the color of the status.
  const changed = page.getByRole('treeitem', {
    name: /^editor-area\.tsx\s*,\s*modified$/,
  })
  const dot = changed.locator('[data-git-status="modified"] > span')
  const [width, height, fill, color] = await dot.evaluate((element) => {
    const style = getComputedStyle(element)
    const box = element.getBoundingClientRect()
    return [box.width, box.height, style.backgroundColor, style.color]
  })
  expect(width).toBeGreaterThanOrEqual(6)
  expect(height).toBeGreaterThanOrEqual(6)
  expect(fill).toBe(color)

  // An ignored folder and an ignored file have no shape: their names are in italics.
  for (const name of [
    /^dist\s*,\s*contains ignored files$/,
    /^index\.js\s*,\s*ignored$/,
  ]) {
    const ignored = page.getByRole('treeitem', { name })
    await expect(ignored.locator('[data-git-status]')).toHaveCount(0)
    await expect(ignored.locator('span.italic')).toHaveCSS(
      'font-style',
      'italic',
    )
  }
})

test('the Explorer opens as a drawer at 320 px and keeps the tree usable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await page.goto(explorerStory)
  await page.getByRole('tab', { name: 'Explorer' }).click()
  const tree = page.getByRole('tree', { name: 'Explorer' })
  await expect(tree).toBeVisible()
  const box = await tree.boundingBox()
  expect(box && box.x + box.width).toBeLessThanOrEqual(320)
  await page.screenshot({
    path: `screens/${test.info().project.name}/drawer-320-explorer.png`,
  })
})

// The focus paths of the side bar that the review of #4 asked for.
test('a click on the open view moves the focus out of the side bar that it closes', async ({
  page,
}) => {
  const button = page
    .getByRole('tabpanel', { name: 'Explorer' })
    .getByRole('button', { name: 'Open folder…' })
  await button.focus()
  await page.getByRole('tab', { name: 'Explorer' }).click()
  await expect(button).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Explorer' })).toBeFocused()
})

test('a window that becomes narrow moves the focus out of the docked side bar', async ({
  page,
}) => {
  const content = page.getByRole('region', { name: 'Explorer content' })
  await content.focus()
  await page.setViewportSize({ width: 320, height: 256 })
  await expect(content).toBeHidden()
  await expect(page.getByRole('tab', { name: 'Explorer' })).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(
    page.getByRole('region', { name: 'Explorer content' }),
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Explorer' })).toBeFocused()
})

test('the first render does not take the focus', async ({ page }) => {
  const focused = await page.evaluate(() => document.activeElement?.tagName)
  expect(focused).toBe('BODY')
})

test('a view shortcut moves the focus from the tree into the new view', async ({
  page,
}) => {
  await page.goto(explorerStory)
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await row.focus()
  await page.keyboard.press('Meta+Shift+F')
  await expect(row).toBeHidden()
  await expect(
    page.getByRole('region', { name: 'Search content' }),
  ).toBeFocused()
})

/** A change of the repositories that an update from the engine could make. */
type RepositoriesChange =
  { remove: string[] } | { clear: true } | { restore: true }

/**
 * Changes the repositories of the Explorer story. It goes through the args
 * store and the channel of Storybook, so the page gets new data and keeps its
 * state. A removal and a restore start from the repositories of the story.
 */
async function changeRepositories(page: Page, change: RepositoriesChange) {
  // Storybook knows the args of the story only after it renders.
  await page.getByRole('tabpanel', { name: 'Explorer' }).waitFor()
  await page.evaluate((change) => {
    interface Entry {
      id: string
      children?: Entry[]
    }
    interface Group {
      worktrees: { children: Entry[] }[]
    }
    const storyId = 'screens-workbench--explorer'
    const page = window as unknown as {
      __STORYBOOK_PREVIEW__: {
        storyStoreValue: {
          args: { get: (id: string) => { repositories: Group[] } }
        }
        channel: { emit: (event: string, data: unknown) => void }
      }
      storyRepositories?: Group[]
    }
    const preview = page.__STORYBOOK_PREVIEW__
    const original = (page.storyRepositories ??=
      preview.storyStoreValue.args.get(storyId).repositories)
    const removed = 'remove' in change ? change.remove : []
    const keep = (entries: Entry[]): Entry[] =>
      entries
        .filter((entry) => !removed.includes(entry.id))
        .map((entry) =>
          entry.children ? { ...entry, children: keep(entry.children) } : entry,
        )
    const repositories =
      'clear' in change
        ? []
        : original.map((group) => ({
            ...group,
            worktrees: group.worktrees.map((worktree) => ({
              ...worktree,
              children: keep(worktree.children),
            })),
          }))
    preview.channel.emit('updateStoryArgs', {
      storyId,
      updatedArgs: { repositories },
    })
  }, change)
}

test('when an update removes the focused row, the focus moves to the next row', async ({
  page,
}) => {
  await page.goto(explorerStory)
  const scratch = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await scratch.click()
  await expect(scratch).toBeFocused()

  await changeRepositories(page, { remove: ['tt/scratch.md'] })
  await expect(scratch).toBeHidden()
  const readme = page.getByRole('treeitem', { name: 'README.md' }).first()
  await expect(readme).toBeFocused()
  await expect(readme).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1)
})

test('an update does not take the focus when the user works elsewhere', async ({
  page,
}) => {
  await page.goto(explorerStory)
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).click()
  const welcome = page.getByRole('tab', { name: 'Welcome' })
  await welcome.focus()

  await changeRepositories(page, { remove: ['tt/scratch.md'] })
  await expect(
    page.getByRole('treeitem', { name: /^scratch\.md/ }),
  ).toBeHidden()
  await expect(welcome).toBeFocused()
})

test('an empty folder has no expanded state', async ({ page }) => {
  await page.goto(explorerStory)
  await changeRepositories(page, { remove: ['tt/dist/index.js'] })
  const dist = page.getByRole('treeitem', { name: /^dist/ })
  await expect(dist).not.toHaveAttribute('aria-expanded')
  await dist.focus()
  await page.keyboard.press('ArrowRight')
  await expect(dist).toBeFocused()
  await expect(dist).not.toHaveAttribute('aria-expanded')
})

test('when the tree goes away or comes back, the focus stays in the side bar', async ({
  page,
}) => {
  await page.goto(explorerStory)
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).click()

  // The last repository closes: the empty view takes the focus.
  await changeRepositories(page, { clear: true })
  const content = page.getByRole('region', { name: 'Explorer content' })
  await expect(content).toBeFocused()

  // A repository opens while the focus is on the button of the empty view.
  const openFolder = page
    .getByRole('tabpanel', { name: 'Explorer' })
    .getByRole('button', { name: 'Open folder…' })
  await openFolder.focus()
  await changeRepositories(page, { restore: true })
  await expect(openFolder).toBeHidden()
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toBeFocused()
})

test('when the tree goes away while the user works elsewhere, the focus stays there', async ({
  page,
}) => {
  await page.goto(explorerStory)
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).click()
  const welcome = page.getByRole('tab', { name: 'Welcome' })
  await welcome.focus()

  await changeRepositories(page, { clear: true })
  await expect(page.getByRole('tree')).toBeHidden()
  await expect(welcome).toBeFocused()

  await changeRepositories(page, { restore: true })
  await expect(page.getByRole('tree')).toBeVisible()
  await expect(welcome).toBeFocused()
})

test('a deep branch that opens again shows at once, without an error', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(explorerStory)
  const worktree = page.getByRole('treeitem', { name: /^feat\/explorer/ })
  await worktree.click()
  for (let level = 1; level <= 30; level++) {
    await page
      .getByRole('treeitem', { name: `level-${level}`, exact: true })
      .click()
    await expect(
      page.getByRole('treeitem', {
        name: level === 30 ? 'leaf.txt' : `level-${level + 1}`,
        exact: true,
      }),
    ).toBeVisible()
  }

  // Close the worktree, and open it again: the cached branch opens in one pass.
  await worktree.click()
  await expect(page.getByRole('treeitem', { name: 'leaf.txt' })).toBeHidden()
  await worktree.click()
  await expect(page.getByRole('treeitem', { name: 'leaf.txt' })).toBeVisible()
  expect(errors).toEqual([])
})

// The menu of a workspace of the local engine hides it from the other
// devices, shows it again, or shares it (docs/architecture/peers.md,
// "Shared workspaces").
test('the Workspaces view hides, shows and shares a workspace of this computer', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspace-switch&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Workspaces' }).click()
  const local = page.getByRole('listbox', { name: 'Local engine' })
  const row = (name: string) =>
    local.getByRole('option', { name: new RegExp(`^${name}`) })
  await expect(row('notes')).toContainText('hidden from other devices')
  await row('atlas-api').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Hide from other devices' }).click()
  await row('notes').click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: 'Hide from other devices' }),
  ).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Show to other devices' }).click()
  await row('atlas-web').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Share with other devices' }).click()
  // A workspace of a remote engine has no such item.
  await page
    .getByRole('listbox', { name: 'Build box' })
    .getByRole('option')
    .click({ button: 'right' })
  await expect(
    page.getByRole('menuitem', { name: /other devices$/ }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.workspaceActions?.filter(([name]) =>
          ['hide', 'show', 'share'].includes(name),
        ),
      ),
    )
    .toEqual([
      ['hide', null, '~/code/atlas-api'],
      ['show', null, '~/code/notes'],
      ['share', null, '~/code/atlas-web'],
    ])
})

test('double-clicking the side bar divider restores its default width', async ({
  page,
}) => {
  const panel = page.getByRole('tabpanel', { name: 'Explorer' })
  const width = async () => (await panel.boundingBox())?.width
  const divider = page.locator('[data-slot="resizable-handle"]')
  const original = await width()
  expect(original).toBe(300)
  await panel
    .getByRole('heading', { name: 'Explorer' })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Wide' }).click()
  await expect.poll(width).toBe(420)
  await divider.dblclick()
  await expect.poll(width).toBe(original)
})

for (const platform of ['macos', 'linux', 'windows']) {
  test(`the mouse side buttons navigate on release and leave dialogs and child pages alone on ${platform}`, async ({
    page,
  }) => {
    await page.goto(
      `/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
    )
    const open = platform === 'macos' ? 'Meta+ArrowDown' : 'Enter'
    const editor = page.getByRole('textbox', { name: 'scratch.md' })
    const readme = page.getByRole('textbox', { name: 'README.md' })
    await page.getByRole('treeitem', { name: /^scratch\.md/ }).press(open)
    await expect(editor).toBeFocused()
    await page.keyboard.insertText('draft text')
    await page
      .getByRole('treeitem', { name: /^README\.md/ })
      .first()
      .press(open)
    await expect(readme).toBeFocused()
    const mouse = (type: string, button: number) =>
      page.evaluate(
        ({ type, button }) =>
          !document.activeElement!.dispatchEvent(
            new MouseEvent(type, { button, bubbles: true, cancelable: true }),
          ),
        { type, button },
      )
    expect(await mouse('mousedown', 3)).toBe(true)
    await expect(readme).toBeFocused()
    expect(await mouse('mouseup', 3)).toBe(true)
    await expect(editor).toBeFocused()
    await expect(editor).toContainText('draft text')
    expect(await mouse('auxclick', 3)).toBe(true)
    await expect(editor).toBeFocused()
    await page.keyboard.press('F1')
    const palette = page.getByRole('combobox', { name: 'Command' })
    await expect(palette).toBeFocused()
    await mouse('mousedown', 4)
    await mouse('mouseup', 4)
    await expect(palette).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(editor).toBeFocused()
    await page.evaluate(() => {
      const child = document.createElement('iframe')
      document.body.append(child)
      child.focus()
    })
    await expect(page.locator('body > iframe')).toBeFocused()
    await mouse('mousedown', 4)
    await mouse('mouseup', 4)
    await page.locator('body > iframe').evaluate((child) => child.remove())
    await expect(editor).toBeVisible()
    await editor.focus()
    expect(await mouse('mousedown', 4)).toBe(true)
    await expect(editor).toBeFocused()
    expect(await mouse('mouseup', 4)).toBe(true)
    await expect(readme).toBeFocused()
  })
}
