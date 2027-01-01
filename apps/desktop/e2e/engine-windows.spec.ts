import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { FakeEngine, fakeRoot } from '../fixtures/fake-engine.js'

// The owner of each workspace and terminal across the windows of one app
// (docs/architecture/workspaces.md, "Terminals of a workspace"): the real
// workbench in two pages on one fake engine and app core.

const story =
  '/iframe.html?id=screens-engine-windows--windows&viewMode=story&globals=a11y.manual:!true'
const api = `${fakeRoot}/atlas-api`
const web = `${fakeRoot}/atlas-web`
const file = `${fakeRoot}/atlas.vvorkflow-workspace`

/** Opens the page of the window `label` on the shared engine. */
async function openWindow(
  context: BrowserContext,
  engine: FakeEngine,
  label: string,
): Promise<Page> {
  const page = await context.newPage()
  await page.exposeFunction(
    'vvEngine',
    (window: string, command: string, args: Record<string, unknown>) =>
      engine.answer(window, command, args),
  )
  await page.addInitScript((label) => {
    window.vvWindow = label
  }, label)
  await page.goto(story)
  return page
}

const terminalTab = (page: Page, title: string) =>
  page.getByRole('tab', { name: new RegExp(`^${title}\\b`) })
const project = (page: Page, name: string) =>
  page.getByRole('treeitem', { name, exact: true })

/** Runs a command of the palette by its name. */
async function runCommand(page: Page, name: string) {
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeHidden()
}

/** Opens a recent workspace from the Welcome tab. */
async function openRecent(page: Page, name: string) {
  await page.getByRole('tab', { name: 'Welcome', exact: true }).click()
  await page
    .getByRole('region', { name: 'Recent' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click()
}

test('a single folder remembers its hidden checkout on reload without a workspace file', async ({
  context,
}) => {
  const engine = new FakeEngine([api], [api])
  engine.startup.set('main', [])
  const page = await openWindow(context, engine, 'main')
  const tree = page.locator('[data-node-kind="worktree"]')
  const count = page.locator(
    '[data-node-kind="repository"] [data-pointer-target]',
  )
  await expect(tree).toBeVisible()
  await tree.locator('[data-pointer-target]').click()
  await expect(count).toHaveText('1')
  await page.reload()
  await expect(count).toHaveText('1')
  await expect(tree).toHaveCount(0)
  await count.click()
  await tree.locator('[data-pointer-target]').click()
  await expect(count).toHaveCount(0)
  await expect(tree).toBeVisible()
  expect(engine.files.size).toBe(0)
  expect(engine.answered).not.toContain('workspace.write')
})

test('a project that became a workspace keeps its terminals in its window', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [api])
  engine.startup.set('main', [])
  const first = await openWindow(context, engine, 'main')
  await expect(project(first, 'atlas-api')).toBeVisible()
  await runCommand(first, 'New terminal')
  await expect(terminalTab(first, 'T1')).toBeVisible()
  engine.picks.push(web, file)
  // The terminal keeps F1, so the File menu runs the command.
  await first.getByRole('menuitem', { name: 'File' }).click()
  await first
    .getByRole('menuitem', { name: /^Add project to workspace/ })
    .click()
  await expect(project(first, 'atlas-web')).toBeVisible()

  const second = await openWindow(context, engine, 'workbench-1')
  await openRecent(second, 'atlas-api')
  await expect
    .poll(
      async () =>
        engine.focused.includes('main') ||
        (await project(second, 'atlas-api').isVisible()),
    )
    .toBe(true)
  await expect(terminalTab(first, 'T1')).toBeVisible()
  await expect(terminalTab(second, 'T1')).toHaveCount(0)
  expect(engine.focused).toEqual(['main'])

  // Each window shows the name of its workspace, also to the system.
  await expect(first.getByRole('navigation', { name: 'Location' })).toHaveText(
    'atlas',
  )
  await expect(
    second.getByRole('navigation', { name: 'Location' }),
  ).toHaveCount(0)
  expect(Object.fromEntries(engine.titles)).toEqual({
    main: 'atlas - vvorkflow',
    'workbench-1': 'vvorkflow',
  })
})

