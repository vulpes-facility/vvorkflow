import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { calls, content, mod, open, probe, setText } from './editor-helpers.js'

// The behavior of the code editor and the diff editor.

test('typing tells the dirty state once, and again when the text is equal', async ({
  page,
}) => {
  await open(page, 'harness')
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+End`)
  await page.keyboard.type('xy')
  expect(await calls(page)).toEqual(['dirty:true'])
  await page.keyboard.press('Backspace')
  expect(await calls(page)).toEqual(['dirty:true'])
  await page.keyboard.press('Backspace')
  expect(await calls(page)).toEqual(['dirty:true', 'dirty:false'])
})

test('F6 is not taken by the editor, and Escape then Tab leaves it', async ({
  page,
}) => {
  await open(page, 'harness')
  const seen = await page.evaluate(() => {
    const events: { key: string; prevented: boolean }[] = []
    window.addEventListener('keydown', (event) => {
      if (event.key === 'F6')
        events.push({ key: event.key, prevented: event.defaultPrevented })
    })
    ;(window as unknown as { f6: typeof events }).f6 = events
    return events.length
  })
  expect(seen).toBe(0)
  await content(page).focus()
  await page.keyboard.press('F6')
  await page.keyboard.press('Shift+F6')
  expect(
    await page.evaluate(() => (window as unknown as { f6: unknown[] }).f6),
  ).toEqual([
    { key: 'F6', prevented: false },
    { key: 'F6', prevented: false },
  ])
  expect(await calls(page)).toEqual([])

  // Tab indents, so it does not leave the editor.
  await page.keyboard.press('Tab')
  await expect(content(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('textbox', { name: 'Next control' }),
  ).toBeFocused()
})

test('the content has a name with the file, and a description with the way out', async ({
  page,
}) => {
  await open(page, 'harness')
  const input = page.getByRole('textbox', { name: 'src/queue/job-queue.ts' })
  await expect(input).toHaveAccessibleDescription(/F6/)
  await expect(input).toHaveAccessibleDescription(/Escape/)
})

test('a read-only file refuses input, and still takes the focus', async ({
  page,
}) => {
  await open(page, 'harness', '&args=readOnly:!true')
  await content(page).click()
  await page.keyboard.type('xyz')
  await page.keyboard.press('Backspace')
  await expect(content(page)).not.toContainText('xyz')
  await expect(content(page)).toContainText('import { EventEmitter }')
  expect(await calls(page)).toEqual([])
  await expect(content(page)).toBeFocused()
})

test('mod+F opens the search with the selection, and the keys work in its field', async ({
  page,
}) => {
  await open(page, 'harness')
  await content(page).click()
  // Select the word `JobQueue` with a double click.
  await page.getByText('JobQueue', { exact: false }).first().dblclick()
  await page.keyboard.press(`${await mod(page)}+f`)
  const field = page.getByRole('textbox', { name: 'Find' })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue(/Job/)
  await field.fill('job')
  const count = page.locator('.cm-vv-search [aria-live="polite"]')
  await expect(count).toContainText(/\d+/)
  await expect(page.locator('.cm-searchMatch').first()).toBeVisible()
  const outline = await page
    .locator('.cm-searchMatch')
    .first()
    .evaluate((element) => getComputedStyle(element).outlineStyle)
  expect(outline).toBe('solid')

  // Enter and Shift+Enter move between the matches.
  await page.keyboard.press('Enter')
  await expect(count).toHaveText(/^\d+ of \d+$/)
  const first = await count.textContent()
  await page.keyboard.press('Enter')
  expect(await count.textContent()).not.toBe(first)
  await page.keyboard.press('Shift+Enter')
  expect(await count.textContent()).toBe(first)

  // A toggle tells its state with aria-pressed.
  const toggle = page.getByRole('button', { name: 'Match case' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')

  // No match shows 0.
  await field.fill('zzzzzz')
  await expect(count).toHaveText('0')

  // Escape closes the panel and gives the focus back to the editor.
  await page.keyboard.press('Escape')
  await expect(page.locator('.cm-vv-search')).toBeHidden()
  await expect(content(page)).toBeFocused()
})

test('the replace row replaces, and a wrong regular expression shows on the field', async ({
  page,
}) => {
  await open(page, 'harness')
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+f`)
  const disclosure = page.getByRole('button', { name: 'Show replace' })
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('textbox', { name: 'Replace' })).toHaveCount(0)
  await disclosure.click()
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true')

  await page.getByRole('textbox', { name: 'Find' }).fill('MAX_ATTEMPTS')
  await page.getByRole('textbox', { name: 'Replace' }).fill('LIMIT')
  await page.getByRole('button', { name: 'Replace all' }).click()
  await expect(content(page)).toContainText('const LIMIT = 3')
  expect(await calls(page)).toEqual(['dirty:true'])

  await page.getByRole('button', { name: 'Regular expression' }).click()
  const field = page.getByRole('textbox', { name: 'Find' })
  await field.fill('(')
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('alert')).toHaveCount(1)
  await field.fill('LIM.T')
  await expect(field).not.toHaveAttribute('aria-invalid', 'true')
})

