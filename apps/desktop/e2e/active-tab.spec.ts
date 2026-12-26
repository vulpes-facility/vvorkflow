import { expect, test, type Locator, type Page } from '@playwright/test'

// The selected tab of each group stays in its row when the row changes
// width or the group moves, as VS Code reveals its active tab at each layout
// (docs/conventions/design.md, "Editor tabs", rule 5).

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

/**
 * The whole CSS pixels of the selected tab of each group that are out of its
 * row. A part under 1 px is a remainder of the layout, such as in a row at
 * its largest scroll, which a scroll in whole pixels cannot remove.
 */
const hidden = (page: Page) =>
  page.locator('.dv-groupview:visible .dv-tabs-container').evaluateAll((rows) =>
    rows.map((row) => {
      const tab = row.querySelector('.dv-active-tab')
      if (!tab) return null
      const box = row.getBoundingClientRect()
      const shown = tab.getBoundingClientRect()
      return Math.floor(
        Math.max(0, box.left - shown.left, shown.right - box.right),
      )
    }),
  )

test('the selected tab stays in view after the window narrows from 2160 to 320 px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2160, height: 900 })
  await page.goto(story('long-tab-names'))
  await expect(
    page.getByRole('tab', { name: 'workspace-tab-restoration.ts (changes)' }),
  ).toBeAttached()
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => hidden(page)).toEqual([0])
  await page.setViewportSize({ width: 320, height: 900 })
  await expect.poll(() => hidden(page)).toEqual([0])
  // A wider window keeps it in view too.
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(() => hidden(page)).toEqual([0])
})

async function manyTabs(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(story('many-tabs'))
  const groups = page.locator('.dv-groupview:visible')
  await expect(groups).toHaveCount(2)
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => hidden(page)).toEqual([0, 0])
  return groups
}

test('the selected tab of a group stays in view when a divider narrows the group', async ({
  page,
}) => {
  const groups = await manyTabs(page)

  // The divider between the groups moves 500 px to the left.
  const divider = page.locator('.dv-sash:visible').first()
  const box = (await divider.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + Math.min(60, box.height / 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 500, y, { steps: 10 })
  await page.mouse.up()
  expect(
    await groups
      .first()
      .evaluate((group) => group.getBoundingClientRect().width),
  ).toBeLessThan(500)
  await expect.poll(() => hidden(page)).toEqual([0, 0])
})

async function split(page: Page, direction: 'down' | 'right') {
  const name = `Split editor ${direction}`
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill(name)
  await page.getByRole('option', { name }).click()
}

test('Split editor down and closing the new group keep the selected tab in view', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  const row = groups.first().locator('.dv-tabs-container')
  const width = await row.evaluate((el) => el.clientWidth)
  // The left group gets a new parent, but its row keeps the same width.
  await split(page, 'down')
  await expect(groups).toHaveCount(3)
  expect(await row.evaluate((el) => el.clientWidth)).toBe(width)
  await expect.poll(() => hidden(page)).toEqual([0, 0, 0])

  // Closing the last tab below moves the original group back.
  await groups
    .nth(1)
    .getByRole('tab', { name: 'workbench.md', exact: true })
    .click({ button: 'middle' })
  await expect(groups).toHaveCount(2)
  await expect.poll(() => hidden(page)).toEqual([0, 0])
})

test('closing an outer split keeps the selected tab of a nested group in view', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  for (const direction of ['down', 'right', 'down'] as const) {
    await groups.first().locator('.dv-active-tab').click()
    await split(page, direction)
  }
  await expect.poll(() => hidden(page)).toEqual([0, 0, 0, 0, 0])
  // Close the first split below. The top pair moves with its parent.
  await groups.nth(3).locator('.dv-active-tab').click({ button: 'middle' })
  await expect.poll(() => hidden(page)).toEqual([0, 0, 0, 0])
})

/** Scroll the left group away from its selected tab. */
async function scrollLeftGroup(page: Page) {
  const row = page.locator('.dv-groupview:visible .dv-tabs-container').first()
  await expect
    .poll(() => row.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeGreaterThan(300)
  // The selected tab is the last one, so the row shows its end.
  const offset = () => row.evaluate((el) => el.scrollLeft)
  const end = await offset()
  await row.hover()
  await page.mouse.wheel(0, -300)
  await expect.poll(offset).toBeLessThan(end - 100)
  return { offset, scrolled: await offset() }
}

async function holdAtBottom(page: Page, from: Locator, group: Locator) {
  const box = (await group.boundingBox())!
  await from.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 12, {
    steps: 8,
  })
}

test('moving a tab to a new group keeps the next selected tab of its old group in view', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  const tab = groups.first().locator('.dv-active-tab')
  await holdAtBottom(page, tab, groups.last())
  await page.mouse.up()
  await expect(groups).toHaveCount(3)
  await expect(tab).toHaveAccessibleName('design.md')
  // Let the last resize of the removed tab reach its observer.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  await expect.poll(() => hidden(page)).toEqual([0, 0, 0])
})

test('a drop below an editor reveals its selected tab and keeps the scroll of the other group', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  const { offset, scrolled } = await scrollLeftGroup(page)
  const file = page.getByRole('treeitem', { name: /^README\.md/ }).first()
  await holdAtBottom(page, file, groups.last())
  await expect(page.getByText('Split down', { exact: true })).toBeVisible()
  await page.mouse.up()
  await expect(groups).toHaveCount(3)
  await expect(
    groups.last().getByRole('tab', { name: 'README.md' }),
  ).toBeVisible()
  await expect.poll(async () => (await hidden(page)).slice(1)).toEqual([0, 0])
  expect(await offset()).toBe(scrolled)
})

test('moving the selected tab to the start of its row lets the row scroll back', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  const tabs = groups.first().getByRole('tab')
  await tabs.last().click()
  const count = await tabs.count()
  for (let step = 1; step < count; step++)
    await page.keyboard.press('Control+Shift+PageUp')
  await expect(tabs.first()).toHaveAccessibleName('workbench.md')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => hidden(page)).toEqual([0, 0])
})

test('splitting the left group keeps the scroll of the previously active right group', async ({
  page,
}) => {
  const groups = await manyTabs(page)
  const right = groups.last()
  // Dockview can measure the header while this group fills both columns.
  await right.locator('.dv-active-tab').click()
  const row = right.locator('.dv-tabs-container')
  const offset = () => row.evaluate((el) => el.scrollLeft)
  await row.evaluate((el) => (el.scrollLeft = 60))
  expect(await offset()).toBe(60)
  const file = page.getByRole('treeitem', { name: /^README\.md/ }).first()
  await holdAtBottom(page, file, groups.first())
  await expect(page.getByText('Split down', { exact: true })).toBeVisible()
  await page.mouse.up()
  await expect(groups).toHaveCount(3)
  await expect
    .poll(async () => (await hidden(page)).slice(0, 2))
    .toEqual([0, 0])
  expect(await offset()).toBe(60)
})

test('a scroll of the user stays after a while, and after a change of the height of the window', async ({
  page,
}) => {
  await manyTabs(page)
  const { offset, scrolled } = await scrollLeftGroup(page)
  await page.waitForTimeout(1000)
  expect(await offset()).toBe(scrolled)
  // The width of the row stays the same, so its scroll stays.
  await page.setViewportSize({ width: 1440, height: 700 })
  await page.waitForTimeout(500)
  expect(await offset()).toBe(scrolled)
})
