import { expect, test } from '@playwright/test'

// The updates of the app (docs/conventions/release.md).
declare global {
  interface Window {
    updateInstalled?: boolean
  }
}

test('an update shows at the end of the status bar, and installs on a click', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--update-ready&viewMode=story&globals=a11y.manual:!true',
  )
  const update = page
    .getByRole('contentinfo', { name: 'Status' })
    .getByRole('button', { name: /^Update to 0\.2\.0/ })
  await expect(update).toBeVisible()
  await update.click()
  await expect
    .poll(() => page.evaluate(() => window.updateInstalled))
    .toBe(true)
})