test('a read-only editor has no replace row', async ({ page }) => {
  await open(page, 'harness', '&args=readOnly:!true')
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+f`)
  await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Show replace' })).toHaveCount(
    0,
  )
})

test('each button of the search panel is 24 pixels or more and has a name', async ({
  page,
}) => {
  await open(page, 'harness')
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+f`)
  await page.getByRole('button', { name: 'Show replace' }).click()
  const sizes = await page.locator('.cm-vv-search button').evaluateAll((all) =>
    all.map((element) => {
      const { width, height } = element.getBoundingClientRect()
      return { name: element.getAttribute('aria-label'), width, height }
    }),
  )
  expect(sizes.length).toBeGreaterThanOrEqual(9)
  for (const { name, width, height } of sizes) {
    expect(name).toBeTruthy()
    expect(width).toBeGreaterThanOrEqual(24)
    expect(height).toBeGreaterThanOrEqual(24)
  }
})

test('the diff is two columns when wide and one when narrow, and keeps the edits', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  await expect(page.locator('.cm-editor')).toHaveCount(2)
  await expect(page.locator('.cm-changeGutter').first()).toBeVisible()
  await content(page).click()
  await page.keyboard.type('zzz')
  expect(await calls(page)).toEqual(['dirty:true'])

  await page.setViewportSize({ width: 500, height: 700 })
  await expect(page.locator('.cm-editor')).toHaveCount(1)
  await expect(content(page)).toContainText('zzz')
  expect(await calls(page)).toEqual(['dirty:true'])

  await page.setViewportSize({ width: 1200, height: 700 })
  await expect(page.locator('.cm-editor')).toHaveCount(2)
  await expect(content(page)).toContainText('zzz')
  expect(await calls(page)).toEqual(['dirty:true'])
})

test('the original side of a diff takes no input', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  const original = page.locator('.cm-content').first()
  await original.click()
  await page.keyboard.type('qqq')
  await expect(original).not.toContainText('qqq')
  expect(await calls(page)).toEqual([])
})

test('an editor that was detached and attached again keeps its scroll position', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 300 })
  await open(page, 'harness')
  const scroller = page.locator('.cm-scroller')
  // The editor keeps the position of each scroll event, which the browser
  // sends at its next frame, and not at the change of scrollTop.
  await scroller.evaluate(
    (element) =>
      new Promise((resolve) => {
        element.addEventListener('scroll', resolve, { once: true })
        element.scrollTop = 400
      }),
  )
  const root = page.locator('[data-harness]')
  await root.evaluate((element) => {
    const parent = element.parentElement!
    element.remove()
    // Dockview hides a panel by detaching it from the document.
    setTimeout(() => parent.append(element), 100)
  })
  await expect.poll(() => scroller.evaluate((e) => e.scrollTop)).toBe(400)
  // It still works.
  await content(page).click()
  await page.keyboard.type('x')
  expect(await calls(page)).toEqual(['dirty:true'])
})

