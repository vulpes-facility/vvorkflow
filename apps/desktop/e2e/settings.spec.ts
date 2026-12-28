import { expect, test, type Page } from '@playwright/test'
import { tabToControl } from './keyboard.js'
import { audit } from './screen-checks.js'

// The settings (docs/architecture.md, "Tools", "Settings").
declare global {
  interface Window {
    keptSettings?: {
      colorTheme: string
      pagerAgentGrouping?: string
      hotkeys?: Record<string, string>
      stopEngineWhenIdle?: boolean
      terminalScreenReader: boolean
      terminalProfile: string | null
      externalTerminal: string | null
    }
    layerProfiles?: Record<string, string | null>
    startedIn?: (string | null)[]
  }
}

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

test('scrolling through all settings keeps the editor tabs and category navigation in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1420, height: 570 })
  await page.goto(story('settings-tab'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const tab = page.getByRole('tab', { name: 'Settings', exact: true })
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  await nav.getByRole('button', { name: 'All settings' }).click()
  const theme = page.getByRole('group', { name: 'Color theme' })
  const search = page.getByLabel('Search settings')
  const positions = async () =>
    Promise.all(
      [tab, nav, search].map((item) =>
        item.evaluate((node) => node.getBoundingClientRect().top),
      ),
    )
  const before = await positions()
  await theme.hover()
  await page.mouse.wheel(0, 2400)
  await expect(theme).not.toBeInViewport()
  // Excess scroll input must not reach the group that owns the tab strip.
  await page.mouse.wheel(0, 600)
  await expect(tab).toBeInViewport()
  expect(await positions()).toEqual(before)
  expect(
    await tab.evaluate((node) => {
      const view = node.closest('.dv-view')!
      return view.scrollHeight - view.clientHeight
    }),
  ).toBe(0)
})

test('a press on the Settings tab gives the focus to its content area, which the arrow keys scroll without a change of the theme', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1420, height: 570 })
  await page.goto(story('settings-tab'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  await nav.getByRole('button', { name: 'All settings' }).click()
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  const content = page
    .getByRole('tabpanel', { name: 'Settings', exact: true })
    .getByRole('region', { name: 'Settings', exact: true })
  await expect(content).toBeFocused()
  const scrolled = () => content.evaluate((element) => element.scrollTop)
  expect(await scrolled()).toBe(0)
  // In WebKit a down and up in the same frame can leave the content at
  // the top. Release the key as soon as scrolling starts.
  await page.keyboard.down('ArrowDown')
  try {
    await expect.poll(scrolled).toBeGreaterThan(0)
  } finally {
    await page.keyboard.up('ArrowDown')
  }
  // Chromium drops a key that comes as its smooth scroll ends, so wait until
  // the scroll stops.
  let after = -1
  await expect
    .poll(async () => {
      const now = await scrolled()
      const stopped = now > 0 && now === after
      after = now
      return stopped
    })
    .toBe(true)
  await page.keyboard.press('PageDown')
  await expect.poll(scrolled).toBeGreaterThan(after)
  await page.keyboard.press('ArrowRight')
  await expect(
    page
      .getByRole('group', { name: 'Color theme' })
      .getByRole('radio', { name: 'System' }),
  ).toBeChecked()
  expect(
    await page.evaluate(() => window.keptSettings?.colorTheme ?? 'system'),
  ).toBe('system')
  await expect(content).toBeFocused()
})