// A workspace that the window only continues names no window in the
// Workspaces view, so a click switches back to it; another window sees it
// in another window (docs/architecture/workbench.md, "Workspaces view").
test('the Workspaces view switches back to a workspace that the window continues', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [api])
  engine.startup.set('main', [])
  const first = await openWindow(context, engine, 'main')
  await expect(project(first, 'atlas-api')).toBeVisible()
  await runCommand(first, 'New terminal')
  await expect(terminalTab(first, 'T1')).toBeVisible()
  engine.picks.push(web, file)
  await first.getByRole('menuitem', { name: 'File' }).click()
  await first
    .getByRole('menuitem', { name: /^Add project to workspace/ })
    .click()
  await expect(project(first, 'atlas-web')).toBeVisible()
  expect(engine.owners.get('main')).toEqual([file, api])

  const row = (page: Page, name: string) =>
    page
      .getByRole('listbox', { name: 'Local engine' })
      .getByRole('option', { name: new RegExp(`^${name}`) })
  await first.getByRole('tab', { name: 'Workspaces' }).click()
  await expect(row(first, 'atlas ')).toContainText('open in this window')
  await expect(row(first, 'atlas ')).toHaveAttribute('aria-current', 'true')
  await expect(row(first, 'atlas-api')).toContainText('1 terminal')
  await expect(row(first, 'atlas-api')).not.toContainText('window')
  await expect(row(first, 'atlas-api')).not.toHaveAttribute('aria-current')

  const second = await openWindow(context, engine, 'workbench-1')
  await second.getByRole('tab', { name: 'Workspaces' }).click()
  await expect(row(second, 'atlas-api')).toContainText('open in another window')
  await row(second, 'atlas-api').click()
  await expect.poll(() => engine.focused).toEqual(['main'])

  await row(first, 'atlas-api').click()
  await expect(first.getByRole('navigation', { name: 'Location' })).toHaveText(
    'atlas-api',
  )
  await expect(row(first, 'atlas-api')).toContainText('open in this window')
})

test('a workspace file keeps the terminals of its saved tabs in its window', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [file])
  engine.files.set(file, { projects: [api, web], settings: {}, version: 1 })
  engine.sessions.push({
    id: 'session-kept',
    title: 'Kept',
    folder: api,
    columns: 80,
    rows: 24,
    workspace: api,
  })
  engine.states.set(file, {
    groups: [{ tabs: [{ kind: 'terminal', sessionId: 'session-kept' }] }],
  })
  engine.startup.set('main', [])
  const first = await openWindow(context, engine, 'main')
  await expect(terminalTab(first, 'Kept')).toBeVisible()

  const second = await openWindow(context, engine, 'workbench-1')
  engine.recent.push(api)
  await openRecent(second, 'atlas-api')
  await expect
    .poll(
      async () =>
        engine.focused.includes('main') ||
        (await project(second, 'atlas-api').isVisible()),
    )
    .toBe(true)
  await expect(terminalTab(first, 'Kept')).toBeVisible()
  await expect(terminalTab(second, 'Kept')).toHaveCount(0)
})

for (const destination of ['Welcome', 'workspace']) {
  test(`Retry on ${destination} restores sessions without reopening a workspace`, async ({
    context,
  }) => {
    const welcome = destination === 'Welcome'
    const engine = new FakeEngine([api], welcome ? [] : [file])
    engine.startup.set('main', [])
    engine.files.set(file, { projects: [api], settings: {}, version: 1 })
    engine.states.set(file, {
      groups: [{ tabs: [{ kind: 'terminal', sessionId: 'session-kept' }] }],
    })
    engine.sessions.push({
      id: 'session-kept',
      title: 'Kept',
      folder: api,
      columns: 80,
      rows: 24,
      workspace: welcome ? undefined : api,
    })
    engine.refusals.set('session.list', {
      code: 'unavailable',
      message: 'The earlier engine did not answer.',
    })
    const page = await openWindow(context, engine, 'main')
    const notice = page.locator('[data-slot="status-notice"]')
    await expect(notice).toContainText(
      'Could not restore terminal sessions. The earlier engine did not answer.',
    )
    engine.refusals.delete('session.list')
    await notice.getByRole('button', { name: 'Retry' }).click()
    await expect(notice).not.toContainText(
      'Could not restore terminal sessions.',
    )
    if (welcome)
      await expect(
        page.getByRole('region', { name: 'Terminals' }),
      ).toContainText('Kept')
    else {
      await expect(terminalTab(page, 'Kept')).toBeVisible()
      expect(engine.owners.get('main')).toContain(api)
    }
    expect(
      engine.answered.filter(
        (method) => method === 'workspace.resume' || method === 'session.list',
      ),
    ).toEqual(['workspace.resume', 'session.list', 'session.list'])
  })
}