test('mod+S in the original side saves the editable text, and a new original is not an edit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  await page.evaluate(() =>
    (
      window as unknown as { editorProbe: { setOriginal: (t: string) => void } }
    ).editorProbe.setOriginal('only the original\n'),
  )
  await expect(page.locator('.cm-content').first()).toContainText(
    'only the original',
  )
  expect(await calls(page)).toEqual([])

  await page.locator('.cm-content').first().click()
  await page.keyboard.press(`${await mod(page)}+s`)
  const saved = (await calls(page)).find((call) => call.startsWith('save:'))
  expect(saved).toContain('export class JobQueue')
  expect(saved).not.toContain('only the original')
})

test('mod+Alt+U opens the collapsed regions of a diff', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  const regions = page.locator('.cm-collapsedLines')
  await expect(regions.first()).toBeVisible()
  await content(page).focus()
  await page.keyboard.press(`${await mod(page)}+Alt+u`)
  await expect(regions).toHaveCount(0)
})

/** The letters that a German XKB layout types with AltGr, and their characters. */
const altGraphKeys = [
  ['g', 'ŋ'],
  ['b', '“'],
  ['q', '@'],
  ['e', '€'],
  ['u', '↓'],
] as const

/**
 * Gives CodeMirror the system of WebKitGTK. It reads the system from
 * `navigator.platform`, and on Linux and macOS it reads a Ctrl+Alt letter by
 * its key code, so that AltGr+G matches Mod-Alt-g there.
 */
const asLinux = (page: Page) =>
  page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'platform', {
      get: () => 'Linux x86_64',
    }),
  )

/**
 * Dispatches the keydown of AltGr on a letter in the editor, as WebKit gives
 * it: Ctrl+Alt with AltGraph, the key code of the letter, and its character.
 * Returns whether a handler took the key.
 */
const pressAltGraph = (page: Page, letter: string, text: string) =>
  content(page).evaluate(
    (element, [letter, text]) => {
      const event = new KeyboardEvent('keydown', {
        key: text,
        code: `Key${letter.toUpperCase()}`,
        keyCode: letter.toUpperCase().charCodeAt(0),
        ctrlKey: true,
        altKey: true,
        modifierAltGraph: true,
        bubbles: true,
        cancelable: true,
      } as KeyboardEventInit)
      element.dispatchEvent(event)
      return {
        altGraph: event.getModifierState('AltGraph'),
        keyCode: event.keyCode,
        taken: event.defaultPrevented,
      }
    },
    [letter, text] as const,
  )

/** The answer of `pressAltGraph` for a key that no handler took. */
const untaken = (letter: string) => ({
  altGraph: true,
  keyCode: letter.toUpperCase().charCodeAt(0),
  taken: false,
})

test('a key with AltGr types its character and runs no binding of the editor', async ({
  page,
}) => {
  await asLinux(page)
  await open(page, 'harness', '&args=platform:linux')
  await content(page).click()
  await page.keyboard.press('Control+End')
  for (const [letter, text] of altGraphKeys) {
    expect(await pressAltGraph(page, letter, text), letter).toEqual(
      untaken(letter),
    )
    // The key runs no command, such as Go to line on G, so the character
    // that the browser inserts for it reaches the document.
    await page.keyboard.insertText(text)
  }
  await expect(page.locator('.cm-goto-line')).toHaveCount(0)
  await expect(content(page)).toContainText('ŋ“@€↓')
  await expect(content(page)).toBeFocused()

  // The same letter without AltGr keeps its binding.
  await page.keyboard.press('Control+Alt+g')
  await expect(page.locator('.cm-goto-line input[name=line]')).toBeFocused()
})

test('a binding that prevents a key and does not take it leaves the key to the next binding', async ({
  page,
}) => {
  // On macOS, Mod-Shift-z finds Mod-z first. With no more to undo, Mod-z
  // prevents the key and does not take it, so Mod-Shift-z redoes.
  await open(page, 'harness', '&args=platform:macos')
  await content(page).click()
  await page.keyboard.press('Meta+End')
  await page.keyboard.insertText('Keep this edit.')
  await page.keyboard.press('Meta+z')
  await expect(content(page)).not.toContainText('Keep this edit.')
  await page.keyboard.press('Meta+Shift+z')
  await expect(content(page)).toContainText('Keep this edit.')
})

