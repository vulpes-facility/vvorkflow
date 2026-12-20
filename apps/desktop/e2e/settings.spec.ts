import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// The settings (docs/architecture.md, "Tools", "Settings").
declare global {
  interface Window {
    keptSettings?: {
      colorTheme: string
      hotkeys?: Record<string, string>
      stopEngineWhenIdle?: boolean
      terminalScreenReader: boolean
      terminalProfile: string | null
      externalTerminal: string | null
    }
    layerProfiles?: Record<string, string | null>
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
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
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
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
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
      .getByRole('button', { name: 'Switch to Build box' }),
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
      await page.addStyleTag({
        content:
          '[data-focus-owner][data-closed] {animation-play-state:paused!important}',
      })
      if (kind === 'dialog') await page.keyboard.press('Control+n')
      else if (kind === 'palette') await page.keyboard.press('F1')
      else if (kind === 'menu bar')
        await page
          .getByRole('menubar')
          .getByRole('menuitem', { name: 'File' })
          .click()
      else await next.click({ button: 'right' })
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