test('a terminal of a window with no workspace stays in that window', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web])
  const empty = await openWindow(context, engine, 'workbench-1')
  await expect(
    empty.getByRole('tab', { name: 'Welcome', exact: true }),
  ).toBeVisible()
  await runCommand(empty, 'New terminal')
  await expect(terminalTab(empty, 'T1')).toBeVisible()
  expect(engine.sessions.map(({ workspace }) => workspace)).toEqual([undefined])

  // The projects root itself is the project of the other window.
  engine.startup.set('main', [fakeRoot])
  const other = await openWindow(context, engine, 'main')
  await expect(project(other, 'projects')).toBeVisible()
  await expect(terminalTab(other, 'T1')).toHaveCount(0)
  await expect(terminalTab(empty, 'T1')).toBeVisible()
})

test('New terminal starts in the project that the user views', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [file])
  engine.files.set(file, { projects: [api, web], settings: {}, version: 1 })
  engine.startup.set('main', [])
  const page = await openWindow(context, engine, 'main')
  await expect(project(page, 'atlas-web')).toBeVisible()

  expect(
    engine.answered.filter((method) =>
      [
        'workspace.resume',
        'folder.open',
        'session.list',
        'workspace.recent',
      ].includes(method),
    ),
  ).toEqual(['workspace.resume'])
  await project(page, 'atlas-web').click()
  await runCommand(page, 'New terminal')
  await expect(terminalTab(page, 'T1')).toBeVisible()
  await project(page, 'atlas-api').click()
  await runCommand(page, 'New terminal')
  await expect(terminalTab(page, 'T2')).toBeVisible()
  expect(engine.sessions.map(({ folder }) => folder)).toEqual([web, api])
})

test('a folder of the command line opens when the engine refuses the recent workspaces', async ({
  context,
}) => {
  // A new engine can miss its start time under load: the folder opens with
  // no answer of `workspace.recent`.
  const engine = new FakeEngine([api, web], [api])
  engine.startup.set('main', [web])
  engine.refusals.set('workspace.recent', {
    code: 'unavailable',
    message: 'The engine did not start in time.',
  })
  const page = await openWindow(context, engine, 'main')
  await expect(project(page, 'atlas-web')).toBeVisible()
  await expect(project(page, 'atlas-api')).toHaveCount(0)
})

test('a failed reopen of the last workspace shows in the status bar, and Retry reopens it', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [api])
  engine.startup.set('main', [])
  engine.refusals.set('workspace.resume', {
    code: 'unavailable',
    message: 'The engine did not start in time.',
  })
  const page = await openWindow(context, engine, 'main')
  const notice = page.locator('[data-slot="status-notice"]')
  await expect(notice).toContainText(
    'The last workspace did not reopen. The engine did not start in time.',
  )
  await expect(project(page, 'atlas-api')).toHaveCount(0)
  engine.refusals.delete('workspace.resume')
  await notice.getByRole('button', { name: 'Retry' }).click()
  await expect(project(page, 'atlas-api')).toBeVisible()
  // The place of the notice stays, so the layout does not move.
  await expect(notice).not.toContainText('did not reopen')
})

