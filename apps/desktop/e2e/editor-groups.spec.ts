import { expect, test, type Page } from '@playwright/test'

// Split editor and the focus of the editor groups
// (docs/architecture/workbench.md, "Tabs"). The stories are of macOS.
const files =
  '/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true'
const split =
  '/iframe.html?id=screens-workbench--split-file&viewMode=story&globals=a11y.manual:!true'
const worktree = '~/code/vvorkflow.terminal-tabs'

const editors = (page: Page) =>
  page.getByRole('textbox', { name: 'scratch.md' })
const scratchTabs = (page: Page) =>
  page.getByRole('tab', { name: /^scratch\.md(, preview)?$/ })
const disk = (page: Page) =>
  page.evaluate(
    async (worktree) =>
      (await window.sampleFiles!.read(worktree, 'scratch.md')).text,
    worktree,
  )

const palette = (page: Page) => page.getByRole('combobox', { name: 'Command' })
const commands = (page: Page) =>
  page.getByRole('listbox', { name: 'Commands' }).getByRole('option')

/** Runs a command of the palette by its name, with the keyboard. */
async function runCommand(page: Page, name: string) {
  await page.keyboard.press('F1')
  await palette(page).fill(name)
  await expect(commands(page)).toHaveText([new RegExp(`^${name}`)])
  await page.keyboard.press('Enter')
}

test('Split editor right shows a file in a new pane with one text, and only its last pane asks at the close', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')

  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toBeFocused()
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('Both. ')
  await expect(left).toContainText('Both. # Job queue')
  for (const tab of await scratchTabs(page).all())
    await expect(tab).toHaveAccessibleDescription('Unsaved changes')

  // The left pane keeps the edits, so the close of the right pane asks
  // nothing.
  await page.keyboard.press('Meta+W')
  await expect(editors(page)).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(scratchTabs(page)).toHaveAccessibleDescription('Unsaved changes')
  await expect(left).toContainText('Both. # Job queue')

  await left.focus()
  await page.keyboard.press('Meta+W')
  await page
    .getByRole('dialog', { name: 'Save the changes to scratch.md?' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await expect(scratchTabs(page)).toHaveCount(0)
  expect(await disk(page)).toMatch(/^Both\. # Job queue/)
})

test('a split of a file with edits past the end of the disk text starts at the cursor of the tab', async ({
  page,
}) => {
  // A story with a workspace, whose journal reads the cursor of a tab.
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  await page.keyboard.press('Meta+1')
  await expect(editors(page).first()).toBeFocused()
  await page.keyboard.press('Meta+End')
  await page.keyboard.type('\nA new line\nAnd one more')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')

  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(3)
  await page.keyboard.type('|')
  await expect(editors(page).first()).toContainText('And one mo|re')
})

test('a split keeps the word wrap of the tab, and each pane toggles its own', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')
  const wraps = /\bcm-lineWrapping\b/
  await page.keyboard.press('Alt+z')
  await expect(editors(page)).toHaveClass(wraps)
  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toBeFocused()
  await expect(left).toHaveClass(wraps)
  await expect(right).toHaveClass(wraps)

  // Alt+Z in one pane changes only that pane.
  await page.keyboard.press('Alt+z')
  await expect(right).not.toHaveClass(wraps)
  await expect(left).toHaveClass(wraps)
  await left.focus()
  await page.keyboard.press('Alt+z')
  await expect(left).not.toHaveClass(wraps)
  await expect(right).not.toHaveClass(wraps)
  await right.focus()
  await page.keyboard.press('Alt+z')
  await expect(right).toHaveClass(wraps)
  await expect(left).not.toHaveClass(wraps)
})

test('the panes of a restored split keep their own cursors, and the group keys move the focus between them', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toContainText('# Job queue')

  // The right pane starts on the second line, and the left one on the first.
  await page.keyboard.press('Meta+2')
  await expect(right).toBeFocused()
  await page.keyboard.type('Two ')
  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.type('One ')
  for (const editor of [left, right])
    await expect(editor).toContainText('One # Job queueTwo ')

  // Focus next editor group goes from the last group to the first one.
  await page.keyboard.press('Meta+2')
  await runCommand(page, 'Focus next editor group')
  await expect(left).toBeFocused()
  await runCommand(page, 'Focus previous editor group')
  await expect(right).toBeFocused()
})

