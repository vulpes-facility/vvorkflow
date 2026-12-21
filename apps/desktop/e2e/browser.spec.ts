import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The browser panel (docs/architecture.md, "Tools", "Browser panel"). The
// story shows no page: its browser records each call.
declare global {
  interface Window {
    browserCalls?: string[]
    holdBrowserOpens?: boolean
    releaseBrowserOpens?: () => void
    /** The layout reads of the areas of the pages. */
    areaReads?: number
  }
}

const story =
  '/iframe.html?id=screens-workbench--browser&viewMode=story&globals=a11y.manual:!true'
const calls = (page: Page) => page.evaluate(() => window.browserCalls ?? [])

/** Opens a new browser tab with the command palette. */
async function addBrowserTab(page: Page) {
  await page.keyboard.press('F1')
  const combobox = page.getByRole('combobox', { name: 'Command' })
  await combobox.fill('new brow')
  await combobox.press('Enter')
  const address = page.getByRole('textbox', { name: 'Address' }).last()
  await expect(address).toBeFocused()
  return address
}

async function newBrowserTab(page: Page) {
  await page.goto(story)
  // The shortcuts work only after the story is on the screen.
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  return addBrowserTab(page)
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

// Only a page that shows follows the layers of the window: a hidden page
// reads no layout when the window changes.
test('a hidden page reads no layout when the window changes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const read = Element.prototype.getBoundingClientRect
    window.areaReads = 0
    Element.prototype.getBoundingClientRect = function () {
      // The area of a page is under its address bar.
      if (this.previousElementSibling?.querySelector('[aria-label="Address"]'))
        window.areaReads = (window.areaReads ?? 0) + 1
      return read.call(this)
    }
  })
  let address = await newBrowserTab(page)
  for (const host of ['one.example', 'two.example', 'three.example']) {
    await address.fill(host)
    await address.press('Enter')
    await expect.poll(() => calls(page)).toContain(`open https://${host}/ true`)
    // The new tab hides the page.
    address = await addBrowserTab(page)
  }
  const reads = await page.evaluate(async () => {
    window.areaReads = 0
    for (let change = 0; change < 200; change += 1) {
      document.body.appendChild(document.createElement('div')).remove()
      await new Promise((resolve) => setTimeout(resolve))
    }
    await new Promise(requestAnimationFrame)
    return window.areaReads
  })
  expect(reads).toBe(0)
})

// The drawer of a narrow window covers the editor area, so the page hides.
test('the drawer of a narrow window hides the page', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 480 })
  const address = await newBrowserTab(page)
  await address.fill('example.com')
  await address.press('Enter')
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place true')

  await page.getByRole('tab', { name: 'Explorer' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeVisible()
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place false')
})

// A tab that comes back with its workspace opens its page when it first
// shows, as a browser restores its tabs.
test('a restored tab opens its page when it first shows', async ({ page }) => {
  const url =
    'https://storybook.preview.vvorkflow-desktop.internal.example.com/?path=/story/screens-workbench'
  await page.goto(
    '/iframe.html?id=screens-workbench--long-tab-names&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: new URL(url).host }).click()
  await expect.poll(() => calls(page)).toContain('place true')
  const opens = (await calls(page)).filter((call) => call.startsWith('open '))
  expect(opens).toEqual([`open ${url} true`])
})

// A page takes one request at a time: Enter does nothing while the page
// opens, and the close of the tab closes the page after its open.
test('a page takes one request at a time, and its close comes after its open', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.holdBrowserOpens = true
  })
  const address = await newBrowserTab(page)
  await address.fill('example.com')
  await address.press('Enter')
  await expect
    .poll(() => calls(page))
    .toContain('open https://example.com/ true')
  await address.press('Enter')
  const tab = page.getByRole('tab', { name: 'Browser' })
  await tab.click({ button: 'middle' })
  await expect(tab).toBeHidden()

  await page.evaluate(() => window.releaseBrowserOpens?.())
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('close')
  expect(await calls(page)).toEqual([
    'open https://example.com/ true',
    'opened https://example.com/',
    'close',
  ])
})

// The address bar keeps what the user types, as in Chrome and Firefox: an
// address that the page tells meanwhile does not replace it, and the end of
// the edit, with Escape or a focus that leaves the field, shows the address
// of the page again.
test('a page address that comes during an edit keeps the typed text, and the end of the edit shows the page address', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.holdBrowserOpens = true
  })
  const address = await newBrowserTab(page)
  await address.fill('example.com')
  await address.press('Enter')
  await expect
    .poll(() => calls(page))
    .toContain('open https://example.com/ true')

  // The user types another address while the page opens, and then the page
  // tells its address.
  await address.fill('other.example')
  await page.evaluate(() => window.releaseBrowserOpens?.())
  await expect(page.getByRole('tab', { name: 'example.com' })).toBeVisible()
  await expect(address).toHaveValue('other.example')

  await address.press('Escape')
  await expect(address).toHaveValue('https://example.com/')
  await expect(address).toBeFocused()

  await address.fill('third.example')
  await address.press('Tab')
  await expect(address).not.toBeFocused()
  await expect(address).toHaveValue('https://example.com/')

  // A refused address stays with its error, so that its warning mark can
  // tell why, until Escape.
  await address.fill('file:///etc/passwd')
  await address.press('Enter')
  const mark = page.getByRole('button', { name: 'Address error' })
  await expect(mark).toBeVisible()
  await address.press('Tab')
  await expect(address).toHaveValue('file:///etc/passwd')
  await expect(mark).toBeVisible()
  await address.press('Escape')
  await expect(address).toHaveValue('https://example.com/')
  await expect(mark).toHaveCount(0)
})

// A native dialog changes only its `open` attribute when it opens or closes,
// and the page follows that change too.
test('a native dialog hides the page while it is open', async ({ page }) => {
  const address = await newBrowserTab(page)
  await address.fill('example.com')
  await address.press('Enter')
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place true')
  await page.evaluate(async () => {
    const dialog = document.createElement('dialog')
    dialog.id = 'native-dialog'
    document.body.append(dialog)
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  const dialog = page.locator('#native-dialog')
  await dialog.evaluate((element: HTMLDialogElement) => element.showModal())
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place false')
  await dialog.evaluate((element: HTMLDialogElement) => element.close())
  await expect.poll(async () => (await calls(page)).at(-1)).toBe('place true')
})
