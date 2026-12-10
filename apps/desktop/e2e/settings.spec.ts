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
  const profile = page.getByRole('combobox', { name: 'Terminal profile' })
  await expect(profile).toHaveAccessibleDescription(/shell of a new terminal/)
  await expect(profile.getByRole('option')).toHaveText([
    'Default (zsh)',
    'zsh',
    'bash',
    'sh',
  ])
  await profile.selectOption('bash')
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.terminalProfile))
    .toBe('bash')
  await profile.selectOption('')
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.terminalProfile))
    .toBe(null)

  // The external terminal offers the apps that the operating system names.
  const app = page.getByRole('combobox', { name: 'External terminal' })
  await expect(app).toHaveAccessibleDescription(/Open in external terminal/)
  await expect(app.getByRole('option')).toHaveText([
    'Default (iTerm)',
    'iTerm',
    'Terminal',
  ])
  await app.selectOption('com.apple.Terminal')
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
  const app = group.getByRole('combobox', { name: 'App' })
  const workspace = group.getByRole('combobox', { name: 'Workspace vvorkflow' })
  const project = group.getByRole('combobox', { name: 'Project vvorkflow' })
  await expect(app.getByRole('option')).toHaveText([
    'Default (zsh)',
    'zsh',
    'bash',
    'sh',
  ])
  await expect(workspace.getByRole('option')).toHaveText([
    'Not set',
    'zsh',
    'bash',
    'sh',
  ])
  await expect(project).toHaveValue('bash')
  await expect(
    group.getByRole('combobox', { name: 'Project atlas-api' }),
  ).toHaveValue('')
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await workspace.selectOption('sh')
  await expect
    .poll(() => page.evaluate(() => window.layerProfiles?.workspace))
    .toBe('sh')
  await expect(workspace).toHaveValue('sh')
  await project.selectOption('')
  await expect
    .poll(() =>
      page.evaluate(() => window.layerProfiles?.['project-vvorkflow']),
    )
    .toBe(null)
  await expect(project).toHaveValue('')
})