test('the Settings button opens the Settings tab, and a change is kept at once', async ({
  page,
}) => {
  await page.goto(story('settings-tab'))
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(
    page.getByRole('tab', { name: 'Settings', exact: true }),
  ).toBeVisible()
  const theme = page.getByRole('group', { name: 'Color theme' })
  await expect(theme.getByRole('radio', { name: 'System' })).toBeChecked()
  // The content area takes the focus, so that an arrow key scrolls it and
  // does not change the theme.
  await expect(
    page
      .getByRole('tabpanel', { name: 'Settings', exact: true })
      .getByRole('region', { name: 'Settings', exact: true }),
  ).toBeFocused()
  const results = await audit(page).include('.dv-content-container').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await theme.getByRole('radio', { name: 'Light' }).check()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.colorTheme))
    .toBe('light')
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  await expect(nav.getByRole('button', { name: 'Appearance' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(
    page.getByRole('group', { name: 'Engine connections' }),
  ).toBeHidden()
  await expect(page.getByLabel('File extension')).toBeHidden()
  await nav.getByRole('button', { name: 'Terminal' }).click()
  const reader = page.getByRole('switch', {
    name: 'Terminal screen reader mode',
  })
  await expect(reader).toHaveAccessibleDescription(/for screen readers/)
  await reader.click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.terminalScreenReader))
    .toBe(true)

  // The terminal profile offers the profiles of the engine.
  const profile = page.getByRole('button', { name: 'Terminal profile' })
  await expect(profile).toHaveAccessibleDescription(/shell of a new terminal/)
  await profile.click()
  await expect(page.getByRole('option')).toHaveText([
    'Default (zsh)',
    'zsh',
    'bash',
    'sh',
  ])
  await page.getByRole('option', { name: 'bash' }).click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.terminalProfile))
    .toBe('bash')
  await profile.click()
  await page.getByRole('option', { name: 'Default (zsh)' }).click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.terminalProfile))
    .toBe(null)

  // The external terminal offers the apps that the operating system names.
  const app = page.getByRole('button', { name: 'External terminal' })
  await expect(app).toHaveAccessibleDescription(/Open in external terminal/)
  await app.click()
  await expect(page.getByRole('option')).toHaveText([
    'Default (iTerm)',
    'iTerm',
    'Terminal',
  ])
  await page.getByRole('option', { name: 'Terminal', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.externalTerminal))
    .toBe('com.apple.Terminal')
})

test('the local engine can stop as soon as it becomes idle', async ({
  page,
}) => {
  await page.goto(story('settings-tab'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Search settings' })
    .fill('background')
  const idle = page.getByRole('switch', {
    name: 'Stop the local engine when idle',
  })
  await expect(idle).not.toBeChecked()
  await expect(idle).toHaveAccessibleDescription(
    /all terminals end.*remote access stay on/,
  )
  await idle.click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.stopEngineWhenIdle))
    .toBe(true)
  await idle.click()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.stopEngineWhenIdle))
    .toBe(false)
})

test('a terminal keeps its text for screen readers when the setting is on', async ({
  page,
}) => {
  await page.goto(story('terminal-screen-reader'))
  await expect(page.locator('.xterm-accessibility').first()).toBeAttached()
})