test('an undo in either pane undoes the last edit of the file, whichever pane made it', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  const [left, right] = [editors(page).first(), editors(page).last()]
  await expect(right).toContainText('# Job queue')
  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.type('One ')
  await page.keyboard.press('Meta+2')
  await expect(right).toBeFocused()
  await page.keyboard.type('Two ')

  await page.keyboard.press('Meta+1')
  await expect(left).toBeFocused()
  await page.keyboard.press('Meta+z')
  for (const editor of [left, right]) {
    await expect(editor).toContainText('One # Job queue')
    await expect(editor).not.toContainText('Two ')
  }
  await page.keyboard.press('Meta+2')
  await page.keyboard.press('Meta+z')
  for (const editor of [left, right])
    await expect(editor).not.toContainText('One ')
  await page.keyboard.press('Meta+Shift+z')
  for (const editor of [left, right])
    await expect(editor).toContainText('One # Job queue')
})

test('Split editor moves another tab only away from the other tabs of its group', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toContainText('# Job queue')
  const welcome = page.getByRole('tab', { name: 'Welcome', exact: true })
  await welcome.click()

  await runCommand(page, 'Split editor down')
  const scratch = scratchTabs(page)
  await expect
    .poll(async () => {
      const [above, below] = [
        await scratch.boundingBox(),
        await welcome.boundingBox(),
      ]
      return above && below && below.y > above.y
    })
    .toBe(true)

  // The Welcome tab is alone in its group now.
  await welcome.click()
  await page.keyboard.press('F1')
  await palette(page).fill('Split editor')
  await expect(commands(page)).toHaveCount(0)
})

const groupSizes = (page: Page, axis: 'width' | 'height' = 'width') =>
  page
    .locator('.dv-groupview:visible')
    .evaluateAll(
      (groups, axis) =>
        groups.map((group) => group.getBoundingClientRect()[axis]),
      axis,
    )

async function dragDivider(page: Page, axis: 'width' | 'height', index = 0) {
  const divider = page.locator('.dv-sash:visible').nth(index)
  await expect(divider).toBeVisible()
  const box = (await divider.boundingBox())!
  // Two nested dividers can meet at the midpoint of this one.
  const x = box.x + Math.min(60, box.width / 2)
  const y = box.y + Math.min(60, box.height / 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(
    x + (axis === 'width' ? 80 : 0),
    y + (axis === 'height' ? 80 : 0),
    { steps: 8 },
  )
  await page.mouse.up()
  return divider
}

async function expectEqualWidths(page: Page) {
  await expect
    .poll(async () => {
      const sizes = await groupSizes(page)
      return Math.max(...sizes) - Math.min(...sizes)
    })
    .toBeLessThanOrEqual(1)
}

for (const axis of ['width', 'height'] as const) {
  test(`double-clicking an editor divider equalizes its two groups by ${axis}`, async ({
    page,
  }) => {
    await page.goto(files)
    await page
      .getByRole('treeitem', { name: /^scratch\.md/ })
      .press('Meta+ArrowDown')
    await expect(editors(page)).toBeFocused()
    await runCommand(
      page,
      axis === 'width' ? 'Split editor right' : 'Split editor down',
    )
    await expect(editors(page)).toHaveCount(2)
    const gap = async () => {
      const [a, b] = await groupSizes(page, axis)
      return Math.abs(a! - b!)
    }
    const divider = await dragDivider(page, axis)
    await expect.poll(gap).toBeGreaterThan(80)
    await divider.dblclick()
    await expect.poll(gap).toBeLessThanOrEqual(1)
    await dragDivider(page, axis)
    await expect.poll(gap).toBeGreaterThan(80)
    await runCommand(page, 'Reset editor group sizes')
    await expect.poll(gap).toBeLessThanOrEqual(1)
    await expect(editors(page)).toHaveCount(2)
  })
}

test('resetting one divider leaves a third group alone and the palette resets all three', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  await page.keyboard.press('Meta+2')
  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(3)
  await dragDivider(page, 'width', 1)
  const divider = await dragDivider(page, 'width')
  const sizes = await groupSizes(page)
  expect(Math.abs(sizes[0]! - sizes[1]!)).toBeGreaterThan(40)
  await divider.dblclick()
  const after = await groupSizes(page)
  expect(after[2]).toBe(sizes[2])
  expect(Math.abs(after[0]! - after[1]!)).toBeLessThanOrEqual(1)
  await runCommand(page, 'Reset editor group sizes')
  await expectEqualWidths(page)
})

