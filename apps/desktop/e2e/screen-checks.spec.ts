import { expect, test } from '@playwright/test'
import { FOCUS_GUARD, screenProblems } from './screen-checks.js'

// The checks of the screens leave out the focus guards of Base UI, and
// nothing else (`screen-checks.ts`).

const noProblems = { violations: [], smallTargets: [], overflowing: [] }

test('the screen checks leave out the focus guards that Base UI gives a role for VoiceOver, and not a control like them', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'webkit',
    'Base UI gives its focus guards a role only in WebKit.',
  )
  // Base UI reads the system from `navigator.platform`. On macOS it gives
  // the guards of a popover `role="button"`, as for VoiceOver.
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'platform', {
      get: () => 'MacIntel',
    }),
  )
  await page.goto(
    '/iframe.html?id=screens-details--dark&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('button', { name: 'win-tests details' }).click()
  await page.getByRole('dialog', { name: 'win-tests' }).waitFor()
  await page.mouse.move(0, 0)
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  expect(
    await page.locator(`${FOCUS_GUARD}[role="button"]`).count(),
  ).toBeGreaterThan(0)
  expect(await screenProblems(page)).toEqual(noProblems)

  // The same span without the mark of a guard is a control with no name and
  // a target of 1 by 1 CSS pixels.
  await page.locator('#storybook-root').evaluate((root) => {
    const span = document.createElement('span')
    span.setAttribute('role', 'button')
    span.tabIndex = 0
    span.style.cssText = 'display: inline-block; width: 1px; height: 1px'
    root.append(span)
  })
  const problems = await screenProblems(page)
  expect(problems.violations.map(({ rule }) => rule)).toEqual([
    'aria-command-name',
  ])
  expect(problems.smallTargets).toEqual([
    { target: 'span ', width: 1, height: 1 },
  ])
})
