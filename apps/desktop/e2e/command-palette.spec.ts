import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

declare global {
  interface Window {
    startedProfiles?: string[]
    openedFolders?: string[]
  }
}

// The command palette (docs/architecture.md, "Tools", "Command palette").
const story =
  '/iframe.html?id=screens-workbench--command-palette&viewMode=story&globals=a11y.manual:!true'

test('F1 opens the palette, the words filter the commands, and Enter runs one', async ({
  page,
}) => {
  await page.goto(story)
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await explorer.focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await expect(combobox).toBeFocused()
  const options = page
    .getByRole('listbox', { name: 'Commands' })
    .getByRole('option')
  await expect(options.filter({ hasText: 'Show Search' })).toHaveCount(1)
  // The popup fades in, and its colors are final only after the animation.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await new AxeBuilder({ page })
    .include('[data-slot="dialog-content"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  // Each word is the start of a word of the name.
  await combobox.fill('sh sea')
  await expect(options).toHaveText([/^Show Search/])
  await expect(combobox).toHaveAttribute(
    'aria-activedescendant',
    (await options.first().getAttribute('id'))!,
  )
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('tabpanel', { name: 'Search' })).toBeVisible()
})

test('with more than one terminal profile, the palette starts New terminal with each', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await expect(combobox).toBeFocused()
  await combobox.fill('new terminal')
  await expect(
    page.getByRole('listbox', { name: 'Commands' }).getByRole('option'),
  ).toHaveText([
    /^New terminal/,
    /^New terminal: zsh/,
    /^New terminal: bash/,
    /^New terminal: sh/,
  ])
  await combobox.fill('new terminal bash')
  await combobox.press('Enter')
  await expect
    .poll(() => page.evaluate(() => window.startedProfiles ?? []))
    .toEqual(['bash'])
})

test('Open in external terminal opens the folder of a new terminal', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await expect(combobox).toBeFocused()
  await combobox.fill('open in external')
  await combobox.press('Enter')
  await expect
    .poll(() => page.evaluate(() => window.openedFolders ?? []))
    .toEqual([''])
})

test('the keys right after the shortcut go to the palette', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  // A busy window draws its next frame late. With no frame at all, only a
  // focus in the same task as the shortcut reaches the combobox.
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0
  })
  await page.keyboard.press('F1')
  await page.keyboard.type('show')
  await expect(page.getByRole('combobox', { name: 'Command' })).toHaveValue(
    'show',
  )
})

test('the arrow keys move in the list, no match says so, and Escape gives the focus back', async ({
  page,
}) => {
  await page.goto(story)
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await explorer.focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  const options = page
    .getByRole('listbox', { name: 'Commands' })
    .getByRole('option')
  await expect(options.first()).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(options.last()).toHaveAttribute('aria-selected', 'true')

  await combobox.fill('zzz')
  await expect(options).toHaveCount(0)
  await expect(
    page.getByRole('status').filter({ hasText: 'No command has this name.' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(explorer).toBeFocused()
})

test('unintended keys cannot start commands or change a window behind a dialog', async ({
  page,
}) => {
  await page.goto(story)
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await explorer.focus()
  for (const flags of [
    { repeat: true },
    { isComposing: true },
    { ctrlKey: true },
    { altKey: true },
  ]) {
    await explorer.dispatchEvent('keydown', { key: 'F1', ...flags })
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('F1')
  const field = page.getByRole('combobox', { name: 'Command' })
  await field.fill('show search')
  for (const flags of [
    { repeat: true },
    { isComposing: true },
    { shiftKey: true },
  ]) {
    await field.dispatchEvent('keydown', { key: 'Enter', ...flags })
    await expect(field).toBeFocused()
  }
  await page.locator('body').dispatchEvent('keydown', {
    key: 'f',
    code: 'KeyF',
    metaKey: true,
    shiftKey: true,
  })
  await expect(field).toBeFocused()
  await field.press('Escape')
  await expect(explorer).toHaveAttribute('aria-selected', 'true')
})