test('AltGr+U leaves the collapsed regions of a diff, and Ctrl+Alt+U opens them', async ({
  page,
}) => {
  await asLinux(page)
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness', '&args=platform:linux')
  const regions = page.locator('.cm-collapsedLines')
  await expect(regions.first()).toBeVisible()
  const count = await regions.count()
  await content(page).focus()
  expect(await pressAltGraph(page, 'u', '↓')).toEqual(untaken('u'))
  await expect(regions).toHaveCount(count)
  await page.keyboard.press('Control+Alt+u')
  await expect(regions).toHaveCount(0)
})

test('a key of the search panel runs its binding after a key with AltGr in the text', async ({
  page,
}) => {
  await asLinux(page)
  await open(page, 'harness', '&args=platform:linux')
  await content(page).click()
  await page.keyboard.press('Control+f')
  const field = page.getByRole('textbox', { name: 'Find' })
  await field.fill('job')
  const count = page.locator('.cm-vv-search [aria-live="polite"]')
  await content(page).click()
  await expect(count).toHaveText(/^\d+$/)
  // The last key of the text has AltGr; the panel then gets the focus with
  // no key, and its Mod-G finds the next match.
  expect(await pressAltGraph(page, 'q', '@')).toEqual(untaken('q'))
  await field.click()
  await page.keyboard.press('Control+g')
  await expect(count).toHaveText(/^\d+ of \d+$/)
})

/**
 * Finds what the user sees at a point of the page: the topmost element with a
 * background that is not transparent, and that background.
 */
const paintAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([px, py]) => {
      for (const element of document.elementsFromPoint(px, py)) {
        const background = getComputedStyle(element).backgroundColor
        if (background !== 'rgba(0, 0, 0, 0)')
          return { background, selected: element.matches('.cm-vv-selected') }
      }
      return { background: 'none', selected: false }
    },
    [x, y],
  )

/** The color of the token of the selection, as the browser computes it. */
const selectionColor = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.background = 'var(--editor-selection)'
    document.body.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  })

