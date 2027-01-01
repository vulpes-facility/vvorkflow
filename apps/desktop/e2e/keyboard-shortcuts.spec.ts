import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

const story = (id: string) =>
  '/iframe.html?id=screens-workbench--' +
  id +
  '&viewMode=story&globals=a11y.manual:!true'

const shortcuts = (page: Page) =>
  page.getByRole('dialog', { name: 'Keyboard shortcuts' })

async function fromPalette(page: Page) {
  await page.keyboard.press('F1')
  const input = page.getByRole('combobox', { name: 'Command' })
  await input.fill('key sho')
  await input.press('Enter')
  const filter = shortcuts(page).getByRole('textbox', {
    name: 'Filter shortcuts',
  })
  await expect(filter).toBeFocused()
  return filter
}

test('Help opens the reference, keeps focus inside and gives it back without moving the editor', async ({
  page,
}) => {
  await page.goto(story('windows-dark'))
  const editor = page.getByRole('main', { name: 'Editor', includeHidden: true })
  const welcome = editor.getByRole('tab', { name: 'Welcome' })
  await welcome.focus()
  const before = await editor.boundingBox()
  await page.keyboard.press('F10')
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  const item = page
    .getByRole('menu')
    .getByRole('menuitem', { name: 'Keyboard shortcuts' })
  await expect(item).toBeFocused()
  await item.press('Enter')
  const dialog = shortcuts(page)
  const filter = dialog.getByRole('textbox', { name: 'Filter shortcuts' })
  const list = dialog.getByRole('region', { name: 'Shortcuts and gestures' })
  const close = dialog.getByRole('button', { name: 'Close' })
  await expect(filter).toBeFocused()
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  expect(await editor.boundingBox()).toEqual(before)
  const results = await audit(page)
    .include('[data-slot="dialog-content"]')
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  await page.keyboard.press('Tab')
  await expect(list).toBeFocused()
  await page.keyboard.press('End')
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0)
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(filter).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(welcome).toBeFocused()
  expect(await editor.boundingBox()).toEqual(before)
})

for (const { id, keys, spoken, modifier } of [
  {
    id: 'keyboard-shortcuts',
    keys: ['Ctrl', 'Shift', 'P'],
    spoken: 'Control + Shift + P',
    modifier: 'Ctrl',
  },
  {
    id: 'keyboard-shortcuts-light',
    keys: ['⇧', '⌘', 'P'],
    spoken: 'Shift + Command + P',
    modifier: '⌘',
  },
  {
    id: 'keyboard-shortcuts-reflow-320',
    keys: ['Ctrl', 'Shift', 'P'],
    spoken: 'Control + Shift + P',
    modifier: 'Ctrl',
  },
]) {
  test(
    id + ' filters by group, command and keys and reads the key names once',
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 256 })
      await page.goto(story(id))
      const explorer = page.getByRole('tab', { name: 'Explorer' })
      await explorer.focus()
      const filter = await fromPalette(page)
      const dialog = shortcuts(page)
      const count = dialog.getByRole('status')
      const list = dialog.getByRole('region')
      expect(
        await list.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      await filter.fill('vie com pal')
      await expect(count).toHaveText('1 result')
      await expect(list.getByRole('heading')).toHaveText('View')
      await expect(list.getByRole('term')).toHaveText('Command palette')
      await expect(list.locator('[data-slot="kbd"]')).toHaveText(keys)
      const tree = await list.ariaSnapshot()
      expect(tree).toContain(spoken)
      expect(tree).not.toContain(keys[0])
      await filter.fill('toggle markdown')
      await expect(list.getByRole('term')).toHaveText('Toggle Markdown preview')
      await expect(list.locator('[data-slot="kbd"]')).toHaveText([
        ...keys.slice(0, 2),
        'V',
      ])
      await filter.fill('pointer')
      await expect(count).toHaveText('22 results')
      await filter.fill('pointer divider')
      await expect(list.getByRole('term')).toHaveText([
        'Reset the side bar width',
        'Equalize adjacent editor groups',
      ])
      await filter.fill('mouse forward')
      await expect(list.getByRole('term')).toHaveText(
        'Go forward in the editor',
      )
      await filter.fill('explorer range')
      await expect(list.getByRole('term')).toHaveText([
        'Select a range in Explorer',
        'Add a range to the Explorer selection',
      ])
      await filter.fill('unpinned')
      await expect(list.getByRole('term')).toHaveText('Close an unpinned tab')
      await expect(list.locator('[data-slot="kbd"]')).toHaveText('Middle-click')
      await expect(list.getByRole('heading')).toHaveText('Pointer gestures')
      expect(
        await list.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      await filter.fill('mouse rep')
      await expect(count).toHaveText('1 result')
      await expect(list.locator('[data-slot="kbd"]')).toHaveText([
        modifier === '⌘' ? '⇧' : 'Shift',
        'right-click',
      ])
      await filter.fill(modifier + ' click link')
      await expect(list.getByRole('term')).toHaveText('Open a terminal link')
      await expect(list.locator('[data-slot="kbd"]')).toHaveText([
        modifier,
        'Click',
      ])
      await filter.fill('no such keys')
      await expect(count).toHaveText('0 results')
      await expect(list).toHaveText('No matching shortcuts.')
      await filter.press('Escape')
      await expect(explorer).toBeFocused()
      await expect(await fromPalette(page)).toHaveValue('')
      await dialog.getByRole('button', { name: 'Close' }).click()
      await expect(explorer).toBeFocused()
    },
  )
}

test('a newly assigned hotkey appears in the reference in the same window', async ({
  page,
}) => {
  await page.goto(story('settings-hotkeys'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Hotkeys' }).click()
  const change = page.getByRole('textbox', {
    name: 'Hotkey for Change language mode',
  })
  await expect(change).toHaveValue('')
  await change.press('Meta+Shift+l')
  await expect(change).toHaveValue('⇧⌘L')
  await page.getByRole('textbox', { name: 'Search hotkeys' }).focus()
  const filter = await fromPalette(page)
  await filter.fill('change lang')
  await expect(shortcuts(page).getByRole('term')).toHaveText(
    'Change language mode',
  )
  await expect(shortcuts(page).locator('[data-slot="kbd"]')).toHaveText([
    '⇧',
    '⌘',
    'L',
  ])
})
