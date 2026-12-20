import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

// The Pager view: a row selects or filters, and its details open in a
// popover or a modal without moving the view (docs/conventions/design.md,
// "Side bar views" and "Pager").
test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  await expect(
    page.getByRole('button', { name: /All 18 checks/ }),
  ).toBeVisible()
})

/** The boxes of the headings, the rows and the buttons of the side bar. */
const layout = (page: Page) =>
  page.locator('[data-region="side-bar"]').evaluate((bar) =>
    [...bar.querySelectorAll('h3, li, button')].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return [x, y, width, height]
    }),
  )
/** The rows of the agents, which select a filter. */
const agents = (page: Page) =>
  page.getByRole('region', { name: 'Agents' }).locator('button[aria-pressed]')
const messages = (page: Page) =>
  page.getByRole('region', { name: 'Messages' }).getByRole('listitem')

test('Pager centers local and remote icons in each agent row', async ({
  page,
}) => {
  const list = page.getByRole('region', { name: 'Agents' })
  await expect(agents(page)).toHaveCount(3)
  const codex = list.getByRole('button', { name: /Codex/ })
  await expect(codex.getByText('MacBook-Pro / vvorkflow')).toBeVisible()
  await expect(list.getByText('MacBook-Pro / design')).toBeVisible()
  await codex.getByText('843d', { exact: true }).hover()
  await expect(page.getByRole('tooltip')).toContainText(
    '843de0c5-5138-4785-affd-fcb12ce5b757',
  )
  await page.keyboard.press('Escape')
  for (const row of await agents(page).all()) {
    const offset = await row.evaluate((button) => {
      const bounds = button.getBoundingClientRect()
      const icon = button.querySelector('svg')!.getBoundingClientRect()
      return (icon.top + icon.bottom - bounds.top - bounds.bottom) / 2
    })
    expect(Math.abs(offset)).toBeLessThanOrEqual(1)
  }
})

test('Pager filters by run and opens the full delivery in a modal', async ({
  page,
}) => {
  const agent = page
    .getByRole('region', { name: 'Agents' })
    .getByRole('button', { name: /Antigravity/ })
  await expect(
    agent.getByText('Studio-PC / desktop-tests', { exact: true }),
  ).toBeVisible()
  await agent.click()
  await expect(agent).toHaveAttribute('aria-pressed', 'true')
  await expect(messages(page)).toHaveCount(2)
  const before = await layout(page)
  const reply = page.getByRole('button', { name: /All 18 checks/ })
  await reply.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Antigravity to Codex' })
  await expect(dialog).toContainText(
    'All 18 checks passed on Windows.\nThe terminal reattached',
    { useInnerText: true },
  )
  await expect(dialog.getByText('In reply to')).toBeVisible()
  await expect(
    dialog.getByText('18f94934-7db8-488b-8fd9-db5f63e689e2'),
  ).toBeVisible()
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(reply).toBeFocused()
  await page.getByRole('button', { name: 'Clear agent filter' }).click()
  await expect(messages(page)).toHaveCount(3)
  await expect(
    (
      await new AxeBuilder({ page })
        .include('[data-region="side-bar"]')
        .analyze()
    ).violations,
  ).toEqual([])
})