test('a project that the user opens before the answer of a Retry stays', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [api])
  engine.startup.set('main', [])
  engine.refusals.set('workspace.resume', {
    code: 'unavailable',
    message: 'The engine did not start in time.',
  })
  const page = await openWindow(context, engine, 'main')
  const notice = page.locator('[data-slot="status-notice"]')
  await expect(notice).toContainText('The last workspace did not reopen.')
  engine.refusals.delete('workspace.resume')
  let release = () => {}
  engine.holds.set(
    'resume.last',
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  const recent = () =>
    engine.answered.filter((method) => method === 'workspace.resume').length
  const before = recent()
  await notice.getByRole('button', { name: 'Retry' }).click()
  await page
    .getByRole('region', { name: 'Projects' })
    .getByRole('button', { name: /^atlas-web/ })
    .click()
  await expect(project(page, 'atlas-web')).toBeVisible()
  engine.holds.delete('resume.last')
  release()
  // The held answer of the Retry comes after the open of the user, and the
  // window then has the time to act on it.
  await expect.poll(recent).toBeGreaterThan(before + 1)
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)))
  expect(engine.recent[0]).toBe(web)
  await expect(project(page, 'atlas-web')).toBeVisible()
  await expect(project(page, 'atlas-api')).toHaveCount(0)
})
test('a change of the workspace during a slow start leaves no terminal in the previous one', async ({
  context,
}) => {
  const engine = new FakeEngine([api, web], [api, web])
  engine.startup.set('main', [])
  const page = await openWindow(context, engine, 'main')
  await expect(project(page, 'atlas-api')).toBeVisible()
  let release = () => {}
  engine.holds.set(
    'session.create',
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  await runCommand(page, 'New terminal')
  await openRecent(page, 'atlas-web')
  await expect(project(page, 'atlas-web')).toBeVisible()
  release()
  await expect.poll(() => engine.created).toBe(1)
  await expect
    .poll(() => engine.sessions.filter(({ workspace }) => workspace === api))
    .toEqual([])
  await expect(terminalTab(page, 'T1')).toHaveCount(0)
})
// A closed view keeps its rows without connecting to saved peers.
test('only a visible Workspaces view asks saved engines and switches to a remote row', async ({
  context,
}) => {
  const engine = new FakeEngine([api], [api])
  engine.startup.set('main', [])
  const page = await openWindow(context, engine, 'main')
  await expect(project(page, 'atlas-api')).toBeVisible()
  expect(engine.savedReads).toBe(0)
  const view = page.getByRole('tab', { name: 'Workspaces' })
  const remote = page.getByRole('listbox', { name: 'Build box' })
  await view.click()
  await expect(remote).toBeVisible()
  expect(engine.savedReads).toBe(1)
  await view.click()
  await expect(remote).toBeHidden()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
  })
  await view.click()
  await expect(remote).toBeVisible()
  expect(engine.savedReads).toBe(2)
  // A hidden webview can still receive focus notifications.
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        value: hidden,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await hide(true)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
  })
  await hide(false)
  await expect.poll(() => engine.savedReads).toBe(3)
  // A terminal reads the list of the windows again, and asks no more.
  await runCommand(page, 'New terminal')
  await expect.poll(() => engine.savedReads).toBeGreaterThan(3)
  await remote.getByRole('option', { name: /^runner/ }).click()
  await expect
    .poll(() => engine.switched)
    .toEqual({
      engine: 'build',
      key: '/srv/ci/runner',
      path: '/srv/ci/runner',
    })
})

