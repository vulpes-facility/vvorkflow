import { expect, test, type Page } from '@playwright/test'

// The selected tab of each group stays in its row when the row changes
// width, as VS Code reveals its active tab at each layout
// (docs/conventions/design.md, "Editor tabs", rule 5).

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

/** The CSS pixels of the selected tab of each group that are out of its row. */
const hidden = (page: Page) =>
  page.locator('.dv-groupview:visible .dv-tabs-container').evaluateAll((rows) =>
    rows.map((row) => {
      const tab = row.querySelector('.dv-active-tab')
      if (!tab) return 0
      const box = row.getBoundingClientRect()
      const shown = tab.getBoundingClientRect()
      return Math.round(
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

test('the selected tab of a group stays in view when a divider narrows the group', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(story('many-tabs'))
  const groups = page.locator('.dv-groupview:visible')
  await expect(groups).toHaveCount(2)
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => hidden(page)).toEqual([0, 0])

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
