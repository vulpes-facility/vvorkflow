import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The find of a terminal, in its screen and its scrollback: the keys of the
// standard terminal of each system open it, the count follows the query and
// the options, Enter goes up to older output, and Escape closes it and gives
// the focus back to the terminal (docs/architecture/terminals.md, "Find").
const story = (platform: 'macos' | 'linux' | 'windows') =>
  `/iframe.html?id=screens-workbench--terminal-find&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

const platforms = [
  ['macos', 'Meta+f'],
  ['linux', 'Control+Shift+F'],
  ['windows', 'Control+Shift+F'],
] as const

async function openTerminal(
  page: Page,
  platform: (typeof platforms)[number][0],
) {
  await page.goto(story(platform))
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  return input
}

const field = (page: Page) =>
  page.getByRole('textbox', { name: 'Find in terminal' })
const count = (page: Page) => page.locator('[data-terminal-find] [aria-live]')
const inputOf = (page: Page) => page.evaluate(() => window.terminalInput ?? [])

for (const [platform, open] of platforms) {
  test(`on ${platform}, ${open} opens the find of the terminal, Enter goes up and Shift+Enter down, and Escape closes it and gives the focus back`, async ({
    page,
  }) => {
    const terminal = await openTerminal(page, platform)
    await terminal.press(open)
    await expect(field(page)).toBeFocused()
    await page.keyboard.type('Error')
    // The newest match comes first.
    await expect(count(page)).toHaveText('3 of 3')
    await field(page).press('Enter')
    await expect(count(page)).toHaveText('2 of 3')
    await field(page).press('Shift+Enter')
    await expect(count(page)).toHaveText('3 of 3')
    await field(page).press('F3')
    await expect(count(page)).toHaveText('1 of 3')
    await field(page).press(platform === 'macos' ? 'Meta+Shift+G' : 'Shift+F3')
    await expect(count(page)).toHaveText('3 of 3')
    expect(await inputOf(page)).toEqual([])
    // The key that opens the bar gives the focus back to the query from a
    // button of the bar, and selects the query.
    const wholeWord = page.getByRole('button', { name: 'Whole word' })
    await wholeWord.focus()
    await wholeWord.press(open)
    await expect(field(page)).toBeFocused()
    expect(
      await field(page).evaluate((element: HTMLInputElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    ).toEqual([0, 'Error'.length])

    await field(page).press('Escape')
    await expect(field(page)).toHaveCount(0)
    await expect(terminal).toBeFocused()
    // No selection stays, so Enter goes to the program, also on Windows.
    await terminal.press('Enter')
    await expect.poll(() => inputOf(page)).toEqual(['\r'])
  })

  test(`on ${platform}, Ctrl+F goes to the program`, async ({ page }) => {
    const terminal = await openTerminal(page, platform)
    await terminal.press('Control+f')
    await expect.poll(() => inputOf(page)).toEqual(['\x06'])
    await expect(field(page)).toHaveCount(0)
  })
}

test('the options of the find change the matches, and a query that is not a regular expression tells why', async ({
  page,
}) => {
  const terminal = await openTerminal(page, 'linux')
  await terminal.press('Control+Shift+F')
  await field(page).fill('error')
  await expect(count(page)).toHaveText('3 of 3')
  await page.getByRole('button', { name: 'Match case' }).click()
  await expect(count(page)).toHaveText('0')
  await page.getByRole('button', { name: 'Match case' }).click()

  await field(page).fill('case-1')
  await expect(count(page)).toHaveText(/ of 32$/)
  await page.getByRole('button', { name: 'Whole word' }).click()
  await expect(count(page)).toHaveText('1 of 1')
  await page.getByRole('button', { name: 'Whole word' }).click()

  await page.getByRole('button', { name: 'Regular expression' }).click()
  await field(page).fill('case-4\\d')
  await expect(count(page)).toHaveText('10 of 10')
  await field(page).fill('case-(')
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByRole('button', { name: 'Expression error' }),
  ).toBeVisible()
  await expect(count(page)).toHaveText('')
})

test('the find follows the screen in use: the alternate screen of a program, and the normal screen after it', async ({
  page,
}) => {
  const terminal = await openTerminal(page, 'linux')
  await terminal.press('Control+Shift+F')
  await field(page).fill('Error')
  await expect(count(page)).toHaveText('3 of 3')
  await page.evaluate(() =>
    window.terminalOutput!('\x1b[?1049h\x1b[HError on the alternate screen'),
  )
  await expect(count(page)).toHaveText('1 of 1')
  await page.evaluate(() => window.terminalOutput!('\x1b[?1049l'))
  await expect(count(page)).toHaveText(/ of 3$/)
})

for (const [name, init] of [
  ['isComposing', { isComposing: true }],
  ['key code 229', { keyCode: 229 }],
] as const)
  test(`a key of a composition in the find of a terminal is not a command (${name})`, async ({
    page,
  }) => {
    const terminal = await openTerminal(page, 'windows')
    await terminal.press('Control+Shift+F')
    await field(page).fill('Error')
    await expect(count(page)).toHaveText('3 of 3')
    const press = (key: string) =>
      field(page).evaluate(
        (element, [eventKey, eventInit]) => {
          element.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: eventKey as string,
              bubbles: true,
              cancelable: true,
              ...(eventInit as object),
            }),
          )
        },
        [key, init] as const,
      )
    // Enter confirms the composed text, and Escape cancels it.
    await press('Enter')
    await press('Escape')
    await expect(field(page)).toBeFocused()
    await expect(count(page)).toHaveText('3 of 3')
  })

// With IBus Hangul, WebKitGTK can send a composing input and then
// compositionend without a compositionstart.
for (const [platform, finish] of [
  ['windows', 'compositionend'],
  ['linux', 'compositionend'],
  ['linux', 'blur'],
  ['linux', 'ordinary input'],
] as const)
  test(`terminal find waits during composition and resumes on ${finish} (${platform})`, async ({
    page,
  }) => {
    const terminal = await openTerminal(page, platform)
    await terminal.press('Control+Shift+F')
    await field(page).fill('Error')
    await expect(count(page)).toHaveText('3 of 3')
    await field(page).evaluate((element, start) => {
      const input = element as HTMLInputElement
      const value = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!
      if (start)
        input.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true }),
        )
      value.call(input, 'case-4')
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          isComposing: true,
          inputType: 'insertCompositionText',
          data: 'case-4',
        }),
      )
    }, platform === 'windows')
    await page.waitForTimeout(100)
    await expect(count(page)).toHaveText('3 of 3')
    if (finish === 'ordinary input') {
      await field(page).fill('case-1')
      await expect(field(page)).toBeFocused()
      await expect(count(page)).toHaveText(/ of 32$/)
      return
    }
    if (finish === 'blur') {
      await page.getByRole('button', { name: 'Match case' }).focus()
    } else {
      await field(page).evaluate((element) =>
        element.dispatchEvent(
          new CompositionEvent('compositionend', {
            bubbles: true,
            data: 'case-4',
          }),
        ),
      )
    }
    await expect(count(page)).toHaveText(/ of 11$/)
  })

test('Find of the Edit menu, the palette and the terminal menu open the find of the terminal of the active tab', async ({
  page,
}) => {
  const terminal = await openTerminal(page, 'windows')
  const item = (name: string) =>
    page.getByRole('menuitem', { name, exact: true })
  await item('Edit').click()
  await page.getByRole('menuitem', { name: /^Find\b/ }).click()
  await expect(field(page)).toBeFocused()
  await field(page).press('Escape')
  await expect(terminal).toBeFocused()

  await terminal.press('Control+Shift+P')
  await page.getByRole('combobox', { name: 'Command' }).fill('Find')
  await page
    .getByRole('listbox', { name: 'Commands' })
    .getByRole('option')
    .filter({ hasText: /^Find/ })
    .first()
    .click()
  await expect(field(page)).toBeFocused()
  await field(page).press('Escape')
  await expect(terminal).toBeFocused()

  await terminal.press('Shift+F10')
  await item('Find').click()
  await expect(field(page)).toBeFocused()
})