for (const width of [1200, 500]) {
  test(`each selected range shows over the changed lines and the changed text (${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, 'diff-harness')
    const wanted = await selectionColor(page)
    // The first range: the word on a changed line. A second range: the next occurrence.
    const line = page
      .locator('.cm-merge-b .cm-changedLine', { hasText: 'RETRY_DELAY_MS' })
      .first()
    await line.click()
    await page.keyboard.press('Home')
    for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowRight')
    await page.keyboard.press(`${await mod(page)}+d`)
    await page.keyboard.press(`${await mod(page)}+d`)
    const marks = page.locator('.cm-merge-b .cm-vv-selected')
    await expect(marks).toHaveCount(2)
    for (const index of [0, 1]) {
      const box = (await marks.nth(index).boundingBox())!
      const paint = await paintAt(page, box.x + box.width / 2, box.y + 4)
      expect(paint.background).toBe(wanted)
    }
    // A range on changed text: the number after the `=`.
    await line.click()
    await page.keyboard.press('Home')
    for (let step = 0; step < 23; step++)
      await page.keyboard.press('ArrowRight')
    for (let step = 0; step < 3; step++)
      await page.keyboard.press('Shift+ArrowRight')
    const changed = page.locator('.cm-merge-b .cm-vv-selected')
    await expect(changed).toHaveCount(1)
    expect(await changed.first().textContent()).toBe('250')
    const box = (await changed.first().boundingBox())!
    expect(
      (await paintAt(page, box.x + box.width / 2, box.y + 4)).background,
    ).toBe(wanted)
    // A selection that crosses changed text and the lines below also shows.
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+ArrowDown')
    const crossing = page.locator('.cm-merge-b .cm-vv-selected')
    await expect(crossing.first()).toBeVisible()
    for (let index = 0; index < (await crossing.count()); index++) {
      const part = (await crossing.nth(index).boundingBox())!
      if (part.width < 2) continue
      const paint = await paintAt(page, part.x + part.width / 2, part.y + 4)
      expect(paint.background).toBe(wanted)
    }
  })
}

test('a long wide diff scrolls inside its height, and the page does not scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 500 })
  await open(page, 'diff-harness')
  const lines = (suffix: string) =>
    Array.from({ length: 400 }, (_, index) => `line ${index}${suffix}`).join(
      '\n',
    ) + '\n'
  await probe(page, 'setOriginal', lines(' before'))
  await setText(page, lines(' after'), '2')
  await expect(page.locator('.cm-mergeView')).toBeVisible()
  await expect(content(page)).toContainText('line 0 after')
  const metrics = await page
    .getByRole('textbox', { name: 'Next control' })
    .evaluate((next) => {
      const view = document.querySelector<HTMLElement>('.cm-mergeView')!
      return {
        scrolls: view.scrollHeight > view.clientHeight + 50,
        viewHeight: view.clientHeight,
        pageScrolls:
          document.documentElement.scrollHeight >
          document.documentElement.clientHeight,
        nextBottom: next.getBoundingClientRect().bottom,
        innerHeight: window.innerHeight,
      }
    })
  expect(metrics.scrolls).toBe(true)
  expect(metrics.viewHeight).toBeLessThan(500)
  expect(metrics.pageScrolls).toBe(false)
  expect(metrics.nextBottom).toBeLessThanOrEqual(metrics.innerHeight)
  // The scroll area moves.
  const scrolled = await page.locator('.cm-mergeView').evaluate((element) => {
    element.scrollTop = 300
    return element.scrollTop
  })
  expect(scrolled).toBe(300)
})

const searchCount = (page: Page) =>
  page.locator('.cm-vv-search [aria-live="polite"]').first()

async function openSearch(page: Page, withReplace = false) {
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+f`)
  await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  if (withReplace)
    await page.getByRole('button', { name: 'Show replace' }).click()
}

for (const [name, init] of [
  ['isComposing', { isComposing: true }],
  ['key code 229', { keyCode: 229 }],
] as const) {
  test(`a key of a composition in the search fields is not a command (${name})`, async ({
    page,
  }) => {
    await open(page, 'harness')
    await openSearch(page, true)
    const find = page.getByRole('textbox', { name: 'Find' })
    const replace = page.getByRole('textbox', { name: 'Replace' })
    await find.fill('MAX_ATTEMPTS')
    await replace.fill('LIMIT')
    const press = (field: typeof find, key: string) =>
      field.evaluate(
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
    // Enter confirms the composed text, and does not replace.
    await press(replace, 'Enter')
    await expect(content(page)).toContainText('const MAX_ATTEMPTS = 3')
    expect(await calls(page)).toEqual([])
    // Escape cancels the composition, and does not close the panel.
    await press(find, 'Escape')
    await expect(page.locator('.cm-vv-search')).toBeVisible()
    // The same keys without a composition work.
    // The first Enter selects the match, and the second replaces it.
    await replace.press('Enter')
    await replace.press('Enter')
    await expect(content(page)).toContainText('LIMIT')
  })
}

test('when the editor becomes read-only, the focus leaves the replace row for the find field', async ({
  page,
}) => {
  await open(page, 'harness')
  await openSearch(page, true)
  await page.getByRole('textbox', { name: 'Replace' }).focus()
  await probe(page, 'setReadOnly', true)
  await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
  await expect(page.getByRole('textbox', { name: 'Replace' })).toHaveCount(0)

  await probe(page, 'setReadOnly', false)
  await page.getByRole('button', { name: 'Show replace' }).focus()
  await probe(page, 'setReadOnly', true)
  await expect(page.getByRole('textbox', { name: 'Find' })).toBeFocused()
})

test('a regular expression that CodeMirror does not accept shows on the field', async ({
  page,
}) => {
  await open(page, 'harness')
  await openSearch(page)
  await page.getByRole('button', { name: 'Regular expression' }).click()
  const field = page.getByRole('textbox', { name: 'Find' })
  // Valid without the Unicode flag, and not valid with it.
  await field.fill('\\q')
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('alert')).toHaveCount(1)
})