test('an outer divider resizes nested splits as a unit', async ({ page }) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  let count = 2
  const divide = async (group: number, side: 'right' | 'down') => {
    await page.keyboard.press('Meta+' + group)
    await runCommand(page, 'Split editor ' + side)
    await expect(editors(page)).toHaveCount(++count)
  }
  // The right column contains two rows with two panes in each.
  await divide(2, 'down')
  await divide(3, 'right')
  await divide(2, 'right')
  await dragDivider(page, 'width', 2)
  const ratio = async () => {
    const [, a, b] = await groupSizes(page)
    return a! / (a! + b!)
  }
  const before = await ratio()
  const outer = await dragDivider(page, 'width')
  await outer.dblclick({ position: { x: 1, y: 60 } })
  expect(await ratio()).toBeCloseTo(before, 2)

  // Now both sides contain splits along both axes. No single panel spans
  // the width of either column.
  await divide(1, 'down')
  await divide(4, 'right')
  await divide(1, 'right')
  const gap = async () => {
    const [a, b, , , c, d] = await groupSizes(page)
    return Math.abs(a! + b! - (c! + d!))
  }
  await dragDivider(page, 'width')
  await expect.poll(gap).toBeGreaterThan(80)
  await outer.dblclick({ position: { x: 1, y: 60 } })
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await dragDivider(page, 'width')
  await runCommand(page, 'Reset editor group sizes')
  await expectEqualWidths(page)
  await expect(editors(page)).toHaveCount(8)
})

test('a regular tab maximizes and restores its group without changing the saved split', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  const tab = page.getByRole('tab', { name: 'README.md', exact: true }).first()
  const panes = page.getByRole('textbox', { name: 'README.md' })
  await tab.click()
  await expect(panes).toBeFocused()
  await page.keyboard.press('Meta+Backslash')
  await expect(panes).toHaveCount(2)
  await dragDivider(page, 'width')
  const original = await groupSizes(page)
  await tab.dblclick()
  await expect(panes).toHaveCount(1)
  await expect(page.locator('.dv-groupview[inert]')).toHaveCount(1)
  expect((await groupSizes(page))[0]).toBeGreaterThan(original[0]!)
  await page.keyboard.type('While maximized. ')
  await expect(panes).toContainText('While maximized.')
  const saved = () =>
    page.evaluate(
      () =>
        window.savedWorkspaces?.['~/code/vvorkflow.vvorkflow-workspace']
          ?.groups,
    )
  await expect
    .poll(async () => (await saved())?.[0]?.tabs[0]?.editor?.draft?.text)
    .toContain('While maximized.')
  const groups = await saved()
  expect(groups?.[0]?.tabs[0]?.path).toBe('README.md')
  expect(groups?.[0]?.tabs[1]?.kind).toBe('terminal')
  expect(groups?.[1]).toMatchObject({
    position: {
      reference: 0,
      direction: 'right',
      width: expect.closeTo(original[1]! / (original[0]! + original[1]!), 2),
    },
  })
  await tab.dblclick()
  await expect.poll(() => groupSizes(page)).toEqual(original)
  await expect(panes).toHaveCount(2)
  await expect(page.locator('.dv-groupview[inert]')).toHaveCount(0)
  await runCommand(page, 'Toggle maximized editor group')
  await expect(panes).toHaveCount(1)
  await page.keyboard.press('Meta+2')
  await expect(panes).toHaveCount(2)
  await expect(panes.last()).toBeFocused()
})