test('the terminal profile has a control for the app, the workspace, and each project', async ({
  page,
}) => {
  await page.goto(story('settings-layers'))
  await page.getByRole('button', { name: 'Settings' }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Terminal' })
    .click()
  const group = page.getByRole('group', { name: 'Terminal profile' })
  await expect(
    group.getByRole('button', { name: 'Workspace vvorkflow' }),
  ).toBeHidden()
  await group.getByText('Workspace and project profiles').click()
  await expect(group).toHaveAccessibleDescription(/project, workspace or app/)
  const app = group.getByRole('button', { name: 'App' })
  const workspace = group.getByRole('button', { name: 'Workspace vvorkflow' })
  const project = group.getByRole('button', { name: 'Project vvorkflow' })
  await app.click()
  await expect(page.getByRole('option')).toHaveText([
    'Default (zsh)',
    'zsh',
    'bash',
    'sh',
  ])
  await page.keyboard.press('Escape')
  await workspace.click()
  await expect(page.getByRole('option')).toHaveText([
    'Not set',
    'zsh',
    'bash',
    'sh',
  ])
  await page.keyboard.press('Escape')
  await expect(project).toHaveText('bash')
  await expect(
    group.getByRole('button', { name: 'Project atlas-api' }),
  ).toHaveText('Not set')
  const results = await audit(page).include('.dv-content-container').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await workspace.click()
  await page.getByRole('option', { name: 'sh', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => window.layerProfiles?.workspace))
    .toBe('sh')
  await expect(workspace).toHaveText('sh')
  await project.click()
  await page.getByRole('option', { name: 'Not set' }).click()
  await expect
    .poll(() =>
      page.evaluate(() => window.layerProfiles?.['project-vvorkflow']),
    )
    .toBe(null)
  await expect(project).toHaveText('Not set')
})

test('settings filters keep a draft and search across categories', async ({
  page,
}) => {
  await page.goto(story('settings-layers'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  const search = page.getByRole('textbox', { name: 'Search settings' })
  const extension = page.getByLabel('File extension')
  await nav.getByRole('button', { name: 'Editor' }).click()
  await extension.fill('.draft')
  await expect(
    page.getByRole('group', { name: 'Terminal profile' }),
  ).toBeHidden()
  await search.fill('atlas-api')
  await expect(
    page.getByRole('button', { name: 'Project atlas-api' }),
  ).toBeVisible()
  await expect(
    page.getByRole('switch', { name: 'Terminal screen reader mode' }),
  ).toBeHidden()
  await search.fill('unmatched entry')
  await expect(page.getByText('No matching settings.')).toBeVisible()
  await search.press('Escape')
  await expect(search).toBeFocused()
  await expect(nav.getByRole('button', { name: 'Editor' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(extension).toHaveValue('.draft')
  await search.fill('hotkey')
  const hotkeys = page.getByRole('table', { name: 'Hotkeys' })
  await expect(hotkeys).toBeVisible()
  await search.fill('keyboard shortcuts')
  await expect(hotkeys).toBeVisible()
  await page.getByRole('button', { name: 'Clear settings search' }).click()
  await expect(search).toBeFocused()
  await expect(nav.getByRole('button', { name: 'Editor' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(extension).toHaveValue('.draft')
})

// One command has one name: Hotkeys shows the name that the palette and the
// menus show.
test('Hotkeys shows the name of each command as the palette shows it', async ({
  page,
}) => {
  // The palette lists only commands that can run on the active tab.
  const namesInPalette = async () => {
    await page.keyboard.press('Meta+Shift+p')
    const options = page
      .getByRole('listbox', { name: 'Commands' })
      .getByRole('option')
    await expect(options.first()).toBeVisible()
    const names = await options.evaluateAll((all) =>
      all.map((option) => option.firstElementChild?.textContent ?? ''),
    )
    await page.keyboard.press('Escape')
    return names
  }
  await page.goto(story('terminal-screen-reader'))
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  const terminal = await namesInPalette()
  expect(terminal).toContain('Clear terminal')

  // The group size commands need a split.
  await page.goto(story('split-file'))
  await expect(page.getByRole('textbox', { name: 'scratch.md' })).toHaveCount(2)
  const split = await namesInPalette()
  expect(split).toContain('Reset editor group sizes')
  expect(split).toContain('Toggle maximized editor group')

  await page.goto(story('all-commands'))
  const readme = page.getByRole('treeitem', { name: /^README\.md/ }).first()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  // A closed tab makes Reopen closed tab available.
  await readme.press('Meta+ArrowDown')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Meta+w')
  await expect(editor).toHaveCount(0)
  // A single click opens a preview so that Keep tab open is available.
  await readme.click()
  await expect(editor).toBeFocused()
  await expect(
    page.getByRole('tab', { name: 'README.md, preview', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  const markdown = await namesInPalette()
  expect(markdown).not.toContain('Clear terminal')
  const palette = new Set([...markdown, ...terminal, ...split])

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Hotkeys' }).click()
  const hotkeys = await page
    .getByRole('table', { name: 'Hotkeys' })
    .getByRole('rowheader')
    .allTextContents()
  expect(hotkeys).toContain('Clear terminal')
  expect(hotkeys.filter((name) => !palette.has(name))).toEqual([])
})

test('Hotkeys filters the table by command or key and edits the matching row', async ({
  page,
}) => {
  await page.goto(story('settings-hotkeys'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Hotkeys' }).click()
  const table = page.getByRole('table', { name: 'Hotkeys' })
  const search = page.getByRole('textbox', { name: 'Search hotkeys' })
  await expect(table.getByRole('columnheader')).toHaveText([
    'Command',
    'Hotkey',
  ])
  await expect(
    page.getByRole('button', { name: /Shortcut command/ }),
  ).toHaveCount(0)
  const rows = table.getByRole('rowheader')
  const change = table.getByRole('textbox', {
    name: 'Hotkey for Change language mode',
  })
  const palette = table.getByRole('textbox', {
    name: 'Hotkey for Command palette',
  })
  await expect(change).toHaveValue('')
  await expect(palette).toHaveValue('⇧⌘P')
  await search.fill('cmd+shift+p')
  await expect(rows).toHaveText(['Command palette'])
  await search.fill('⇧⌘P')
  await expect(rows).toHaveText(['Command palette'])
  await search.fill('LANG mode')
  await expect(rows).toHaveText(['Change language mode'])
  await change.press('Meta+Shift+p')
  await expect(change).toHaveAccessibleDescription(
    /reserved for Command palette/,
  )
  await expect(change).toHaveValue('')
  await change.press('Meta+Shift+l')
  await expect(change).toHaveValue('⇧⌘L')
  await expect(change).toBeFocused()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.hotkeys))
    .toEqual({
      'language-mode': 'mod+shift+l',
    })
  await search.fill('Command + Shift + L')
  await expect(rows).toHaveText(['Change language mode'])
  await table
    .getByRole('button', { name: 'Reset hotkey for Change language mode' })
    .click()
  await expect(change).toBeFocused()
  await expect(change).toHaveValue('')
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.hotkeys))
    .toEqual({})
  await search.fill('unknown command')
  await expect(table.getByRole('status')).toHaveText('No matching hotkeys.')
  await search.press('Escape')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await expect(palette).toHaveValue('⇧⌘P')
  await expect(change).toHaveAttribute('placeholder', 'Unassigned')
  await search.fill('line')
  await page.getByRole('button', { name: 'Clear hotkeys search' }).click()
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await expect(
    page.getByRole('button', { name: 'Hotkeys', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
})

test('the compact settings picker works at 320 pixels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.goto(story('settings-layers'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const picker = page.getByRole('button', { name: /Settings category/ })
  await picker.click()
  await page.getByRole('option', { name: 'Terminal', exact: true }).click()
  await expect(page.getByRole('group', { name: 'Color theme' })).toBeHidden()
  const group = page.getByRole('group', { name: 'Terminal profile' })
  await group.getByText('Workspace and project profiles').click()
  await expect(group.getByText('Uses Default (zsh)')).toHaveCount(2)
  await group.getByRole('button', { name: 'Workspace vvorkflow' }).click()
  await page.getByRole('option', { name: 'sh', exact: true }).click()
  await expect(group.getByText('Uses Workspace (sh)')).toBeVisible()
  await picker.click()
  await page.getByRole('option', { name: 'All settings' }).click()
  await expect(page.getByRole('group', { name: 'Color theme' })).toBeVisible()
  const overflow = await page
    .locator('.dv-content-container')
    .evaluateAll((nodes) =>
      nodes.flatMap((node) =>
        [node, ...node.querySelectorAll('*')]
          .filter(
            (el) =>
              el.clientWidth > 0 &&
              el.scrollWidth > el.clientWidth + 1 &&
              ['scroll', 'auto'].includes(getComputedStyle(el).overflowX),
          )
          .map((el) => el.className),
      ),
    )
  expect(overflow).toEqual([])
})

test('peer connections start off, grant only selected permissions and can be revoked', async ({
  page,
}) => {
  await page.goto(story('settings-tab'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(
    page.getByRole('switch', { name: 'Remote connections' }),
  ).toHaveCount(0)
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Engine' })
    .click()
  const connections = page.getByRole('group', { name: 'Engine connections' })
  const group = connections.getByRole('region', { name: 'Peer connections' })
  await expect(
    group.getByRole('button', { name: 'Allow pairing' }),
  ).toHaveCount(0)
  const toggle = group.getByRole('switch', { name: 'Remote connections' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  const dialog = page.getByRole('dialog')
  const network = dialog.getByLabel('Local IP address and port')
  await expect(network).toBeFocused()
  await network.selectOption('')
  await expect(dialog.getByRole('button', { name: 'Turn on' })).toBeDisabled()
  await dialog.getByRole('textbox').fill('100.64.0.9:7890')
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
  await expect(toggle).not.toBeChecked()
  await toggle.press('Space')
  await expect(network).toHaveValue('100.64.0.2:7879')
  await network.selectOption('')
  await dialog.getByLabel('Custom IP address and port').fill('100.64.0.7:7890')
  await network.selectOption('100.64.0.2:7879')
  await expect(dialog.getByLabel('Custom IP address and port')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Turn on' }).click()
  await expect(toggle).toBeFocused()
  await expect(group.getByLabel('Connection address')).toHaveValue(
    'wss://100.64.0.2:7879',
  )
  await group.getByRole('button', { name: 'Allow pairing' }).click()
  await expect(group.getByText('8501 1934')).toBeVisible()
  await expect(
    connections.getByRole('button', { name: 'Pair a device' }),
  ).toHaveCount(0)
  await expect(group.getByLabel('Pager', { exact: true })).not.toBeChecked()
  await group.getByLabel('Pager', { exact: true }).check()
  await expect(group.getByLabel('Run terminals')).not.toBeChecked()
  await group.getByRole('button', { name: 'Codes match' }).click()
  await connections.getByRole('button', { name: 'Manage permissions' }).click()
  await dialog.getByLabel('Read files').check()
  await dialog.getByRole('button', { name: 'Save permissions' }).click()
  await expect(connections.getByText('Pager, Read files')).toBeVisible()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(
    connections.getByRole('button', { name: 'Manage permissions' }),
  ).toHaveCount(0)
  await toggle.click()
  await dialog.getByRole('button', { name: 'Turn on' }).click()
  const forget = connections.getByRole('button', { name: 'Remove 100.64.0.8' })
  await forget.click()
  await expect(dialog).toHaveAccessibleName('Forget 100.64.0.8?')
  await page.keyboard.press('Escape')
  await expect(forget).toBeFocused()
  await forget.click()
  await dialog.getByRole('button', { name: 'Forget device' }).click()
  await expect(
    connections
      .getByRole('listitem')
      .last()
      .getByRole('button', { name: 'Remove Build box' }),
  ).toBeFocused()
  await expect(connections.getByText('100.64.0.8')).toHaveCount(0)
})

test('a closing category picker cannot take keystrokes from the new hotkey field', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story('settings-hotkeys-reflow-320'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /Settings category/ }).click()
  // Hold the exit animation. Move focus in the same turn as the choice,
  // before the popup's queued focus restoration runs on the next frame.
  await page.addStyleTag({
    content:
      '[data-slot="dialog-content"][data-closed] {animation-play-state:paused!important}',
  })
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const input = document.querySelector<HTMLInputElement>(
        '[aria-label="Hotkey for Change language mode"]',
      )
      if (!input) return
      observer.disconnect()
      queueMicrotask(() => input.focus())
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await page.getByRole('option', { name: 'Hotkeys' }).click()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
  await expect(
    page.locator('[data-slot="dialog-content"][data-closed]'),
  ).toHaveCount(1)
  await page.keyboard.press('Control+Alt+Shift+k')
  const input = page.getByRole('textbox', {
    name: 'Hotkey for Change language mode',
  })
  await expect(input).toHaveValue('Ctrl+Alt+Shift+K')
  await page.evaluate(() =>
    document
      .querySelector('[data-slot=dialog-content][data-closed]')
      ?.getAnimations()
      .forEach((animation) => animation.finish()),
  )
  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0)
  await expect(input).toBeFocused()
})

for (const kind of ['dialog', 'palette', 'menu bar', 'context menu']) {
  test(
    'the closing ' + kind + ' releases keyboard input to Settings',
    async ({ page }) => {
      await page.goto(story('settings-hotkeys-reflow-320'))
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const next = page.getByLabel('Search settings')
      await expect(next).toBeVisible()
      if (kind === 'dialog') {
        // New project has no key: the palette opens its dialog, and closes
        // before the check.
        await page.keyboard.press('F1')
        await page
          .getByRole('combobox', { name: 'Command' })
          .fill('new project')
        await page.keyboard.press('Enter')
        await expect(
          page.getByRole('dialog', { name: 'New project' }),
        ).toBeVisible()
        await expect(page.locator('[data-focus-owner]')).toHaveCount(1)
      }
      await page.addStyleTag({
        content:
          '[data-focus-owner][data-closed] {animation-play-state:paused!important}',
      })
      if (kind === 'palette') await page.keyboard.press('F1')
      else if (kind === 'menu bar')
        await page
          .getByRole('menubar')
          .getByRole('menuitem', { name: 'File' })
          .click()
      else if (kind === 'context menu') await next.click({ button: 'right' })
      const popup = page.locator('[data-focus-owner]')
      await expect(popup).toHaveAttribute('data-open', '')
      await page.keyboard.press('Escape')
      await expect(popup).toHaveAttribute('data-closed', '')
      await next.focus()
      // A delayed focus request must have no effect while the exit animation runs.
      await popup.evaluate((el: HTMLElement) => el.focus())
      await page.keyboard.type('theme')
      await expect(next).toHaveValue('theme')
      await popup.evaluate((el) =>
        el.getAnimations().forEach((animation) => animation.finish()),
      )
      await expect(popup).toHaveCount(0)
      await expect(next).toBeFocused()
    },
  )
}

// Settings > Agents and Settings > Plugins, on the stories of the agents
// (docs/architecture/workbench.md, "Agents" and "Settings").

/** Opens the Agents category of Settings. */
async function settingsAgents(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Search settings')).toBeVisible()
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
}

/** Opens the Plugins category of Settings, with the list of the plugins. */
async function settingsPlugins(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Search settings')).toBeVisible()
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Refresh plugins' }),
  ).toBeVisible()
}

async function configureCodex(page: Page) {
  await settingsAgents(page)
  const codex = page.getByRole('group', { name: 'Codex', exact: true })
  await codex.getByLabel('Path', { exact: true }).fill('/custom/codex')
  await codex.getByRole('button', { name: 'Save', exact: true }).click()
}

test('agent paths can be configured and reset without starting a terminal', async ({
  page,
}) => {
  await page.goto(story('agents'))
  const form = page.getByRole('group', { name: 'Antigravity', exact: true })
  const program = form.getByLabel('Path', { exact: true })
  const args = form.getByLabel('Arguments', { exact: true })
  await settingsAgents(page)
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
  await page.getByRole('tab', { name: 'Explorer' }).click()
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
  await expect(program).toHaveValue('')
  await expect(page.getByRole('tab', { name: /terminal/i })).toHaveCount(0)
})

test('Start combines the executable with a single line of shell arguments only on click', async ({
  page,
}) => {
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  await page.goto(story('agents'))
  // A file tab of the current worktree makes it the viewed worktree.
  await page.getByRole('treeitem', { name: /^AGENTS\.md/ }).dblclick()
  await expect(page.getByRole('textbox', { name: 'AGENTS.md' })).toBeVisible()
  await settingsAgents(page)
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

// Old settings keep the arguments in words. cmd.exe expands % inside its
// quotes, so such a word gets no command. A change of the path alone keeps
// the words and their check; only an edit of the line of arguments makes
// them shell text as the owner writes it.
test('a change of the path alone keeps the words of old arguments and their check', async ({
  page,
}) => {
  await page.goto(story('agents-old-words'))
  await settingsAgents(page)
  const form = page.getByRole('group', { name: 'Codex', exact: true })
  const args = form.getByLabel('Arguments', { exact: true })
  const save = form.getByRole('button', { name: 'Save', exact: true })
  const start = page.getByRole('button', { name: 'Start Codex', exact: true })
  await expect(args).toHaveValue('--display "50%"')
  await expect(start).toHaveCount(0)
  await expect(form.getByRole('alert')).toBeVisible()
  await form
    .getByLabel('Path', { exact: true })
    .fill(String.raw`C:\Tools\codex.exe`)
  await expect(save).toBeDisabled()
  await expect(start).toHaveCount(0)
  await args.fill('--display 50%%')
  await expect(save).toBeEnabled()
  await save.click()
  await expect(start).toBeVisible()
  await expect(form.getByRole('alert')).toHaveCount(0)
})

test('Save and Start keep the quotes of the Codex command on cmd.exe', async ({
  page,
}) => {
  await page.goto(story('agents-old-words'))
  await settingsAgents(page)
  const form = page.getByRole('group', { name: 'Codex', exact: true })
  const path = form.getByLabel('Path', { exact: true })
  const save = form.getByRole('button', { name: 'Save', exact: true })
  await form.getByLabel('Arguments', { exact: true }).fill('--profile "R&D"')
  await path.fill(String.raw`%TEMP%\codex.cmd`)
  await expect(save).toBeDisabled()
  await expect(form.getByRole('alert')).toBeVisible()
  const program = String.raw`C:\Program Files (x86)\A & B\codex.cmd`
  await path.fill(program)
  await save.click()
  await form.getByRole('button', { name: 'Start Codex' }).click()
  expect(await page.evaluate(() => window.terminalInput)).toEqual([
    `cmd.exe /d /s /c set KITTY_WINDOW_ID=0^&^&"${program}" --profile "R&D"`,
  ])
})

test('Start gives Codex the Kitty hint without a daemon flag or custom profile', async ({
  page,
}) => {
  const start = page.getByRole('button', { name: 'Start Codex', exact: true })
  const commands = () => page.evaluate(() => window.terminalInput ?? [])
  await page.goto(story('agents'))
  await settingsAgents(page)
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

test('plugin notices work with hover and focus and status line changes need consent', async ({
  page,
}) => {
  await page.goto(story('agents'))
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const tip = page.locator('[data-slot="tooltip-content"][data-open]')
  await expect(settings.locator('[data-plugin-notice]')).toHaveCount(1)
  await settings.hover()
  await expect(tip).toContainText('Pager update needed')
  await page.mouse.move(800, 400)
  await tabToControl(page)
  await settings.focus()
  await expect(tip).toContainText('Pager update needed')
  await settingsPlugins(page)
  const update = page.getByRole('button', { name: 'Codex Pager update needed' })
  await update.hover()
  await expect(tip).toContainText('Installed 1.2.1')
  await page.mouse.move(800, 400)
  await tabToControl(page)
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
  browserName,
}) => {
  // The clipboard of WebKit is not readable in Playwright: stub the write.
  if (browserName === 'chromium')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  else
    await page.addInitScript(() => {
      const copied: string[] = []
      ;(window as never as { copied: string[] }).copied = copied
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text: string) => void copied.push(text) },
      })
    })
  await page.goto(story('agents-custom-line'))
  await settingsPlugins(page)
  const prompt =
    "/statusline Keep my status line as it is, but pipe its stdin through this command first: '/Applications/vvorkflow.app/Contents/MacOS/vvorkflow-server' usage claude --passthrough"
  await expect(
    page.getByText(
      'Paste this into Claude Code to keep your status line and report usage to vvorkflow.',
    ),
  ).toBeVisible()
  await expect(page.getByText(prompt, { exact: true })).toBeVisible()
  await expect(page.getByText(/Existing status line/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Copy prompt' }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Copied' }),
  ).toHaveText('Copied')
  const copied =
    browserName === 'chromium'
      ? await page.evaluate(() => navigator.clipboard.readText())
      : await page.evaluate(() =>
          (window as never as { copied: string[] }).copied.at(-1),
        )
  expect(copied).toBe(prompt)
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
  await page.goto(story('agents'))
  await settingsPlugins(page)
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
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(uninstall).toBeDisabled()
  await expect(install).toBeEnabled()
  expect(await commands()).toHaveLength(2)
})

test('legacy uninstall and new installs use the bundled CLI', async ({
  page,
}) => {
  await page.goto(story('agents-plugins'))
  await settingsPlugins(page)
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

test('an incompatible plugin cannot launch an installer or block removal', async ({
  page,
}) => {
  await page.goto(story('agents-incompatible'))
  await settingsPlugins(page)
  const install = page.getByRole('button', {
    name: 'Install Pager for Antigravity',
  })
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
  await page.mouse.move(800, 400)
  await page.getByRole('button', { name: 'Refresh plugins' }).focus()
  await tabToControl(page, true)
  await expect(warning).toBeFocused()
  await expect(tooltip).toHaveText(message)
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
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
  await page.goto(story('agents'))
  await settingsPlugins(page)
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
  await page.goto(story('agents-pager'))
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  const dot = settings.locator('[data-plugin-notice]')
  const tip = page.locator('[data-slot="tooltip-content"][data-open]')
  await expect(dot).toHaveCount(1)
  await settings.hover()
  await expect(tip).toContainText('/hooks in Codex')
  await page.mouse.move(800, 400)
  await tabToControl(page)
  await settings.focus()
  await expect(tip).toContainText('seven vpager hooks')
  await settingsPlugins(page)
  const icon = page.getByRole('button', { name: 'Codex Pager status' })
  await icon.hover()
  await expect(tip).toContainText('/hooks in Codex')
  await page.mouse.move(800, 400)
  await tabToControl(page)
  await icon.focus()
  await expect(tip).toContainText('seven vpager hooks')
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
  await page.goto(story('agents-pager-restart'))
  await settingsPlugins(page)
  await other.goto(story('agents-pager-restart'))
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
  await page.goto(story('agents-pager'))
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