test('Pager updates the roster and shows a new message as plain text', async ({
  page,
}) => {
  await expect(messages(page)).toHaveCount(3)
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(messages(page)).toHaveCount(4)
  const delivery = page.getByRole('button', {
    name: /Codex 843d to Codex ca5a/,
  })
  await expect(delivery.getByText('<b>Results</b> are ready.')).toBeVisible()
  await delivery.press('Space')
  const dialog = page.getByRole('dialog', { name: 'Codex 843d to Codex ca5a' })
  await expect(dialog.getByText('<b>Results</b> are ready.')).toBeVisible()
  await expect(dialog.getByText('Codex ca5acdc2')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(agents(page)).toHaveCount(2)
  await expect(
    page.getByRole('button', { name: /All 18 checks/ }),
  ).toBeVisible()
})

test('the sections of the Pager fold as a whole and keep their counts', async ({
  page,
}) => {
  const header = (name: RegExp) => page.getByRole('button', { name })
  await expect(header(/^Rooms/)).toContainText('2')
  await expect(header(/^Messages/)).toContainText('3')
  await header(/^Messages/).click()
  await expect(header(/^Messages/)).toHaveAttribute('aria-expanded', 'false')
  await expect(messages(page)).toHaveCount(0)
  await expect(agents(page)).toHaveCount(3)
  await header(/^Messages/).press('Enter')
  await expect(messages(page)).toHaveCount(3)
})

test('a room row keeps one line, and its details open in a popover without moving the view', async ({
  page,
}) => {
  const rooms = page.getByRole('region', { name: 'Rooms' })
  await expect(
    rooms.getByRole('button', { name: 'win-tests 2 members' }),
  ).toHaveText('win-tests2 members')
  await expect(rooms.getByText(/Windows installer checks/)).toHaveCount(0)
  const before = await layout(page)
  const details = rooms.getByRole('button', { name: 'win-tests details' })
  await details.press('Enter')
  const popover = page.getByRole('dialog', { name: 'win-tests' })
  await expect(popover).toContainText(/before and after the update\./)
  const members = popover.getByRole('list', { name: 'Members' })
  await expect(members.getByRole('listitem')).toHaveCount(2)
  await expect(members.getByText('Studio-PC / desktop-tests')).toBeVisible()
  await expect(members.getByText('MacBook-Pro / vvorkflow')).toBeVisible()
  await expect(members.getByText(/Claude Code/)).toHaveCount(0)
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(details).toBeFocused()
  // The focus that came back shows the tooltip of the button; Escape closes it.
  await page.keyboard.press('Escape')
  await rooms.getByRole('button', { name: 'release details' }).click()
  await expect(
    page.getByRole('dialog', { name: 'release' }).getByText('No description'),
  ).toBeVisible()
})

test('Pager filters the roster and deliveries by room without joining', async ({
  page,
}) => {
  const rooms = page.getByRole('region', { name: 'Rooms' })
  const win = rooms.getByRole('button', { name: 'win-tests 2 members' })
  const release = rooms.getByRole('button', { name: 'release 2 members' })
  await win.click()
  await expect(win).toHaveAttribute('aria-pressed', 'true')
  await expect(agents(page)).toHaveCount(2)
  await expect(messages(page)).toHaveCount(2)
  await release.press('Space')
  await expect(win).toHaveAttribute('aria-pressed', 'false')
  await expect(release).toHaveAttribute('aria-pressed', 'true')
  await expect(messages(page)).toHaveCount(1)
  await page.getByRole('button', { name: /update is ready/ }).click()
  await expect(page.getByRole('dialog').getByText('Broadcast')).toBeVisible()
  await page.keyboard.press('Escape')
  await release.click()
  await expect(release).toHaveAttribute('aria-pressed', 'false')
  await expect(agents(page)).toHaveCount(3)
  await expect(messages(page)).toHaveCount(3)
  await release.click()
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(messages(page)).toHaveCount(4)
  await expect(rooms.getByRole('heading', { name: 'Rooms 0' })).toBeVisible()
  await expect(rooms.getByText('No rooms')).toBeVisible()
  await expect(rooms.getByRole('listitem')).toHaveCount(0)
  await expect(agents(page)).toHaveCount(2)
})

test('window shortcuts work while a popover is open', async ({ page }) => {
  const details = page.getByRole('button', { name: 'win-tests details' })
  await details.click()
  await expect(page.getByRole('dialog', { name: 'win-tests' })).toBeVisible()
  await page.keyboard.press('Meta+Shift+E')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeVisible()
  await expect(page.locator('[data-region="side-bar"] :focus')).toHaveCount(1)
})

const escape = (page: Page) => page.keyboard.press('Escape')

// A shortcut that opens another layer, or that moves the focus out, closes
// the popover, and acts from its trigger: when the layer closes, the focus is
// on the trigger again.
for (const { name, platform, click, keys, opened, close } of [
  {
    name: 'the palette',
    platform: 'macos',
    keys: ['Meta+Shift+P'],
    opened: (page: Page) => page.getByRole('option', { name: /Show Explorer/ }),
    close: escape,
  },
  {
    name: 'the palette of F1 over a popover that a click opened',
    platform: 'macos',
    click: true,
    keys: ['F1'],
    opened: (page: Page) => page.getByRole('option', { name: /Show Explorer/ }),
    close: escape,
  },
  {
    name: 'a dialog',
    platform: 'macos',
    keys: ['Meta+N'],
    opened: (page: Page) => page.getByRole('dialog', { name: 'New project' }),
    close: escape,
  },
  {
    name: 'a menu',
    platform: 'linux',
    // F10 gives the focus to the menu bar, and ArrowDown opens its menu.
    keys: ['F10', 'ArrowDown'],
    opened: (page: Page) => page.getByRole('menu'),
    // Escape closes the menu, and then leaves the menu bar.
    close: async (page: Page) => {
      await escape(page)
      await expect(
        page.getByRole('menubar').getByRole('menuitem', { name: 'File' }),
      ).toBeFocused()
      await escape(page)
    },
  },
  {
    name: 'a move of the focus',
    platform: 'macos',
    keys: ['F6'],
    // F6 moves from the region of the trigger to the tabs of the editor.
    opened: (page: Page) =>
      page.locator('.dv-active-group .dv-tabs-container :focus'),
    close: undefined,
  },
]) {
  test(`${name} from a shortcut closes the popover and acts from its trigger`, async ({
    page,
  }) => {
    await page.goto(
      `/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
    )
    await page.getByRole('tab', { name: 'Pager' }).click()
    // The trigger and the popover, also while another layer hides them.
    const trigger = page.getByRole('button', {
      name: 'win-tests details',
      includeHidden: true,
    })
    const open = page.locator('[data-slot="popover-content"][data-open]')
    if (click) await trigger.click()
    else {
      await trigger.focus()
      await page.keyboard.press('Enter')
    }
    await expect(open).toHaveCount(1)
    for (const key of keys) await page.keyboard.press(key)
    await expect(opened(page)).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(open).toHaveCount(0)
    if (!close) return
    await close(page)
    await expect(open).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })
}