for (const count of [2, 3]) {
  test(`restoring a maximized group after a resize keeps the proportions of ${count} groups`, async ({
    page,
  }) => {
    await page.goto(split)
    await expect(editors(page)).toHaveCount(2)
    if (count === 3) {
      await page.keyboard.press('Meta+2')
      await page.keyboard.press('Meta+Backslash')
      await expect(editors(page)).toHaveCount(3)
      await runCommand(page, 'Reset editor group sizes')
      await expectEqualWidths(page)
    } else {
      // Restoring must also keep a split that the user has moved.
      await dragDivider(page, 'width')
    }
    const before = await groupSizes(page)
    const total = (sizes: number[]) => sizes.reduce((a, b) => a + b, 0)
    if (count === 2)
      expect(Math.abs(before[0]! - before[1]!)).toBeGreaterThan(80)
    const first = scratchTabs(page).first()
    await first.dblclick()
    await expect(editors(page)).toHaveCount(1)
    const width = count === 2 ? 1750 : 1111
    await page.setViewportSize({ width, height: 740 })
    const resized = expect.poll(async () => total(await groupSizes(page)))
    if (count === 2) await resized.toBeGreaterThan(total(before))
    else await resized.toBeLessThan(total(before))
    const available = total(await groupSizes(page))
    if (count === 2) await first.dblclick()
    else await page.keyboard.press('Meta+3')
    await expect(editors(page)).toHaveCount(count)
    const after = await groupSizes(page)
    expect(total(after)).toBe(available)
    for (const [index, size] of before.entries()) {
      const expected = (size * available) / total(before)
      expect(Math.abs(after[index]! - expected)).toBeLessThanOrEqual(1)
    }
  })
}

test('closing the last tab of a maximized group leaves the other editor usable', async ({
  page,
}) => {
  await page.goto(split)
  await expect(editors(page)).toHaveCount(2)
  const groups = page.locator('.dv-groupview')
  // Only the right group has a single tab.
  await scratchTabs(page).last().dblclick()
  await expect(groups.first()).toHaveAttribute('aria-hidden', 'true')
  await expect(groups.first()).toHaveJSProperty('inert', true)
  await expect(editors(page)).toBeFocused()
  await page.keyboard.press('Meta+w')
  await expect(groups).toHaveCount(1)
  await expect(groups).toHaveJSProperty('inert', false)
  await expect(groups).not.toHaveAttribute('aria-hidden')
  await editors(page).click()
  await expect(editors(page)).toBeFocused()
  await page.keyboard.type('Still editable.')
  await expect(editors(page)).toContainText('Still editable.')
})

test('double-clicking a preview keeps it without maximizing either group', async ({
  page,
}) => {
  await page.goto(files)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(editors(page)).toBeFocused()
  await page.keyboard.press('Meta+Backslash')
  await expect(editors(page)).toHaveCount(2)
  await page
    .getByRole('treeitem', { name: /^README\.md/ })
    .first()
    .click()
  await page.getByRole('tab', { name: 'README.md, preview' }).dblclick()
  const kept = page.getByRole('tab', { name: 'README.md', exact: true })
  await expect(kept).toBeVisible()
  expect(await groupSizes(page)).toHaveLength(2)
  await kept.dblclick()
  await expect.poll(() => groupSizes(page)).toHaveLength(1)
  await kept.dblclick()
  await expect.poll(() => groupSizes(page)).toHaveLength(2)
})

test('the vertical wheel scrolls an overflowing tab strip horizontally', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--many-tabs&viewMode=story&globals=a11y.manual:!true',
  )
  const strip = page.locator('.dv-tabs-container').first()
  await expect
    .poll(() => strip.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeGreaterThan(100)
  await strip.hover()
  await strip.evaluate((el) => {
    el.scrollLeft = 0
  })
  const offset = () => strip.evaluate((el) => el.scrollLeft)
  await page.mouse.wheel(0, 80)
  await expect.poll(offset).toBeGreaterThan(0)
  await page.mouse.wheel(0, -100)
  await expect.poll(offset).toBe(0)
})