test('each search panel has its own id for its error message', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await open(page, 'diff-harness')
  for (const index of [0, 1]) {
    await page.locator('.cm-content').nth(index).click()
    await page.keyboard.press(`${await mod(page)}+f`)
    const panel = page.locator('.cm-vv-search').nth(index)
    await panel.getByRole('button', { name: 'Regular expression' }).click()
    await panel.getByRole('textbox', { name: 'Find' }).fill('(')
  }
  const ids = await page
    .locator('.cm-vv-search [aria-invalid="true"]')
    .evaluateAll((fields) =>
      fields.map((field) => field.getAttribute('aria-describedby')),
    )
  expect(ids).toHaveLength(2)
  expect(new Set(ids).size).toBe(2)
  for (const id of ids)
    await expect(page.locator(`[id="${id}"]`)).toHaveAttribute('role', 'alert')
})

test('a regular expression that matches the empty string gives a count and does not hang', async ({
  page,
}) => {
  await open(page, 'harness')
  await openSearch(page)
  await page.getByRole('button', { name: 'Regular expression' }).click()
  await page.getByRole('textbox', { name: 'Find' }).fill('x*')
  await expect(searchCount(page)).toHaveText(/^(\d+ of )?\d+\+?$/)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(searchCount(page)).toHaveText(/^\d+ of \d+\+?$/)
})

test('a large document with no match does not block the input, and the count follows the last query', async ({
  page,
}) => {
  await open(page, 'harness')
  const line = 'const value = compute(input, options) // a line of code\n'
  await setText(page, line.repeat(200_000), '2')
  await expect(content(page)).toContainText('const value')
  await openSearch(page)
  const field = page.getByRole('textbox', { name: 'Find' })
  await field.pressSequentially('zzzz', { delay: 10 })
  // The field takes the keys while a scan runs, and the count is of the last query.
  await expect(field).toHaveValue('zzzz')
  await expect(searchCount(page)).toHaveText('0', { timeout: 20_000 })
  await field.fill('value')
  await expect(searchCount(page)).toHaveText(/^\d+\+$/, { timeout: 20_000 })
  // A move of the selection does not scan again: the list of matches answers.
  await page.keyboard.press('Enter')
  await expect(searchCount(page)).toHaveText(/^\d+ of \d+\+$/)
})

test('the diff divider resizes both editors and keeps the ratio through unified mode', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  const divider = page.getByRole('separator', { name: 'Resize diff panes' })
  const widths = () =>
    page
      .locator('.cm-mergeViewEditor')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().width))
  // Place the caret on a visible line, clear of the collapsed first block.
  await content(page)
    .locator('.cm-line')
    .filter({ hasText: 'MAX_ATTEMPTS' })
    .first()
    .click()
  await page.keyboard.type('draft')
  await expect(content(page)).toContainText('draft')
  const before = await widths()
  const rect = (await divider.boundingBox())!
  const x = rect.x + rect.width / 2,
    y = rect.y + 50
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 164, y, { steps: 5 })
  await page.mouse.up()
  const after = await widths()
  expect(after[0]! - before[0]!).toBeCloseTo(164, -1)
  expect(before[1]! - after[1]!).toBeCloseTo(164, -1)
  await expect(content(page)).toBeFocused()
  await expect(content(page)).toContainText('draft')
  await page.setViewportSize({ width: 500, height: 700 })
  await expect(divider).toHaveCount(0)
  await page.setViewportSize({ width: 1200, height: 700 })
  await expect(divider).toBeVisible()
  expect((await widths())[0]).toBeCloseTo(after[0]!, 0)
  await divider.dblclick()
  await expect(divider).toHaveAttribute('aria-valuenow', '50')
  await divider.press('ArrowRight')
  await expect(divider).toHaveAttribute('aria-valuenow', '55')
  await divider.press('Enter')
  await expect(divider).toHaveAttribute('aria-valuenow', '50')
  await expect(content(page)).toContainText('draft')
  expect(await calls(page)).toEqual(['dirty:true'])
})
