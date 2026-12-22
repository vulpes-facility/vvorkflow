import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

/**
 * The focus guards of Base UI: spans of 1 by 1 CSS pixels, visually hidden
 * and fixed at the top left of the window, that keep the focus order of a
 * popup. In WebKit on macOS and iOS, Base UI gives them `role="button"`, so
 * that its focus trap also catches the cursor of VoiceOver; elsewhere they
 * are `aria-hidden`. They are focus sentinels and not controls, so the
 * checks of a screen leave them out. Their fixed place never makes a
 * horizontal scroll.
 */
export const FOCUS_GUARD = '[data-base-ui-focus-guard]'

/**
 * The axe-core audit of the screens, which each check of a spec MUST use
 * (docs/conventions/design.md, "Accessibility"): the WCAG 2.2 Level A and AA
 * rules, also on an open tooltip, popover or dialog, which is in a portal
 * outside the part that the spec audits, and with no focus guard of Base
 * UI. A spec adds the part that it audits with `include`.
 */
export const audit = (page: Page) =>
  new AxeBuilder({ page })
    .include('[data-slot="tooltip-content"]')
    .include('[data-slot="popover-content"]')
    .include('[data-slot="dialog-content"]')
    .exclude(FOCUS_GUARD)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])

/**
 * What fails the checks of a screen (docs/conventions/design.md,
 * "Accessibility"): the WCAG 2.2 Level A and AA rules of axe-core, the
 * pointer targets under 24 by 24 CSS pixels, and the horizontal scroll.
 */
export async function screenProblems(page: Page) {
  // A control can be ready while its opacity or size is still changing.
  // The editor cursor blinks forever, so only wait for effects that end.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getComputedTiming().endTime === Infinity,
      ),
  )

  const results = await audit(page).include('#storybook-root').analyze()
  const violations = results.violations.map(({ id: rule, nodes }) => ({
    rule,
    targets: nodes.map((node) => node.target),
  }))

  // WCAG 2.2 SC 2.5.8: each pointer target is 24 by 24 CSS pixels or more.
  // A separator is left out: it is a 1 px line that passes by the spacing
  // exception of the criterion, and the arrow keys also move it. The input
  // of a terminal is left out too: it is invisible and takes the keys and
  // the IME, and the pointer target is the whole terminal screen.
  const smallTargets = await page.evaluate((guard) => {
    const selector = [
      'button',
      'a[href]',
      'input',
      'select',
      'textarea',
      '[role="tab"]',
      '[role="button"]',
      '[role="link"]',
      '[data-pointer-target]',
    ].join(', ')
    return [
      ...document.querySelectorAll<HTMLElement>(
        `:is(#storybook-root, [data-slot="dialog-content"], [data-slot="popover-content"]) :is(${selector})`,
      ),
    ]
      .filter(
        (element) =>
          element.getClientRects().length > 0 &&
          !element.matches('.xterm-helper-textarea') &&
          !element.matches(guard) &&
          // A link in a sentence is exempt (SC 2.5.8, inline).
          !element.hasAttribute('data-inline-link'),
      )
      .map((element) => {
        const { width, height } = element.getBoundingClientRect()
        const name = element.getAttribute('aria-label') ?? element.title ?? ''
        return {
          target: `${element.tagName.toLowerCase()} ${name || element.textContent?.trim()}`,
          width,
          height,
        }
      })
      .filter(({ width, height }) => width < 24 || height < 24)
  }, FOCUS_GUARD)

  // WCAG 2.2 SC 1.4.10: no horizontal scroll, in the page or in a scroll area.
  const overflowing = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll<HTMLElement>(
        '[role="region"], [data-slot="dialog-content"], [data-slot="popover-content"]',
      ),
    ]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map(
        (element) =>
          element.getAttribute('aria-label') ?? element.tagName.toLowerCase(),
      ),
  )

  return { violations, smallTargets, overflowing }
}
