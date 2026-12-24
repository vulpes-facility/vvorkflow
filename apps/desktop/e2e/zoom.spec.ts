import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    sizeRequests?: [number, number, { width: number; height: number }?][]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The zoom keys of a terminal follow the standard terminal of each system
// and change the font size of that terminal only
// (docs/architecture/terminals.md, "Zoom"). In another place, a zoom command
// zooms the windows (docs/architecture/workbench.md, "Zoom").

type Platform = 'macos' | 'linux' | 'windows'

async function open(page: Page, story: string, platform: Platform) {
  await page.goto(
    `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
  )
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await page.evaluate(() => {
    window.terminalInput = []
  })
  return input
}

/**
 * The font size of the visible terminal, which xterm.js gives to the rows of
 * its screen reader mode: the stories open their terminals in that mode.
 */
const fontSize = (page: Page) =>
  page
    .locator('.xterm-accessibility')
    .evaluateAll((elements) =>
      elements
        .filter((element) =>
          element.closest('[data-terminal]')?.checkVisibility(),
        )
        .map((element) => (element as HTMLElement).style.fontSize),
    )
    .then((sizes) => sizes[0])

/** The columns of the last size that the terminal asked of its session. */
const columns = (page: Page) =>
  page.evaluate(() => window.sizeRequests?.at(-1)?.[0])

const status = (page: Page) => page.getByRole('contentinfo', { name: 'Status' })

test('Ctrl with = and - zooms the terminal on Windows, which takes fewer columns, and Ctrl+0 resets it', async ({
  page,
}) => {
  await open(page, 'terminal-sizes', 'windows')
  await expect.poll(() => fontSize(page)).toBe('13px')
  await expect.poll(() => columns(page)).toBeGreaterThan(0)
  const before = (await columns(page))!
  // =, + of US Shift+=, and + of the number pad.
  for (const key of [
    'Control+Equal',
    'Control+Shift+Equal',
    'Control+NumpadAdd',
  ])
    await page.keyboard.press(key)
  await expect.poll(() => fontSize(page)).toBe('16px')
  await expect.poll(() => columns(page)).toBeLessThan(before)
  const item = status(page).getByRole('button', { name: /^16px/ })
  await expect(item).toBeVisible()
  await page.keyboard.press('Control+Minus')
  await expect.poll(() => fontSize(page)).toBe('15px')
  await expect(
    status(page).getByRole('button', { name: /^15px/ }),
  ).toBeVisible()
  await page.keyboard.press('Control+Digit0')
  await expect.poll(() => fontSize(page)).toBe('13px')
  await expect.poll(() => columns(page)).toBe(before)
  await expect(status(page).getByRole('button', { name: /px/ })).toHaveCount(0)
  // The keys of the zoom send nothing to the program.
  expect(await page.evaluate(() => window.terminalInput)).toEqual([])
})

test('the status item resets the zoom, and Ctrl+Shift+- still sends US', async ({
  page,
}) => {
  const input = await open(page, 'terminal-sizes', 'linux')
  await page.keyboard.press('Control+Minus')
  await page.keyboard.press('Control+Minus')
  await expect.poll(() => fontSize(page)).toBe('11px')
  await status(page).getByRole('button', { name: /^11px/ }).click()
  await expect.poll(() => fontSize(page)).toBe('13px')
  await input.focus()
  await page.keyboard.press('Control+Shift+Minus')
  await expect
    .poll(() => page.evaluate(() => window.terminalInput))
    .toEqual(['\x1f'])
})

test('the zoom belongs to one terminal', async ({ page }) => {
  await open(page, 'terminal-screen-reader', 'windows')
  await page.keyboard.press('Control+Equal')
  await expect.poll(() => fontSize(page)).toBe('14px')
  await page.getByRole('tab', { name: /codex feat\/explorer/ }).click()
  await expect.poll(() => fontSize(page)).toBe('13px')
  await expect(status(page).getByRole('button', { name: /px/ })).toHaveCount(0)
  await page.getByRole('tab', { name: /zsh feat\/terminal-tabs/ }).click()
  await expect.poll(() => fontSize(page)).toBe('14px')
  await expect(
    status(page).getByRole('button', { name: /^14px/ }),
  ).toBeVisible()
})

test('Command zooms the terminal on macOS, and Control stays with the program', async ({
  page,
}) => {
  await open(page, 'terminal-sizes', 'macos')
  await page.keyboard.press('Control+Equal')
  await page.keyboard.press('Control+Digit0')
  await expect.poll(() => fontSize(page)).toBe('13px')
  await page.keyboard.press('Meta+Equal')
  await expect.poll(() => fontSize(page)).toBe('14px')
  await page.keyboard.press('Meta+Digit0')
  await expect.poll(() => fontSize(page)).toBe('13px')
})

/** The zoom level of the windows that the settings keep. */
const keptZoom = (page: Page) =>
  page.evaluate(
    () =>
      (window as { keptSettings?: { windowZoom?: number | null } }).keptSettings
        ?.windowZoom ?? 0,
  )

test('a zoom command zooms the windows from a key, the menu bar and the palette, and not the terminal', async ({
  page,
}) => {
  await open(page, 'terminal-sizes', 'windows')
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('Control+Equal')
  await expect(
    status(page).getByRole('button', { name: /^120%/ }),
  ).toBeVisible()
  await expect.poll(() => keptZoom(page)).toBe(1)
  // The menu bar and the palette take the focus from the terminal.
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  const bar = page.getByRole('menubar', { name: 'Menu' })
  await bar.getByRole('menuitem', { name: 'View' }).click()
  await page.getByRole('menuitem', { name: /^Zoom in/ }).click()
  await expect.poll(() => keptZoom(page)).toBe(2)
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  await page.keyboard.press('Control+Shift+KeyP')
  await page.getByRole('combobox', { name: 'Command' }).fill('zoom out')
  await page.keyboard.press('Enter')
  await expect.poll(() => keptZoom(page)).toBe(1)
  expect(await fontSize(page)).toBe('13px')
  // The status item resets the zoom of the windows.
  await status(page).getByRole('button', { name: /^120%/ }).click()
  await expect.poll(() => keptZoom(page)).toBe(0)
  await expect(status(page).getByRole('button', { name: /%/ })).toHaveCount(0)
  expect(await page.evaluate(() => window.terminalInput)).toEqual([])
})

test('Ctrl and the wheel zoom the terminal under the pointer on Windows, a step for each event but a pinch', async ({
  page,
}) => {
  await open(page, 'terminal-sizes', 'windows')
  // At a window zoom of 120%, Chromium gives a notch of 3 lines as a deltaY
  // of 100 / 1.2 with a wheelDeltaY of 120 / 1.2.
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('Control+Equal')
  await expect.poll(() => keptZoom(page)).toBe(1)
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  const screen = page.locator('.xterm-screen').filter({ visible: true })
  const box = (await screen.boundingBox())!
  const wheel = (
    deltaY: number,
    modifiers: object = { ctrlKey: true },
    wheelDeltaY = deltaY < 0 ? 100 : -100,
  ) =>
    screen.dispatchEvent('wheel', {
      deltaY,
      wheelDeltaY,
      ...modifiers,
      clientX: box.x + 20,
      clientY: box.y + 20,
      bubbles: true,
      cancelable: true,
    })
  await wheel(-100 / 1.2)
  await wheel(-100 / 1.2)
  await expect.poll(() => fontSize(page)).toBe('15px')
  // A pinch update of 1.05 has the same tick, with 100 × ln(1.05) / 1.2.
  // Shift, Alt and the Windows key make no zoom, and no Ctrl scrolls.
  await wheel((-100 * Math.log(1.05)) / 1.2)
  await wheel(-100 / 1.2, { ctrlKey: true, shiftKey: true })
  await wheel(-100 / 1.2, { ctrlKey: true, altKey: true })
  await wheel(-100 / 1.2, { ctrlKey: true, metaKey: true })
  await wheel(100 / 1.2, {})
  await wheel(100 / 1.2)
  await expect.poll(() => fontSize(page)).toBe('14px')
  // A program that reads the mouse gets the wheel with Ctrl.
  await page.evaluate(() => window.terminalOutput!('\x1b[?1000h\x1b[?1006h'))
  await wheel(-100 / 1.2)
  // The SGR report of the wheel up (64) with Ctrl (16).
  await expect
    .poll(() => page.evaluate(() => window.terminalInput?.join('') ?? ''))
    .toMatch(/^.\[<80;\d+;\d+M$/)
  expect(await fontSize(page)).toBe('14px')
})

for (const platform of ['macos', 'linux'] as const)
  test(`Ctrl and the wheel do not zoom the terminal on ${platform}`, async ({
    page,
  }) => {
    await open(page, 'terminal-sizes', platform)
    await page.locator('.xterm-screen').dispatchEvent('wheel', {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    await expect.poll(() => fontSize(page)).toBe('13px')
  })
