import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
  }
}

// The Korean IME of WebKit (Safari, WKWebView) fires no composition events:
// it inserts each syllable as `insertText`, edits it in place as
// `insertReplacementText`, and each keydown (keyCode 229) comes after its
// input. These tests replay that order on the textarea of the terminal, in
// WebKit, which is the only browser with the bridge.

const story =
  '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:macos'

async function openTerminal(page: Page, reader = false, platform = 'macos') {
  await page.goto(
    (reader
      ? story.replace('--terminal&', '--terminal-screen-reader&')
      : story
    ).replace('platform:macos', 'platform:' + platform),
  )
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  return input
}

/**
 * An edit of the IME, or a keydown with keyCode 229 and this key. `insert`
 * adds text at the end of the textarea, `replace` changes its last
 * character, and `delete` removes it.
 */
type Step = ['insert' | 'replace' | 'key', string] | ['delete']

/** Replays the steps on the focused textarea, each in its own task. */
async function typeLikeWebKit(page: Page, steps: Step[]) {
  await page.evaluate(async (steps) => {
    const textarea = document.activeElement as HTMLTextAreaElement
    const edit = (
      inputType: string,
      data: string | null,
      change: (value: string) => string,
    ) => {
      textarea.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType,
          data,
          bubbles: true,
          cancelable: true,
        }),
      )
      textarea.value = change(textarea.value)
      textarea.dispatchEvent(
        new InputEvent('input', { inputType, data, bubbles: true }),
      )
    }
    for (const [kind, data = ''] of steps) {
      if (kind === 'insert') edit('insertText', data, (value) => value + data)
      else if (kind === 'replace')
        edit(
          'insertReplacementText',
          data,
          (value) => value.slice(0, -1) + data,
        )
      else if (kind === 'delete')
        edit('deleteContentBackward', null, (value) => value.slice(0, -1))
      else
        for (const type of ['keydown', 'keyup']) {
          const key = new KeyboardEvent(type, {
            key: data,
            bubbles: true,
            cancelable: true,
          })
          Object.defineProperty(key, 'keyCode', { get: () => 229 })
          textarea.dispatchEvent(key)
        }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }, steps)
}

const sent = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