test('two warm windows keep rows and counts from first paint and reject a removed row', async ({
  context,
}) => {
  const engine = new FakeEngine([api], [api])
  engine.warm = true
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  engine.holds.set('list.build', held)
  engine.holds.set('list.local', held)
  await context.addInitScript(() => {
    const frames: boolean[] = []
    Object.assign(window, { listFrames: frames })
    const sample = () => {
      const view = document.querySelector(
        '[role="tabpanel"][aria-label="Workspaces"]',
      )
      if (!view) return
      const rows = [...view.querySelectorAll('[role="option"]')]
      frames.push(
        rows.length === 2 &&
          rows[0].textContent?.includes('atlas-api') === true &&
          rows[1].textContent?.includes('runner') === true &&
          [...view.querySelectorAll('h3')].every((header) =>
            header.textContent?.endsWith('1'),
          ) &&
          !view.querySelector('[aria-busy="true"],.animate-spin') &&
          !/Checking…|Refreshing|Reading workspaces/.test(
            view.textContent ?? '',
          ),
      )
    }
    new MutationObserver(sample).observe(document, {
      childList: true,
      subtree: true,
    })
    function frame() {
      sample()
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  try {
    for (const label of ['main', 'second']) {
      const page = await openWindow(context, engine, label)
      const row = page.getByRole('option', { name: /^runner/ })
      await expect(row).toBeVisible()
      const view = page.getByRole('tab', { name: 'Workspaces' })
      await view.click()
      await expect(row).toBeHidden()
      await view.click()
      await expect(row).toBeVisible()
      const frames = await page.evaluate(
        () => (window as Window & { listFrames?: boolean[] }).listFrames,
      )
      expect(frames?.length).toBeGreaterThan(1)
      expect(frames?.every(Boolean)).toBe(true)
      if (label === 'second') {
        await row.click()
        expect(engine.switched).toBeUndefined()
        engine.remoteRows = []
        release()
        await expect(row).toHaveCount(0)
        await expect(page.locator('footer[aria-label="Status"]')).toContainText(
          'no longer a recent workspace',
        )
        expect(engine.switched).toBeUndefined()
      }
    }
    expect(engine.bootstraps).toBe(2)
  } finally {
    release()
  }
})

test('warm engine facts and local inventory paint before live answers and never authorize actions', async ({
  context,
}) => {
  const engine = new FakeEngine([api], [api])
  engine.warmAgents = true
  engine.startup.set('main', [api])
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  for (const method of [
    'hello',
    'agent_home',
    'agent.list',
    'agent.usage',
    'session.profiles',
    'local_access',
  ])
    engine.holds.set(method, held)
  await context.addInitScript(() => {
    const frames: boolean[] = []
    Object.assign(window, { agentFrames: frames })
    const sample = () => {
      const view = document.querySelector(
        '[role="tabpanel"][aria-label="Agents"]',
      )
      if (
        !view ||
        !document.querySelector(
          '[role="tab"][aria-label="Agents"][aria-selected="true"]',
        )
      )
        return
      frames.push(
        !!document.querySelector('footer [title="Engine vwarm"]') &&
          !!view.textContent?.includes('CLAUDE.md') &&
          !!view.textContent?.includes('Claude Code') &&
          !!view.textContent?.includes('0% left') &&
          !!view.textContent?.includes('Stale as of') &&
          !/Checking…|Usage unavailable|No user instructions|Reading user instructions/.test(
            view.textContent ?? '',
          ) &&
          !view.querySelector('[aria-busy="true"],.animate-spin'),
      )
    }
    new MutationObserver(sample).observe(document, {
      subtree: true,
      childList: true,
    })
    function frame() {
      sample()
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  try {
    const page = await openWindow(context, engine, 'main')
    const file = page.getByRole('button', { name: /CLAUDE\.md/ })
    await expect(file).toBeDisabled()
    const agents = page.getByRole('tab', { name: 'Agents' })
    await agents.click()
    await expect(file).toBeHidden()
    await agents.click()
    await expect(file).toBeDisabled()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const categories = page.getByRole('navigation', {
      name: 'Settings categories',
    })
    await categories.getByRole('button', { name: 'Terminal' }).click()
    await expect(
      page.getByText('Default (cached shell)', { exact: true }),
    ).toBeVisible()
    await categories.getByRole('button', { name: 'Agents' }).click()
    await expect(page.getByPlaceholder('/usr/bin/claude')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Start Claude Code' }),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Uninstall Pager for Claude Code' }),
    ).toBeDisabled()
    await page.getByRole('button', { name: 'Engine', exact: true }).click()
    const access = page.getByRole('switch', { name: 'Remote connections' })
    await expect(access).toBeChecked()
    await expect(access).toBeDisabled()
    await expect(page.getByText('Checking local engine…')).toHaveCount(0)
    const frames = await page.evaluate(
      () => (window as Window & { agentFrames?: boolean[] }).agentFrames ?? [],
    )
    expect(frames.length).toBeGreaterThan(1)
    expect(frames.every(Boolean)).toBe(true)
    expect(engine.bootstraps).toBe(1)
    expect(engine.homeReads).toBe(1)
    release()
    await expect(file).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Agents' })).toContainText(
      '25% left',
    )
    await expect(page.getByRole('button', { name: /AGENTS\.md/ })).toBeEnabled()
    await expect(access).not.toBeChecked()
    await expect(page.locator('footer [title="Engine v0.0.0"]')).toBeVisible()
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(
      page.getByRole('button', {
        name: 'Install Pager for Claude Code',
        exact: true,
      }),
    ).toBeEnabled()
  } finally {
    release()
  }
})
