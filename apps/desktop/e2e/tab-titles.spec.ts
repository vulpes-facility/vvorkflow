import { expect, test, type Locator, type Page } from '@playwright/test'

// The width and the tooltip of the tabs of the editor area
// (docs/conventions/design.md, "Editor tabs").
declare global {
  interface Window {
    browserCalls?: string[]
  }
}

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`
const tooltip = (page: Page) => page.locator('[data-slot="tooltip-content"]')
const diffTitle = 'workspace-tab-restoration.ts (changes)'
const reviewTitle = 'terminal-session-acknowledgments.ts (Working Tree)'

/** The text of a tab and the parts of its title, with their widths. */
function titleOf(tab: Locator) {
  return tab.evaluate((element) => {
    const parts = [
      ...element.querySelectorAll<HTMLElement>(
        '[data-slot="tooltip-trigger"] > span:last-child > span',
      ),
    ].map((part) => ({
      text: part.textContent ?? '',
      shown: part.clientWidth,
      whole: part.scrollWidth,
    }))
    return {
      width: element.getBoundingClientRect().width,
      overflow: element.scrollWidth - element.clientWidth,
      parts,
    }
  })
}

async function openLongTabs(page: Page) {
  await page.goto(story('long-tab-names'))
  await expect(page.getByRole('tab', { name: diffTitle })).toBeAttached()
  await page.evaluate(() => document.fonts.ready)
}

test('a tab is as wide as its title up to the token, and a file tab keeps its suffix', async ({
  page,
}) => {
  await openLongTabs(page)
  const widest = await page.evaluate(() =>
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        '--vv-tab-max-w',
      ),
    ),
  )
  expect(widest).toBeGreaterThan(0)

  // A short title keeps its width, with no ellipsis.
  const welcome = await titleOf(page.getByRole('tab', { name: 'Welcome' }))
  expect(welcome.width).toBeLessThan(widest)
  expect(welcome.parts.map(({ shown, whole }) => whole - shown)).toEqual([0])

  // Each tab ends at the token, and its content stays in its bounds.
  for (const tab of await page.getByRole('tab').all()) {
    if (!(await tab.locator('.dv-react-part').count())) continue
    const { width, overflow } = await titleOf(tab)
    expect(width).toBeLessThanOrEqual(widest + 0.5)
    expect(overflow).toBeLessThanOrEqual(0)
  }

  // The name ends with an ellipsis, and the suffix stays whole.
  for (const [title, suffix] of [
    [diffTitle, ' (changes)'],
    [reviewTitle, ' (Working Tree)'],
    ['workbench-tab-titles-and-tooltips.md (preview)', ' (preview)'],
  ]) {
    const { parts } = await titleOf(page.getByRole('tab', { name: title }))
    expect(parts[0]!.whole).toBeGreaterThan(parts[0]!.shown)
    expect(parts[1]!.text).toBe(suffix)
    expect(parts[1]!.whole).toBeLessThanOrEqual(parts[1]!.shown)
  }

  // A suffix that is longer than the tab leaves the start of the name.
  const range = await titleOf(
    page.getByRole('tab', { name: /^tokens\.css \(a41c9e20 → 94331de0\)$/ }),
  )
  expect(range.parts[0]!.shown).toBeGreaterThan(0)
  expect(range.width).toBeLessThanOrEqual(widest + 0.5)

  // A terminal and a page end with an ellipsis too.
  for (const name of [
    /^claude ~\/code\/vvorkflow\.terminal-tabs feat\/workbench-tab-maximum-width$/,
    'storybook.preview.vvorkflow-desktop.internal.example.com',
  ]) {
    const { width, parts } = await titleOf(page.getByRole('tab', { name }))
    expect(width).toBeLessThanOrEqual(widest + 0.5)
    expect(parts[0]!.whole).toBeGreaterThan(parts[0]!.shown)
  }
})

test('the tooltip of a tab shows the whole title and the path, stays under the pointer, and Escape closes it', async ({
  page,
}) => {
  await openLongTabs(page)
  const review = page.getByRole('tab', { name: reviewTitle })
  await review.locator('[data-slot="tooltip-trigger"]').hover()
  await expect(tooltip(page)).toHaveText(
    reviewTitle +
      '~/code/vvorkflow.terminal-tabs/apps/desktop/src/shared/api/terminal-session-acknowledgments.ts',
  )
  // The pointer can move onto the tooltip (WCAG 2.2 SC 1.4.13).
  await tooltip(page).hover()
  await expect(tooltip(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)

  // The close icon has its own name, so the tooltip of the tab closes on it.
  await review.locator('[data-slot="tooltip-trigger"]').hover()
  await expect(tooltip(page)).toBeVisible()
  await review.locator('[data-pointer-target]').hover()
  await expect(tooltip(page)).toHaveCount(0)

  // The menu of the tab closes the tooltip, and the focus that the menu gives
  // back to the tab does not open it again. A drag closes it too.
  await review.locator('[data-slot="tooltip-trigger"]').hover()
  await expect(tooltip(page)).toBeVisible()
  await review.click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(tooltip(page)).toHaveCount(0)
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(review).toBeFocused()
  // The tooltip would render in the frames after the focus.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
  await expect(tooltip(page)).toHaveCount(0)
  await review.locator('[data-slot="tooltip-trigger"]').hover()
  await expect(tooltip(page)).toBeVisible()
  // A drag of pointer events starts after a move of a few pixels.
  const box = (await review.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 24, y, { steps: 6 })
  await expect(tooltip(page)).toHaveCount(0)
  await page.mouse.move(x, y, { steps: 6 })
  await page.mouse.up()
})

// A tab tooltip is one line above the tab, so it covers neither the tab nor
// the page of a browser tab. A line that does not fit above the tab, in a
// narrow window, opens under the tab (docs/conventions/design.md, "Editor
// tabs", rule 4).
for (const { width, side } of [
  { width: 1440, side: 'top' },
  { width: 800, side: 'bottom' },
] as const) {
  test(`in a window of ${width} CSS pixels, the tooltip of a long tab opens ${side === 'top' ? 'above' : 'under'} the tab`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await openLongTabs(page)
    const review = page.getByRole('tab', { name: reviewTitle })
    await review.scrollIntoViewIfNeeded()
    await review.locator('[data-slot="tooltip-trigger"]').hover()
    const open = tooltip(page).and(page.locator('[data-open]'))
    await expect(open).toHaveAttribute('data-side', side)
    // The tooltip has its place and its size.
    await page.evaluate(() =>
      Promise.allSettled(
        document.getAnimations().map((animation) => animation.finished),
      ),
    )
    const tabBox = (await review.boundingBox())!
    const tipBox = (await open.boundingBox())!
    if (side === 'top')
      expect(tipBox.y + tipBox.height).toBeLessThanOrEqual(tabBox.y)
    else expect(tipBox.y).toBeGreaterThanOrEqual(tabBox.y + tabBox.height)
  })
}

test('a keyboard focus of a tab shows its tooltip at once', async ({
  page,
}) => {
  await openLongTabs(page)
  // F6 moves from the activity bar to the side bar, then to the tabs.
  await page.getByRole('tab', { name: 'Explorer', exact: true }).focus()
  await page.keyboard.press('F6')
  await page.keyboard.press('F6')
  const active = page.getByRole('tab', {
    name: 'workspace-tab-restoration.ts',
    exact: true,
  })
  await expect(active).toBeFocused()
  // The tooltip of the Explorer icon can still fade out.
  await expect(
    tooltip(page).filter({ hasText: 'workspace-tab-restoration.ts~' }),
  ).toHaveText(
    'workspace-tab-restoration.ts' +
      '~/code/vvorkflow.terminal-tabs/apps/desktop/src/pages/workbench/ui/editor-area/workspace-tab-restoration.ts',
  )
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: diffTitle })).toBeFocused()
  // The tooltip of the tab before can still fade out.
  await expect(tooltip(page).filter({ hasText: diffTitle })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tooltip(page)).toHaveCount(0)
  await expect(page.getByRole('tab', { name: diffTitle })).toBeFocused()
})

/**
 * The row of the tabs of each group: the width that it scrolls, the width
 * of its tabs, the place after its last tab, the count of the hidden tabs
 * and the tabs that do not show whole.
 */
function rows(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.dv-groupview')].map((group) => {
      const row = group.querySelector<HTMLElement>('.dv-tabs-container')!
      const box = row.getBoundingClientRect()
      const tabs = [...row.querySelectorAll('.dv-tab')].map((tab) =>
        tab.getBoundingClientRect(),
      )
      const header = group
        .querySelector('.dv-tabs-and-actions-container')!
        .getBoundingClientRect()
      const last = tabs.at(-1)!
      const after = Math.min(last.right + 8, header.right - 2)
      return {
        scroll: row.scrollWidth,
        tabs: tabs.reduce((sum, tab) => sum + tab.width, 0),
        afterLast:
          document
            .elementFromPoint(after, header.top + header.height / 2)
            ?.closest('.dv-void-container') !== null,
        room: header.right - last.right,
        count: Number(
          group.querySelector('.dv-tabs-overflow-dropdown-default > span')
            ?.textContent ?? 0,
        ),
        // Dockview counts each tab that does not show whole in its row.
        hidden: tabs.filter(
          (tab) => tab.left < box.left || tab.right > box.right,
        ).length,
        group: group.getBoundingClientRect().width,
        header: header.width,
        // The part of the row that shows.
        width: box.width,
        // A tab out of view still has its width.
        widest: Math.max(...tabs.map((tab) => tab.width)),
      }
    }),
  )
}

// A tab cuts a long title at the token, and its row is as wide as the tabs
// that it draws (docs/conventions/design.md, "Editor tabs").
test('the row of the tabs is as wide as its tabs, with long titles, many tabs and a narrow group', async ({
  page,
}) => {
  await openLongTabs(page)
  for (const row of await rows(page)) {
    expect(Math.abs(row.scroll - row.tabs)).toBeLessThanOrEqual(1)
    // The empty part after the last tab is the void of the header.
    if (row.room > 12) expect(row.afterLast).toBe(true)
  }

  await page.goto(story('many-tabs'))
  await expect(page.getByRole('tab', { name: 'workbench.md' })).toBeAttached()
  await page.evaluate(() => document.fonts.ready)
  // The count follows a scroll of the row to the selected tab.
  await expect
    .poll(async () =>
      (await rows(page)).every(
        (row) =>
          Math.abs(row.scroll - row.tabs) <= 1 && row.count === row.hidden,
      ),
    )
    .toBe(true)
  for (const row of await rows(page)) {
    expect(Math.abs(row.scroll - row.tabs)).toBeLessThanOrEqual(1)
    expect(row.count).toBe(row.hidden)
  }

  await page.setViewportSize({ width: 320, height: 640 })
  await openLongTabs(page)
  for (const row of await rows(page)) {
    expect(row.widest).toBeLessThanOrEqual(row.group + 0.5)
    // A tab is never wider than the part of the row that shows.
    expect(row.widest).toBeLessThanOrEqual(row.width + 0.5)
    expect(Math.abs(row.scroll - row.tabs)).toBeLessThanOrEqual(1)
  }

  // Two groups side by side in a narrow window: each header is narrower than
  // the token, so the limit of the header cuts each tab.
  await page.setViewportSize({ width: 400, height: 640 })
  await openLongTabs(page)
  await page.getByRole('tab', { name: diffTitle }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Split right' }).click()
  await expect(page.locator('.dv-groupview')).toHaveCount(2)
  const widest = await page.evaluate(() =>
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        '--vv-tab-max-w',
      ),
    ),
  )
  const narrow = await rows(page)
  expect(narrow.some((row) => row.header < widest)).toBe(true)
  for (const row of narrow) {
    expect(row.widest).toBeLessThanOrEqual(row.header + 0.5)
    expect(row.widest).toBeLessThanOrEqual(row.width + 0.5)
    expect(Math.abs(row.scroll - row.tabs)).toBeLessThanOrEqual(1)
  }
})

test('the selected tab of each group and a focused tab show in their row', async ({
  page,
}) => {
  await page.goto(story('many-tabs'))
  await expect(page.getByRole('tab', { name: 'workbench.md' })).toBeAttached()
  await page.evaluate(() => document.fonts.ready)
  // Whether the whole tab is inside the part of its row that shows. A scroll
  // offset is a whole pixel, so the last tab can pass the row by a fraction.
  const shown = (tab: Locator) =>
    tab.evaluate((element) => {
      const tab = element.getBoundingClientRect()
      const row = element.parentElement!.getBoundingClientRect()
      return tab.left > row.left - 1 && tab.right < row.right + 1
    })
  await expect
    .poll(() => shown(page.getByRole('tab', { name: 'workbench.md' })))
    .toBe(true)
  await expect
    .poll(() => shown(page.getByRole('tab', { name: 'scratch.md' })))
    .toBe(true)
  const first = page.getByRole('tab', { name: 'Welcome' })
  expect(await shown(first)).toBe(false)

  await page.getByRole('tab', { name: 'Explorer', exact: true }).focus()
  await page.keyboard.press('F6')
  await page.keyboard.press('F6')
  await expect(page.getByRole('tab', { name: 'workbench.md' })).toBeFocused()
  await page.keyboard.press('Home')
  await expect(first).toBeFocused()
  await expect.poll(() => shown(first)).toBe(true)
})

// A tooltip of the tab strip opens above the tab, so it leaves the page of a
// browser tab shown; a tooltip over the page hides it.
test('the tooltip of a browser tab leaves the page shown, and a tooltip over the page hides it', async ({
  page,
}) => {
  await page.goto(story('browser'))
  await page.getByRole('tab', { name: 'Explorer', exact: true }).focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await combobox.fill('new brow')
  await combobox.press('Enter')
  const address = page.getByRole('textbox', { name: 'Address' })
  await address.fill('example.com')
  await address.press('Enter')
  const last = () =>
    page.evaluate(() => (window.browserCalls ?? []).at(-1) ?? '')
  await expect.poll(last).toBe('place true')
  const open = tooltip(page).and(page.locator('[data-open]'))

  const tab = page.getByRole('tab', { name: 'example.com' })
  await tab.locator('[data-slot="tooltip-trigger"]').hover()
  await expect(open).toHaveText('example.comhttps://example.com/')
  // The tooltip has its place and its size, and the layer watch has run.
  await page.evaluate(async () => {
    await Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    )
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  expect(await last()).toBe('place true')
  await expect(open).toHaveAttribute('data-side', 'top')

  // The tooltip of Reload opens over the top of the page.
  await page.getByRole('button', { name: 'Reload' }).hover()
  await expect(open).toHaveText('Reload')
  await expect.poll(last).toBe('place false')
  await page.mouse.move(0, 0)
  await expect(tooltip(page)).toHaveCount(0)
  await expect.poll(last).toBe('place true')
})
