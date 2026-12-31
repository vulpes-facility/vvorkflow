import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

// The Pager navigation and its window tab (docs/conventions/design.md, "Pager").
test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  await expect(
    page.getByRole('textbox', { name: 'Filter agents by name' }),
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
  page
    .getByRole('region', { name: 'Agents' })
    .getByRole('listitem')
    .getByRole('button')
const agent = (page: Page, name: RegExp) =>
  page.getByRole('region', { name: 'Agents' }).getByRole('button', { name })
const records = (page: Page) =>
  page.getByRole('list', { name: 'Records' }).locator(':scope > li')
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
  const launch = records(page).filter({
    hasText: /Claude Code b8a1 launched claude, opus, high/,
  })
  // The folder of an engine on Windows shows in its plain form.
  await expect(launch).toContainText('C:\\Users\\dev\\code\\vvorkflow')
  await expect(launch).not.toContainText('\\?\\')
  await expect(launch).toContainText('cf4bac21-f537-4fe1-a85d-82427ad771ab')
  await expect(
    launch.getByRole('textbox', { name: 'First prompt' }),
  ).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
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
      const prompt = page.getByRole('textbox', { name: 'First prompt' })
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
      await expect(page.getByRole('dialog')).toHaveCount(0)
    },
  )
}

test('an agent shows its ledger, older pages on request, and each delivery inline', async ({
  page,
}) => {
  const codex = agent(page, /^Codex/)
  await codex.click()
  await expect(codex).toHaveAttribute('aria-current', 'true')
  await expect(records(page)).toHaveCount(3)
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show older' })).toHaveCount(0)
  await expect(
    records(page).filter({ hasText: 'notes for the docs' }),
  ).toContainText('Run ended')
  const reply = records(page).filter({ hasText: /All 18 checks/ })
  await expect(reply).toContainText(
    'All 18 checks passed on Windows.\nThe terminal reattached',
    { useInnerText: true },
  )
  await expect(reply.getByText('In reply to')).toBeVisible()
  await expect(
    reply.getByText('18f94934-7db8-488b-8fd9-db5f63e689e2'),
  ).toBeVisible()
  const recipients = reply.getByRole('list', { name: 'Recipients' })
  await expect(recipients).toContainText('Codex 843de0c5')
  await expect(recipients).toContainText(/Acknowledged/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear selection' }).click()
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
  const delivery = records(page).filter({
    hasText: '<b>Results</b> are ready.',
  })
  await expect(delivery).toBeVisible()
  await expect(delivery.locator('b')).toHaveCount(0)
  await expect(
    delivery.getByRole('list', { name: 'Recipients' }),
  ).toContainText('Pending')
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
  await header(/^Agents/).click()
  await expect(header(/^Agents/)).toHaveAttribute('aria-expanded', 'false')
  await expect(agents(page)).toHaveCount(0)
  await expect(records(page)).toHaveCount(3)
  await header(/^Agents/).press('Enter')
  await expect(agents(page)).toHaveCount(4)
  await expect(header(/^Messages/)).toHaveCount(0)
})

test('the header groups live agents and the filter keeps the selected history', async ({
  page,
}) => {
  const titles = page
    .getByRole('heading', { level: 4 })
    .filter({ hasNotText: 'Recipients' })
  await expect(titles).toHaveText([
    'vvorkflow',
    'design',
    'desktop-tests',
    'Ended',
  ])
  // Each group is a list with the name of its heading.
  const lists = page.getByRole('region', { name: 'Agents' }).getByRole('list')
  await expect(lists.first()).toHaveAccessibleName('vvorkflow')
  await expect(lists.last()).toHaveAccessibleName('Ended')
  const menu = page.getByRole('button', { name: 'Group agents by' })
  await menu.press('Enter')
  await expect(
    page.getByRole('menuitemradio', { name: 'Workspace' }),
  ).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await menu.click()
  await page.getByRole('menuitemradio', { name: 'Machine' }).click()
  await expect(titles).toHaveText(['MacBook-Pro', 'Studio-PC', 'Ended'])
  await menu.click()
  await page.getByRole('menuitemradio', { name: 'No groups' }).click()
  await expect(titles).toHaveText(['Ended'])
  await expect(lists.first()).toHaveAccessibleName('Live agents')
  await expect
    .poll(() => page.evaluate(() => window.keptSettings?.pagerAgentGrouping))
    .toBe('none')
  await agent(page, /^Codex/).press('Enter')
  const filter = page.getByRole('textbox', { name: 'Filter agents by name' })
  const results = page
    .getByRole('region', { name: 'Agents' })
    .getByRole('status')
  await expect(results).toBeEmpty()
  await filter.fill('cLAu')
  await expect(results).toHaveText('2 agents')
  await expect(agents(page)).toHaveCount(2)
  await filter.fill('missing')
  await expect(results).toHaveText('0 agents')
  await expect(page.getByText('No matching agents')).toBeVisible()
  await expect(records(page)).toHaveCount(3)
  await filter.clear()
  await expect(results).toBeEmpty()
  await expect(agent(page, /^Codex/)).toHaveAttribute('aria-current', 'true')
})

test('selecting a target reuses the same tab and closing it clears the selection', async ({
  page,
}) => {
  const codex = agent(page, /^Codex/)
  await codex.press('Space')
  await expect(
    page.getByRole('region', { name: 'Codex 843de0c5 history' }),
  ).toBeFocused()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await codex.click()
  await expect(records(page)).toHaveCount(3)
  await room(page, 'release 2 members').click()
  await expect(codex).not.toHaveAttribute('aria-current', 'true')
  await expect(
    page.locator('.dv-tabs-container').getByText('Pager', { exact: true }),
  ).toHaveCount(1)
  await page.keyboard.press('Meta+w')
  await expect(room(page, 'release 2 members')).not.toHaveAttribute(
    'aria-current',
    'true',
  )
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
  await expect(win).toHaveAttribute('aria-current', 'true')
  await expect(agents(page)).toHaveCount(4)
  await expect(records(page)).toHaveCount(3)
  await expect(
    records(page).filter({ hasText: 'changed the description' }),
  ).toContainText(/before and after the update\./)
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  const member = page.getByRole('combobox', { name: 'Room member' })
  await member.selectOption({ label: 'Codex 843de0c5' })
  await expect(records(page)).toHaveCount(3)
  await expect(
    records(page).filter({ hasText: 'changed the description' }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear history' }).click()
  await expect(page.getByRole('dialog')).toContainText(
    'the history of the room win-tests',
  )
  await page.keyboard.press('Escape')
  await member.selectOption({ label: 'All members' })
  await expect(records(page)).toHaveCount(5)
  await room(page, 'release 2 members').press('Space')
  await expect(win).not.toHaveAttribute('aria-current', 'true')
  await expect(records(page)).toHaveCount(3)
  await expect(page.getByText('Broadcast', { exact: true })).toBeVisible()
  await room(page, 'old-plan Ended').click()
  await expect(agents(page)).toHaveCount(4)
  await expect(member).toHaveCount(0)
  await expect(records(page)).toHaveCount(2)
})

test('a ledger with changes that the engine could not save says so above its records', async ({
  page,
}) => {
  const messages = page.getByRole('region', { name: / history$/ })
  await agent(page, /^Codex/).click()
  await expect(records(page)).toHaveCount(3)
  await expect(messages.getByText(/not saved/)).toHaveCount(0)
  await agent(page, /Ended/).click()
  await expect(messages.getByText('2 records were not saved')).toBeVisible()
})

test('one Pager engine owns both panes and the clear confirmation', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--pager-engines&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  const selector = page.getByRole('combobox', { name: 'Pager engine' })
  const filter = page.getByRole('textbox', { name: 'Filter agents by name' })
  const dialog = page.getByRole('dialog', { name: 'Clear history?' })
  const codex = agent(page, /^Codex/)
  await expect(selector).toHaveValue('')
  await expect(room(page, 'win-tests 2 members')).toBeVisible()
  await filter.fill('Codex')
  await codex.click()
  await expect(records(page)).toHaveCount(3)
  await selector.selectOption({ label: 'Build box' })
  await expect(filter).toHaveValue('')
  await expect(records(page)).toHaveCount(0)
  await expect(room(page, 'build 1 member')).toBeVisible()
  await codex.click()
  await page.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toContainText('on Build box.')
  await dialog.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toBeHidden()
  await expect(records(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toBeVisible()
  const connection = () =>
    page.evaluate(() =>
      window.dispatchEvent(new Event('sample-pager-connection')),
    )
  await connection()
  await expect(dialog).toBeHidden()
  await expect(selector).toHaveCount(0)
  await expect(room(page, 'win-tests 2 members')).toBeVisible()
  await expect(records(page)).toHaveCount(0)
  await connection()
  await expect(selector).toHaveValue('')
  await codex.click()
  await page.getByRole('button', { name: 'Show older' }).click()
  await expect(records(page)).toHaveCount(5)
  await page.getByRole('button', { name: 'Clear history' }).click()
  await expect(dialog).toContainText('on Local engine.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(
    (await audit(page).include('[data-region="side-bar"]').analyze())
      .violations,
  ).toEqual([])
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
  await expect(page.getByText(/update is ready/)).toBeVisible()
  await page.getByRole('button', { name: 'Clear selection' }).click()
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
  await expect(standup).toHaveAttribute('aria-current', 'true')
  await expect(agents(page)).toHaveCount(4)
  await toggle()
  await expect(standup).toHaveCount(0)
  await toggle()
  await expect(standup).not.toHaveAttribute('aria-current', 'true')
  await expect(agents(page)).toHaveCount(4)
})

test('two windows share grouping but keep their own targets and filters', async ({
  page,
  context,
}) => {
  const other = await context.newPage()
  await other.goto(page.url())
  await other.getByRole('tab', { name: 'Pager' }).click()
  await room(other, 'win-tests 2 members').click()
  await agent(page, /^Codex/).click()
  await page.getByRole('button', { name: 'Group agents by' }).click()
  await page.getByRole('menuitemradio', { name: 'Machine' }).click()
  await expect(
    other.getByRole('heading', { name: 'MacBook-Pro' }),
  ).toBeVisible()
  await page
    .getByRole('textbox', { name: 'Filter agents by name' })
    .fill('codex')
  await expect(agents(page)).toHaveCount(1)
  await expect(agents(other)).toHaveCount(4)
  await expect(
    other.getByRole('region', { name: '#win-tests history' }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Codex 843de0c5 history' }),
  ).toBeVisible()
  await other.reload()
  const activity = other.getByRole('tab', { name: 'Pager' })
  await expect(activity).toBeVisible()
  await expect(
    other.locator('.dv-tabs-container').getByText('Pager', { exact: true }),
  ).toHaveCount(0)
  if ((await activity.getAttribute('aria-selected')) !== 'true')
    await activity.click()
  await expect(
    other.getByRole('heading', { name: 'MacBook-Pro' }),
  ).toBeVisible()
  await other.close()
})

test('a workspace change keeps the Pager tab and drops the previous selection', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
  await agent(page, /^Codex/).click()
  await expect(records(page)).toHaveCount(3)
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await page
    .getByRole('region', { name: 'Recent' })
    .getByRole('button', { name: /^atlas-api/ })
    .click()
  await expect(page.getByRole('tab', { name: 'README.md' })).toHaveCount(0)
  await page
    .locator('.dv-tabs-container')
    .getByText('Pager', { exact: true })
    .click()
  await expect(
    page.getByText('Select a room or an agent to see its messages'),
  ).toBeVisible()
  await expect(records(page)).toHaveCount(0)
})