test.describe('WebKit', () => {
  test.skip(
    ({ browserName }) => browserName !== 'webkit',
    'The bridge runs only in WebKit.',
  )

  test('each syllable goes to the program once, when the next one starts', async ({
    page,
  }) => {
    await openTerminal(page)
    // 안녕하세요, as Safari 26.2 fires it (xterm.js issue 6284).
    await typeLikeWebKit(page, [
      ['insert', 'ㅇ'],
      ['key', 'ㅇ'],
      ['replace', '아'],
      ['key', 'ㅏ'],
      ['replace', '안'],
      ['key', 'ㄴ'],
      ['replace', '안'],
      ['insert', 'ㄴ'],
      ['key', 'ㄴ'],
      ['replace', '녀'],
      ['key', 'ㅕ'],
      ['replace', '녕'],
      ['key', 'ㅇ'],
      ['replace', '녕'],
      ['insert', 'ㅎ'],
      ['key', 'ㅎ'],
      ['replace', '하'],
      ['key', 'ㅏ'],
      ['replace', '핫'],
      ['key', 'ㅅ'],
      ['replace', '하'],
      ['insert', '세'],
      ['key', 'ㅔ'],
      ['replace', '셍'],
      ['key', 'ㅇ'],
      ['replace', '세'],
      ['insert', '요'],
      ['key', 'ㅛ'],
      ['replace', '요'],
    ])
    // xterm wraps the syllable in left-to-right marks only in the composition view.
    await expect(page.locator('.composition-view.active')).toHaveText(
      '\u200e요\u200e',
    )
    expect(await sent(page)).toBe('안녕하세')
    await page.keyboard.press('Enter')
    await expect.poll(() => sent(page)).toBe('안녕하세요\r')
  })

  test('a syllable that the browser inserts waits for the key that ends it', async ({
    page,
  }) => {
    await openTerminal(page)
    // The text input of the browser: a trusted `beforeinput` and `input`, as
    // the IME gives for a new syllable.
    await page.keyboard.insertText('가')
    await expect(page.locator('.composition-view.active')).toHaveText(
      '\u200e가\u200e',
    )
    expect(await sent(page)).toBe('')
    await page.keyboard.insertText('나')
    await expect.poll(() => sent(page)).toBe('가')
    await page.keyboard.press('Enter')
    await expect.poll(() => sent(page)).toBe('가나\r')
  })

  for (const reader of [false, true]) {
    for (const method of ['insertText', 'press'] as const) {
      test(`a period after Hangul via ${method}, reader ${reader}`, async ({
        page,
      }) => {
        await openTerminal(page, reader)
        await page.keyboard.insertText('가')
        await page.keyboard[method]('.')
        await page.keyboard.press('Enter')
        expect(await sent(page)).toBe('가.\r')
      })
    }
  }

  test('a character after a syllable goes with it, once', async ({ page }) => {
    await openTerminal(page)
    await typeLikeWebKit(page, [
      ['insert', 'ㄱ'],
      ['key', 'ㄱ'],
      ['replace', '가'],
      ['key', 'ㅏ'],
      ['insert', '.'],
      ['key', '.'],
    ])
    await expect.poll(() => sent(page)).toBe('가.')
  })

  test('a syllable that Backspace deletes is not sent', async ({ page }) => {
    await openTerminal(page)
    await typeLikeWebKit(page, [
      ['insert', 'ㄱ'],
      ['key', 'ㄱ'],
      ['replace', '가'],
      ['key', 'ㅏ'],
      ['replace', 'ㄱ'],
      ['key', 'Backspace'],
      ['delete'],
      ['key', 'Backspace'],
    ])
    await page.keyboard.press('Enter')
    await expect.poll(() => sent(page)).toBe('\r')
  })

  for (const reader of [false, true]) {
    test(`IBus commits only the new text before each control key (reader ${reader})`, async ({
      page,
    }) => {
      const input = await openTerminal(page, reader, 'linux')
      for (const [key, text] of [
        ['c', '하'],
        ['c', '하'],
        ['2', '하'],
        ['2', '하'],
        ['c', '日本語。'],
      ]) {
        // With preedit outside the page, WebKitGTK gives the terminal
        // the commit and compositionend without a compositionstart.
        await input.evaluate((element, data) => {
          const area = element as HTMLTextAreaElement
          const process = new KeyboardEvent('keydown', { bubbles: true })
          Object.defineProperty(process, 'keyCode', { value: 229 })
          area.dispatchEvent(process)
          const edit = {
            bubbles: true,
            isComposing: true,
            inputType: 'insertFromComposition',
            data,
          }
          area.dispatchEvent(new InputEvent('beforeinput', edit))
          area.setRangeText(
            edit.data,
            area.selectionStart,
            area.selectionEnd,
            'end',
          )
          area.dispatchEvent(new InputEvent('input', edit))
          area.dispatchEvent(new CompositionEvent('compositionend', edit))
        }, text)
        await page.keyboard.press('Control+' + key)
      }
      await expect
        .poll(() => sent(page))
        .toBe('하\x03하\x03하\x00하\x00日本語。\x03')
    })
  }

  test('Ctrl+C in a syllable sends the syllable once, then the interrupt', async ({
    page,
  }) => {
    await openTerminal(page)
    await typeLikeWebKit(page, [
      ['insert', 'ㅎ'],
      ['key', 'ㅎ'],
      ['replace', '하'],
      ['key', 'ㅏ'],
    ])
    // After the keydown of Control, the IME replaces the syllable with
    // itself, and then the keydown of the letter comes with its keyCode.
    await page.keyboard.down('Control')
    await typeLikeWebKit(page, [['replace', '하']])
    await page.keyboard.press('c')
    await page.keyboard.up('Control')
    await expect.poll(() => sent(page)).toBe('하\x03')
  })

  test('Ctrl+2 in a syllable sends the syllable once, then NUL', async ({
    page,
  }) => {
    await openTerminal(page)
    await typeLikeWebKit(page, [
      ['insert', 'ㅎ'],
      ['key', 'ㅎ'],
      ['replace', '하'],
      ['key', 'ㅏ'],
    ])
    await page.keyboard.down('Control')
    await typeLikeWebKit(page, [['replace', '하']])
    await page.keyboard.press('2')
    await page.keyboard.up('Control')
    await expect.poll(() => sent(page)).toBe('하\x00')
  })

  test('a syllable goes to the program when the terminal loses the focus', async ({
    page,
  }) => {
    const input = await openTerminal(page)
    await typeLikeWebKit(page, [
      ['insert', 'ㅎ'],
      ['key', 'ㅎ'],
      ['replace', '하'],
      ['key', 'ㅏ'],
    ])
    await input.blur()
    await expect.poll(() => sent(page)).toBe('하')
    await expect(page.locator('.composition-view.active')).toHaveCount(0)
  })
})

test('in Chromium, a syllable that the browser inserts goes to the program at once', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium has no bridge.')
  await openTerminal(page)
  await page.keyboard.insertText('가')
  await page.keyboard.insertText('나')
  await expect.poll(() => sent(page)).toBe('가나')
  await expect(page.locator('.composition-view.active')).toHaveCount(0)
})
