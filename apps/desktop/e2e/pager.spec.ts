import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

// The Pager view: the live rooms and agents with those of the history, and
// the records of the selected room or agent. A row selects, and its details
// open in a popover or a modal without moving the view
// (docs/conventions/design.md, "Side bar views" and "Pager").
test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  await expect(
    page.getByText('Select a room or an agent to see its messages'),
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
/** The rows of the agents, which select their records. */
const agents = (page: Page) =>
  page.getByRole('region', { name: 'Agents' }).locator('button[aria-pressed]')
const agent = (page: Page, name: RegExp) =>
  page.getByRole('region', { name: 'Agents' }).getByRole('button', { name })
const records = (page: Page) =>
  page.getByRole('region', { name: 'Messages' }).getByRole('listitem')
const room = (page: Page, name: string) =>
  page.getByRole('region', { name: 'Rooms' }).getByRole('button', { name })

test('Pager lists live and ended agents with their icons centered', async ({
  page,
}) => {
  await expect(agents(page)).toHaveCount(4)
  const codex = agent(page, /^Codex/)
  await expect(codex.getByText('MacBook-Pro / vvorkflow')).toBeVisible()
  await expect(agent(page, /Studio-PC \/ desktop-tests/)).toBeVisible()
  await expect(agent(page, /MacBook-Pro \/ docs · Ended/)).toBeVisible()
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

test('a launched agent names its launcher, and the ledger of the launcher keeps the launch', async ({
  page,
}) => {
  const child = agent(page, /Launched by Claude Code b8a1 · claude, opus, high/)
  await expect(child).toBeVisible()
  await expect(agents(page).filter({ hasText: 'Launched by' })).toHaveCount(1)
  await agent(page, /Ended/).click()
  const launch = records(page).getByRole('button', {
    name: /Claude Code b8a1 launched claude, opus, high/,
  })
  const before = await layout(page)
  await launch.press('Enter')
  const popover = page.getByRole('dialog', { name: 'Launch' })
  // The folder of an engine on Windows shows in its plain form.
  await expect(popover).toContainText('C:\\Users\\dev\\code\\vvorkflow')
  await expect(popover).not.toContainText('\\?\\')
  await expect(popover).toContainText('cf4bac21-f537-4fe1-a85d-82427ad771ab')
  await expect(
    popover.getByRole('textbox', { name: 'First prompt' }),
  ).toHaveCount(0)
  expect(await layout(page)).toEqual(before)
  await expect(
    (await audit(page).include('[data-region="side-bar"]').analyze())
      .violations,
  ).toEqual([])
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(launch).toBeFocused()
})

for (const narrow of [false, true]) {
  test(
    'the launch details keep a selectable first prompt ' +
      (narrow ? 'at 320 pixels' : 'with line breaks'),
    async ({ page }) => {
      if (narrow) await page.setViewportSize({ width: 320, height: 640 })
      const id = narrow ? 'pager-launch-reflow-320' : 'pager-launch'
      await page.goto(
        '/iframe.html?id=screens-workbench--' +
          id +
          '&viewMode=story&globals=a11y.manual:!true',
      )
      await page.getByRole('tab', { name: 'Pager' }).click()
      await agent(page, /Ended/).click()
      const launch = records(page).getByRole('button', {
        name: /launched claude,/,
      })
      await launch.focus()
      const before = await layout(page)
      await launch.press('Enter')
      const detail = page.getByRole('dialog', { name: 'Launch' })
      const prompt = detail.getByRole('textbox', { name: 'First prompt' })
      const text = narrow
        ? 'Review this identifier.\n'.padEnd(4096, 'a')
        : 'Read the test report.\nList the failures.'
      await expect(prompt).toHaveValue(text)
      await expect(prompt).not.toBeEditable()
      await prompt.selectText()
      expect(
        await prompt.evaluate((el: HTMLTextAreaElement) =>
          el.value.slice(el.selectionStart, el.selectionEnd),
        ),
      ).toBe(text)
      expect(
        await prompt.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      expect(
        await prompt.evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(narrow)
      if (narrow) {
        await prompt.press('PageDown')
        await expect
          .poll(() => prompt.evaluate((el) => el.scrollTop))
          .toBeGreaterThan(0)
      }
      expect(await layout(page)).toEqual(before)
      await prompt.press('Escape')
      await expect(detail).toBeHidden()
      await expect(launch).toBeFocused()
    },
  )
}

test('an agent shows its ledger, older pages on request, and each delivery in a modal', async ({
  page,
}) => {
  const codex = agent(page, /^Codex/)
  await codex.click()
  await expect(codex).toHaveAttribute('aria-pressed', 'true')
  await expect(records(page)).toHaveCount(3)
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show older' })).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: /Not delivered.*notes for the docs/ }),
  ).toBeVisible()
  const before = await layout(page)
  const reply = page.getByRole('button', {
    name: /Acknowledged.*All 18 checks/,
  })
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
  const recipients = dialog.getByRole('list', { name: 'Recipients' })
  await expect(recipients).toContainText('Codex 843de0c5')
  await expect(recipients).toContainText(/Acknowledged/)
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(reply).toBeFocused()
  await page.getByRole('button', { name: 'Clear agent selection' }).click()
  await expect(
    page.getByText('Select a room or an agent to see its messages'),
  ).toBeVisible()
  await expect(
    (await audit(page).include('[data-region="side-bar"]').analyze())
      .violations,
  ).toEqual([])
})

test('Pager reads the records again after a change and shows a new message as plain text', async ({
  page,
}) => {
  await agent(page, /^Codex/).click()
  await expect(records(page)).toHaveCount(3)
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(records(page)).toHaveCount(3)
  const delivery = page.getByRole('button', {
    name: /^Codex to Claude Code Delivery pending/,
  })
  await expect(delivery.getByText('<b>Results</b> are ready.')).toBeVisible()
  await delivery.press('Space')
  const dialog = page.getByRole('dialog', { name: 'Codex to Claude Code' })
  await expect(dialog.getByText('<b>Results</b> are ready.')).toBeVisible()
  await expect(dialog.getByRole('list', { name: 'Recipients' })).toContainText(
    'Pending',
  )
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // The run of the other engine ended, and this engine keeps no ledger of it.
  await expect(agents(page)).toHaveCount(3)
})

test('the sections of the Pager fold as a whole and keep their counts', async ({
  page,
}) => {
  const header = (name: RegExp) => page.getByRole('button', { name })
  await expect(header(/^Rooms/)).toContainText('3')
  await expect(header(/^Agents/)).toContainText('4')
  await agent(page, /^Codex/).click()
  await expect(header(/^Messages/)).toContainText('3')
  await header(/^Messages/).click()
  await expect(header(/^Messages/)).toHaveAttribute('aria-expanded', 'false')
  await expect(records(page)).toHaveCount(0)
  await expect(agents(page)).toHaveCount(4)
  await header(/^Messages/).press('Enter')
  await expect(records(page)).toHaveCount(3)
})

test('a room row keeps one line, and its details open in a popover without moving the view', async ({
  page,
}) => {
  const rooms = page.getByRole('region', { name: 'Rooms' })
  await expect(room(page, 'win-tests 2 members')).toHaveText(
    'win-tests2 members',
  )
  await expect(room(page, 'old-plan Ended')).toBeVisible()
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

test('a room shows its room log, its members, and the records of one member', async ({
  page,
}) => {
  const win = room(page, 'win-tests 2 members')
  await win.click()
  await expect(win).toHaveAttribute('aria-pressed', 'true')
  await expect(agents(page)).toHaveCount(2)
  await expect(records(page)).toHaveCount(3)
  const before = await layout(page)
  const change = page.getByRole('button', {
    name: /Antigravity 3125 changed the description/,
  })
  await change.click()
  await expect(
    page.getByRole('dialog', { name: 'New description' }),
  ).toContainText(/before and after the update\./)
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  await expect(
    page
      .getByRole('region', { name: 'Messages' })
      .getByText('Codex 843d joined'),
  ).toBeVisible()
  await agent(page, /^Codex/).click()
  await expect(records(page)).toHaveCount(3)
  await expect(
    page.getByRole('button', { name: /changed the description/ }),
  ).toHaveCount(0)
  await room(page, 'release 2 members').press('Space')
  await expect(win).toHaveAttribute('aria-pressed', 'false')
  await expect(records(page)).toHaveCount(3)
  await page.getByRole('button', { name: /update is ready/ }).click()
  await expect(page.getByRole('dialog').getByText('Broadcast')).toBeVisible()
  await page.keyboard.press('Escape')
  await room(page, 'old-plan Ended').click()
  await expect(agents(page)).toHaveCount(0)
  await expect(
    page.getByRole('region', { name: 'Agents' }).getByText('No members now'),
  ).toBeVisible()
  await expect(records(page)).toHaveCount(2)
})

test('a ledger with changes that the engine could not save says so above its records', async ({
  page,
}) => {
  const messages = page.getByRole('region', { name: 'Messages' })
  await agent(page, /^Codex/).click()
  await expect(records(page)).toHaveCount(3)
  await expect(messages.getByText(/not saved/)).toHaveCount(0)
  await agent(page, /Ended/).click()
  await expect(messages.getByText('2 records were not saved')).toBeVisible()
})

test('Clear history names its scope and keeps unacknowledged messages', async ({
  page,
}) => {
  await agent(page, /^Codex/).click()
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  await page.getByRole('button', { name: 'Clear history' }).click()
  const dialog = page.getByRole('dialog', { name: 'Clear history?' })
  await expect(dialog).toContainText(
    /This clears the history of Codex 843de0c5 on .+\. Messages that a recipient has not acknowledged stay\./,
  )
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(records(page)).toHaveCount(5)
  await page.getByRole('button', { name: 'Clear history' }).click()
  await dialog.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toBeHidden()
  await expect(records(page)).toHaveCount(1)
  await expect(
    page.getByRole('button', { name: /update is ready/ }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Clear agent selection' }).click()
  await page.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toContainText(/This clears the whole history on /)
})

test('a Clear history confirmation closes when its agent ends, and clears nothing', async ({
  page,
}) => {
  await agent(page, /Studio-PC \/ desktop-tests/).click()
  await page.getByRole('button', { name: 'Clear history' }).click()
  const dialog = page.getByRole('dialog', { name: 'Clear history?' })
  await expect(dialog).toContainText(
    /This clears the history of Antigravity 3125ed36 on /,
  )
  // The run of the Windows PC ends, and its agent has no history here.
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(agent(page, /Studio-PC/)).toHaveCount(0)
  await expect(dialog).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'Clear history' }),
  ).toBeFocused()
  // No history changed: the ledger of Codex has its five records and the new
  // message.
  await agent(page, /^Codex/).click()
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(6)
  const win = room(page, 'win-tests 1 member')
  await expect(win).toHaveText('win-tests1 member')
  await win.click()
  await expect(records(page)).toHaveCount(3)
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
    name: 'a new text file',
    platform: 'macos',
    keys: ['Meta+N'],
    opened: (page: Page) =>
      page.getByRole('textbox', { name: 'Untitled-1', exact: true }),
    close: undefined,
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

test('a room that ends ends its selection, so that a new room of its name starts unselected', async ({
  page,
}) => {
  const toggle = () =>
    page.evaluate(() => window.dispatchEvent(new Event('sample-room')))
  const standup = room(page, 'standup 1 member')
  await toggle()
  await standup.click()
  await expect(standup).toHaveAttribute('aria-pressed', 'true')
  await expect(agents(page)).toHaveCount(1)
  await toggle()
  await expect(standup).toHaveCount(0)
  await toggle()
  await expect(standup).toHaveAttribute('aria-pressed', 'false')
  await expect(agents(page)).toHaveCount(4)
})
