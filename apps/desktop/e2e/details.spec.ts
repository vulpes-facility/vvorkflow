import { expect, test, type Page } from '@playwright/test'
import { tabToControl } from './keyboard.js'

// The details of a side bar view open with no change of the layout: short
// details in a popover, long text in a modal (docs/conventions/design.md,
// "Side bar views"). The story shows a browser page next to the view, whose
// browser records each call.
declare global {
  interface Window {
    browserCalls?: string[]
  }
}

const story =
  '/iframe.html?id=screens-details--dark&viewMode=story&globals=a11y.manual:!true'

/** The place and the size of each heading, row and button of the side bar. */
const layout = (page: Page) =>
  page
    .locator('[data-region="side-bar"]')
    .locator('h2, h3, li, button')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )

/** Waits for the end of the animations, such as the exit of a popover. */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )

const lastCall = (page: Page) =>
  page.evaluate(() => (window.browserCalls ?? []).at(-1))

const tooltips = (page: Page) => page.locator('[data-slot="tooltip-content"]')

test('a details popover opens by click, Enter and Space, changes no layout, and Escape gives the focus back', async ({
  page,
}) => {
  await page.goto(story)
  const trigger = page.getByRole('button', { name: 'win-tests details' })
  const popover = page.getByRole('dialog', { name: 'win-tests' })
  await trigger.waitFor()
  const before = await layout(page)

  await trigger.click()
  await expect(popover).toContainText('Windows installer checks')
  await expect(popover.getByRole('list', { name: 'Members' })).toContainText(
    'Antigravity 3125',
  )
  await settled(page)
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(trigger).toBeFocused()

  for (const key of ['Enter', 'Space']) {
    await trigger.press(key)
    await expect(popover).toBeVisible()
    await expect(popover).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(trigger).toBeFocused()
  }
})

test('a click outside closes the popover; the focus goes back to the trigger only when the click leaves no focus', async ({
  page,
}) => {
  await page.goto(story)
  const trigger = page.getByRole('button', { name: 'win-tests details' })
  const popover = page.getByRole('dialog', { name: 'win-tests' })
  const address = page.getByRole('textbox', { name: 'Address' })

  // The area of the page takes no focus.
  await trigger.click()
  await expect(popover).toBeFocused()
  const field = await address.boundingBox()
  if (!field) throw new Error('The address bar does not show.')
  await page.mouse.click(field.x + field.width / 2, field.y + 200)
  await expect(popover).toBeHidden()
  await settled(page)
  await expect(trigger).toBeFocused()

  // A control keeps the focus that the click gave it, also after the exit
  // animation of the popover.
  await trigger.click()
  await expect(popover).toBeFocused()
  await address.click()
  await expect(popover).toBeHidden()
  await settled(page)
  await expect(address).toBeFocused()

  // The next popover keeps the focus too. The popover of the lower row opens
  // first, because a popover covers the rows under its trigger.
  const lower = page.getByRole('dialog', { name: 'release' })
  await page.getByRole('button', { name: 'release details' }).click()
  await expect(lower).toBeFocused()
  await trigger.click()
  await expect(popover).toBeFocused()
  await expect(lower).toBeHidden()
  await settled(page)
  await expect(popover).toBeFocused()
})

test('the trigger closes the popover, and Tab moves the focus out of it, because it is not modal', async ({
  page,
}) => {
  await page.goto(story)
  const trigger = page.getByRole('button', { name: 'win-tests details' })
  const popover = page.getByRole('dialog', { name: 'win-tests' })

  await trigger.click()
  await expect(popover).toBeFocused()
  await trigger.click()
  await expect(popover).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.press('Enter')
  await expect(popover).toBeFocused()
  await tabToControl(page)
  await expect(popover).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'release 3 members' }),
  ).toBeFocused()
})

test('a popover gives up the keyboard as soon as it starts to close, and the trigger gets the focus at its end', async ({
  page,
}) => {
  await page.goto(story)
  // A slow exit animation keeps the closed popover on the screen, as a slow
  // machine does.
  await page.addStyleTag({
    content:
      '[data-slot="popover-content"][data-closed] { animation-duration: 1s !important; }',
  })
  const trigger = page.getByRole('button', { name: 'win-tests details' })
  const popup = page.locator('[data-slot="popover-content"]')
  await trigger.click()
  await expect(popup).toBeFocused()
  await page.keyboard.press('Escape')
  // The closed popover takes no key and no focus during its exit animation.
  await expect(popup).toHaveAttribute('data-closed', '')
  await expect(popup).toHaveAttribute('inert', '')
  await expect(popup).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('a message opens its full text in a modal, with no change of the layout', async ({
  page,
}) => {
  await page.goto(story)
  const row = page.getByRole('button', {
    name: /^Antigravity 3125 to Codex 843d/,
  })
  await row.waitFor()
  const before = await layout(page)
  await row.click()
  const dialog = page.getByRole('dialog', {
    name: 'Antigravity 3125 to Codex 843d',
  })
  await expect(dialog).toContainText('with no lost output')
  await settled(page)
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(row).toBeFocused()
})

test('a browser page hides while a popover is open over it', async ({
  page,
}) => {
  await page.goto(story)
  await expect.poll(() => lastCall(page)).toBe('place true')

  await page.getByRole('button', { name: 'win-tests details' }).click()
  await expect(page.getByRole('dialog', { name: 'win-tests' })).toBeVisible()
  // Only the popover is open: a tooltip would hide the page too.
  await expect(tooltips(page)).toHaveCount(0)
  await expect.poll(() => lastCall(page)).toBe('place false')

  // The trigger gets the focus back, and can show its tooltip, which a
  // second Escape closes (WCAG 2.2 SC 1.4.13).
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await expect(tooltips(page)).toHaveCount(0)
  await expect.poll(() => lastCall(page)).toBe('place true')
})

test('a popover stays in a window of 320 CSS pixels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story)
  for (const name of ['win-tests', 'release']) {
    await page.getByRole('button', { name: `${name} details` }).click()
    const popover = page.getByRole('dialog', { name })
    await expect(popover).toBeVisible()
    await settled(page)
    const box = await popover.boundingBox()
    expect(box?.x).toBeGreaterThanOrEqual(0)
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320)
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
  }
})
