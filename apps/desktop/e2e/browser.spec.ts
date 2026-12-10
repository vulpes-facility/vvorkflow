import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The browser panel (docs/architecture.md, "Tools", "Browser panel"). The
// story shows no page: its browser records each call.
declare global {
  interface Window {
    browserCalls?: string[]
  }
}

const story =
  '/iframe.html?id=screens-workbench--browser&viewMode=story&globals=a11y.manual:!true'
const calls = (page: Page) => page.evaluate(() => window.browserCalls ?? [])

async function newBrowserTab(page: Page) {
  await page.goto(story)
  // The shortcuts work only after the story is on the screen.
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await combobox.fill('new brow')
  await combobox.press('Enter')
  const address = page.getByRole('textbox', { name: 'Address' })
  await expect(address).toBeFocused()
  return address
}

test('New browser tab opens a page at an address, and the address bar follows it', async ({
  page,
}) => {
  const address = await newBrowserTab(page)
  await expect(page.getByRole('button', { name: 'Back' })).toBeDisabled()
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await address.fill('example.com')
  await address.press('Enter')
  await expect(address).toHaveValue('https://example.com/')
  await expect(page.getByRole('tab', { name: 'example.com' })).toBeVisible()
  await expect
    .poll(() => calls(page))
    .toContain('open https://example.com/ true')
  await expect.poll(() => calls(page)).toContain('place true')

  await page.getByRole('button', { name: 'Reload' }).click()
  await expect.poll(() => calls(page)).toContain('reload')
})

test('a dialog hides the page, another scheme is refused, and the close of the tab closes the page', async ({
  page,
}) => {
  const address = await newBrowserTab(page)
  await address.fill('example.com')
  await address.press('Enter')
  await expect.poll(() => calls(page)).toContain('place true')

  // The palette is a dialog over the page, which a webview would cover.
  await page.locator('body').press('F1')
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place false')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place true')

  await address.fill('file:///etc/passwd')
  await address.press('Enter')
  await expect(
    page.getByRole('button', { name: 'Address error' }),
  ).toBeVisible()
  await expect(address).toHaveAttribute('aria-invalid', 'true')

  const tab = page.getByRole('tab', { name: 'example.com' })
  await tab.click({ button: 'middle' })
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('close')
})
