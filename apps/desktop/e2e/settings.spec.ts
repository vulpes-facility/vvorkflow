import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// The settings (docs/architecture.md, "Tools", "Settings").
declare global {
  interface Window {
    keptSettings?: {
      colorTheme: string
      terminalScreenReader: boolean
      terminalProfile: string | null
      externalTerminal: string | null
    }
    layerProfiles?: Record<string, string | null>
  }
}

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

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
  await expect(theme.getByRole('radio', { name: 'System' })).toBeFocused()
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await theme.getByRole('radio', { name: 'Light' }).check()
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.colorTheme))
    .toBe('light')
  const reader = page.getByRole('checkbox', {
    name: 'Terminal screen reader mode',
  })
  await expect(reader).toHaveAccessibleDescription(/for screen readers/)
  await reader.check()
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
  const group = page.getByRole('group', { name: 'Terminal profile' })
  await expect(group).toHaveAccessibleDescription(/A project takes the place/)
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
