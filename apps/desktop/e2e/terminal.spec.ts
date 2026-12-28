import { expect, test, type Page } from '@playwright/test'
import type { Terminal } from '@xterm/xterm'

declare global {
  interface Window {
    onTerminalOpen?: (terminal: Terminal) => void
    openedTerminals?: WeakRef<Terminal>[]
    disposedTerminal?: Terminal
    closedRows?: WeakRef<object>[]
    terminalInput?: string[]
    openedLinks?: string[]
    sizeRequests?: [number, number, { width: number; height: number }?][]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
    terminalScreen?: (
      columns: number,
      rows: number,
      data: string,
    ) => Promise<void>
    webglContexts?: () => { live: number; evicted: number }
    terminalShown?: string[]
    terminalResized?: (columns: number, rows: number) => void
  }
}

// The keyboard behavior of a terminal tab, and the F6 way between the regions.
// The program gets each key that a terminal emulator gives to a program.
const terminalStory = (platform: 'macos' | 'linux' | 'windows') =>
  `/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

async function openTerminal(
  page: Page,
  platform: 'macos' | 'linux',
  reader = false,
) {
  const url = terminalStory(platform)
  await page.goto(
    reader ? url.replace('--terminal&', '--terminal-screen-reader&') : url,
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

const inputOf = (page: Page) => page.evaluate(() => window.terminalInput ?? [])

test('on Linux, the Ctrl keys, Tab, and F6 go to the program, and Ctrl+Shift+E leaves the terminal', async ({
  page,
}) => {
  const input = await openTerminal(page, 'linux')
  await expect(input).toHaveAccessibleDescription(/Ctrl\+Shift\+E/)
  await expect(page.getByRole('contentinfo')).not.toContainText('Ctrl+Shift+E')

  // Ctrl+W deletes a word in a shell; it must not close the tab.
  await page.keyboard.press('Control+W')
  await page.keyboard.press('Control+B')
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await expect(
    page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }),
  ).toBeVisible()
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeVisible()

  // A Ctrl+Shift letter goes to the workbench, as in other terminal emulators.
  await page.keyboard.press('Control+Shift+G')
  await expect(
    page.getByRole('tab', { name: 'Source Control' }),
  ).toHaveAttribute('aria-selected', 'true')

  // The function keys go to the program, as Midnight Commander uses them.
  await input.focus()
  await page.keyboard.press('F6')
  await page.keyboard.press('Shift+F6')
  await expect(input).toBeFocused()
  await expect
    .poll(() => inputOf(page))
    .toEqual(expect.arrayContaining(['\u001b[17~', '\u001b[17;2~']))

  await page.keyboard.press('Control+Shift+E')
  await expect(input).not.toBeFocused()
  await expect(page.locator('[data-region="side-bar"] :focus')).toHaveCount(1)
})

async function interactiveTerminal(
  page: Page,
  platform: 'linux' | 'macos' | 'windows',
) {
  await page.goto(
    terminalStory(platform).replace('--terminal&', '--terminal-sizes&'),
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('A')
  await page.evaluate(() => {
    window.terminalInput = []
  })
  return input
}

for (const platform of ['macos', 'linux', 'windows'] as const) {
  test(`${platform} keeps the browser menu out of the terminal and reports right clicks once`, async ({
    page,
  }) => {
    const input = await interactiveTerminal(page, platform)
    const menu = page.getByRole('menu')
    const dismiss = async () => {
      await expect(menu).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(input).toBeFocused()
    }
    const screen = page.locator('.xterm-screen')
    const requests = await page.evaluateHandle(() => {
      const events: MouseEvent[] = []
      // Observe the real target before the terminal stops propagation.
      document.addEventListener(
        'contextmenu',
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('.xterm, [role="menu"]')
          )
            events.push(event)
        },
        true,
      )
      return events
    })
    const right = async (modifier?: 'Shift' | 'Control') => {
      await screen.click({
        button: 'right',
        modifiers: modifier ? [modifier] : [],
      })
      expect(
        await requests.evaluate((events) =>
          events.splice(0).map((event) => event.defaultPrevented),
        ),
      ).toEqual([true])
    }
    await right()
    await expect(menu.getByRole('menuitem', { name: 'Copy' })).toBeDisabled()
    await dismiss()
    await right('Shift')
    await dismiss()
    await right('Control')
    await dismiss()
    expect(await inputOf(page)).toEqual([])
    await page.evaluate(() => window.terminalOutput!('\x1b[?1000h\x1b[?1006h'))
    await right()
    const sent = () =>
      inputOf(page).then((data) => data.join('').replaceAll('\x1b', 'ESC'))
    await expect.poll(sent).toMatch(/^ESC\[<2;(\d+);(\d+)MESC\[<2;\1;\2m$/)
    await expect(menu).toHaveCount(0)
    const report = await sent()
    await right('Shift')
    await dismiss()
    for (const key of ['ContextMenu', 'Shift+F10']) {
      await page.keyboard.press(key)
      await dismiss()
    }
    // On Windows, Menu keyup can target the popup that opened on keydown.
    expect(
      await requests.evaluate((events) =>
        events.every((event) => event.defaultPrevented),
      ),
    ).toBe(true)
    expect(await sent()).toBe(report)
  })

  test(`${platform} terminal menu copies the selection and orders a delayed paste before Enter`, async ({
    page,
  }) => {
    const input = await interactiveTerminal(page, platform)
    const clipboard = await page.evaluateHandle(() => {
      const writes: string[] = []
      const read = () =>
        new Promise<string>((resolve) => {
          window.finishRead = resolve
        })
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            writes.push(text)
          },
          readText: read,
        },
      })
      Object.defineProperty(window, '__TAURI_INTERNALS__', {
        value: {
          invoke: (command: string, { primary }: { primary: boolean }) => {
            if (command !== 'read_terminal_selection' || primary)
              throw Error(command)
            return read()
          },
        },
      })
      return writes
    })
    await page.evaluate(() =>
      window.terminalOutput!('\x1b[2J\x1b[Hsample\r\nsecond\x1b[?2004h'),
    )
    const screen = page.locator('.xterm-screen')
    const point = await screen.boundingBox()
    if (!point) throw Error('The terminal has no screen.')
    await page.mouse.move(point.x + 1, point.y + 5)
    await page.mouse.down()
    await page.mouse.move(point.x + 90, point.y + 5, { steps: 6 })
    await page.mouse.up()
    await screen.click({ button: 'right' })
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitem', { name: 'Copy' }).click()
    await expect(input).toBeFocused()
    expect(await clipboard.jsonValue()).toEqual(['sample'])
    await page.keyboard.press('Shift+F10')
    await expect(menu).toBeFocused()
    await page.keyboard.press('End')
    await expect(
      menu.getByRole('menuitem', { name: 'Clear terminal' }),
    ).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(menu.getByRole('menuitem', { name: 'Find' })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(
      menu.getByRole('menuitem', { name: 'Select all' }),
    ).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(input).toBeFocused()
    // WebGL draws the selection on the canvas. Read what Copy sends.
    await page.keyboard.press('ContextMenu')
    await menu.getByRole('menuitem', { name: 'Copy' }).click()
    await expect(input).toBeFocused()
    expect((await clipboard.jsonValue())[1]).toMatch(/^sample\r?\nsecond/)
    await page.keyboard.press('ContextMenu')
    await menu.getByRole('menuitem', { name: 'Paste' }).click()
    await expect(input).toBeFocused()
    await page.keyboard.press('Enter')
    expect(await inputOf(page)).toEqual([])
    await page.evaluate(() => window.finishRead('one\ntwo'))
    await expect
      .poll(async () => (await inputOf(page)).join(''))
      .toBe('\x1b[200~one\rtwo\x1b[201~\r')
  })
}

test('Linux routes the two selections once and leaves an unbound Ctrl+Shift key to the shell', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'Linux uses WebKitGTK.')
  await interactiveTerminal(page, 'linux')
  await page.evaluate(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke: async (command: string, { primary }: { primary: boolean }) => {
          if (command !== 'read_terminal_selection') throw Error(command)
          return primary ? 'primary' : 'clipboard'
        },
      },
    })
  })
  const sent = async () => (await inputOf(page)).join('')
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+v')
  await page.keyboard.press('Control+Shift+j')
  await page.keyboard.press('Control+Shift+v')
  await page.keyboard.press('Control+Shift+Insert')
  await page.keyboard.press('Shift+Insert')
  const screen = page.locator('.xterm-screen')
  await screen.click({ button: 'middle' })
  await page.keyboard.press('Enter')
  const before = '\x03\x16\nclipboardclipboardprimaryprimary\r'
  await expect.poll(sent).toBe(before)
  await page.evaluate(() =>
    window.terminalOutput!('\x1b[?2004h\x1b[?1000h\x1b[?1006h'),
  )
  await screen.click({ button: 'middle' })
  await expect
    .poll(async () =>
      (await sent()).slice(before.length).replaceAll('\x1b', 'ESC'),
    )
    .toMatch(/^ESC\[<1;\d+;\d+MESC\[<1;\d+;\d+m$/)
  const mouse = await sent()
  await screen.click({ button: 'middle', modifiers: ['Shift'] })
  await expect.poll(sent).toBe(mouse + '\x1b[200~primary\x1b[201~')
})

test('a window switch cancels a pending Linux Ctrl+Shift+V paste and queued input', async ({
  page,
}) => {
  await interactiveTerminal(page, 'linux')
  await page.evaluate(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke: (command: string, { primary }: { primary: boolean }) => {
          if (command !== 'read_terminal_selection' || primary)
            throw Error(command)
          return new Promise<string>((resolve) => {
            window.finishRead = resolve
          })
        },
      },
    })
  })
  const sent = async () => (await inputOf(page)).join('')
  await page.keyboard.press('Control+Shift+v')
  await page.keyboard.press('q')
  await page.keyboard.press('Enter')
  expect(await sent()).toBe('')
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'))
    window.finishRead('late')
  })
  await page.keyboard.press('r')
  await expect.poll(sent).toBe('r')
})

test('a pending Linux selection paste waits for a new composition or its cancellation', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'Linux uses WebKitGTK.')
  const input = await interactiveTerminal(page, 'linux')
  await page.evaluate(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke: () =>
          new Promise<string>((resolve) => {
            window.finishRead = resolve
          }),
      },
    })
  })
  const sent = async () => (await inputOf(page)).join('')
  let expected = ''
  for (const cancel of [false, true]) {
    await page.keyboard.insertText('한')
    await expect(page.locator('.composition-view.active')).toContainText('한')
    await page.keyboard.press('Shift+Insert')
    expected += '한'
    await expect.poll(sent).toBe(expected)
    await page.keyboard.insertText('글')
    await expect(page.locator('.composition-view.active')).toContainText('글')
    await page.evaluate(() => window.finishRead('one\ntwo'))
    expect(await sent()).toBe(expected)
    if (cancel)
      await input.evaluate((el) => {
        const textarea = el as HTMLTextAreaElement
        textarea.value = ''
        textarea.dispatchEvent(
          new InputEvent('input', {
            inputType: 'deleteContentBackward',
            bubbles: true,
          }),
        )
      })
    await page.keyboard.press('Enter')
    expected += 'one\rtwo' + (cancel ? '' : '글') + '\r'
    await expect.poll(sent).toBe(expected)
  }
})

test('macOS pastes the selection with Shift+Command+V or the middle button', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'macOS uses WebKit.')
  await interactiveTerminal(page, 'macos')
  await page.evaluate(() => window.terminalOutput!('\x1b[2J\x1b[Hsample'))
  const screen = page.locator('.xterm-screen')
  const point = await screen.boundingBox()
  if (!point) throw Error('The terminal has no screen.')
  for (const action of ['key', 'middle']) {
    await page.mouse.move(point.x + 1, point.y + 5)
    await page.mouse.down()
    await page.mouse.move(point.x + 90, point.y + 5, { steps: 6 })
    await page.mouse.up()
    if (action === 'key') await page.keyboard.press('Meta+Shift+v')
    else await screen.click({ button: 'middle' })
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => (await inputOf(page)).join(''))
      .toBe(action === 'key' ? 'sample\r' : 'sample\rsample\r')
  }
})

test('the Explorer shortcut is available in the tooltip and palette without a status bar hint', async ({
  page,
}) => {
  const input = await openTerminal(page, 'macos')
  await expect(input).toHaveAccessibleDescription(/⇧⌘E/)
  await expect(page.getByRole('contentinfo')).not.toContainText('⇧⌘E')
  await page.getByRole('tab', { name: 'Explorer', exact: true }).hover()
  const keys = '[data-slot="kbd"]'
  await expect(
    page.locator('[data-slot="tooltip-content"]').locator(keys),
  ).toHaveText(['⇧', '⌘', 'E'])
  await expect(input).toBeFocused()
  await page.keyboard.press('Meta+Shift+P')
  const command = page.getByRole('option', { name: /Show Explorer/ })
  await expect(command.locator(keys)).toHaveText(['⇧', '⌘', 'E'])
})

test('on macOS, the Command keys reach the workbench from a terminal', async ({
  page,
}) => {
  const input = await openTerminal(page, 'macos')
  await page.keyboard.press('Meta+B')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeHidden()
  await expect(input).toBeFocused()

  await page.keyboard.press('Meta+Shift+E')
  await expect(input).not.toBeFocused()
  await expect(page.locator('[data-region="side-bar"] :focus')).toHaveCount(1)

  await input.focus()
  await page.keyboard.press('Meta+W')
  await expect(
    page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }),
  ).toBeHidden()
})

test('F6 and Shift+F6 move the focus through the regions of the window', async ({
  page,
}) => {
  await page.goto(terminalStory('macos'))
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const activity = page.getByRole('tab', { name: 'Explorer', exact: true })
  await activity.focus()

  await page.keyboard.press('F6')
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toBeFocused()
  await page.keyboard.press('F6')
  await expect(
    page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }),
  ).toBeFocused()
  await page.keyboard.press('F6')
  const terminal = page.getByRole('textbox', { name: 'Terminal input' })
  await expect(terminal).toBeFocused()
  // In the terminal, F6 goes to the program, and the Explorer shortcut leaves.
  await page.keyboard.press('F6')
  await expect(terminal).toBeFocused()
  await page.keyboard.press('Meta+Shift+E')
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toBeFocused()
  await page.keyboard.press('Shift+F6')
  await expect(activity).toBeFocused()

  await page.keyboard.press('Shift+F6')
  await expect(page.locator('[data-region="status-bar"] :focus')).toHaveCount(1)
  await page.keyboard.press('F6')
  await expect(activity).toBeFocused()
})

test('a terminal keeps its output while another tab is open', async ({
  page,
}) => {
  await openTerminal(page, 'macos', true)
  const shell = page.locator('[data-terminal]').filter({ hasText: 'pnpm test' })
  await shell.evaluate((element) => element.setAttribute('data-probe', ''))

  await page.getByRole('tab', { name: /^codex feat\/explorer/ }).click()
  await expect(shell).toBeHidden()
  // This session started in a hidden tab: it opens now, with its output and
  // a grid that fills the tab.
  const agent = page
    .locator('[data-terminal]')
    .filter({ hasText: '~/code/vvorkflow.explorer' })
  await expect(agent).toBeVisible()
  const [screenWidth, hostWidth] = await agent.evaluate((element) => [
    element.querySelector('.xterm-screen')?.getBoundingClientRect().width ?? 0,
    element.getBoundingClientRect().width,
  ])
  expect(screenWidth).toBeGreaterThan(hostWidth * 0.9)
  await page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }).click()
  // The same terminal comes back, with its output; it was not made again.
  await expect(page.locator('[data-terminal][data-probe]')).toBeVisible()
  await expect(page.locator('[data-terminal][data-probe]')).toContainText(
    'pnpm test',
  )
})

test('the status bar shows the release of the earlier engine of the active terminal', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-earlier-engine&viewMode=story&globals=a11y.manual:!true',
  )
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const status = page.getByRole('contentinfo', { name: 'Status' })
  const engine = status.getByRole('button', { name: /^Local engine/ })
  const literal = (text: string) => text.replaceAll('.', '\\.')
  const shows = async (label: string, release: string) => {
    await expect(engine.getByText(label, { exact: true })).toBeVisible()
    await expect(engine).toHaveAttribute('title', `Engine v${release}`)
    // The visible label starts the name, and the description follows it.
    await expect(engine).toHaveAccessibleName(
      new RegExp(`^${literal(label)}\\W+Engine v${literal(release)}$`),
    )
  }

  // The engine of an earlier release runs the terminal of the active tab.
  await shows('Local engine · v0.19.0', '0.19.0')
  const before = await status.boundingBox()

  // A terminal of the engine of the window shows that engine as before.
  await page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }).click()
  await shows('Local engine', '0.20.0')
  // The label is not a notice: the status bar keeps its place and height.
  expect(await status.boundingBox()).toEqual(before)

  await page.getByRole('tab', { name: /^zsh feat\/explorer/ }).click()
  await shows('Local engine · v0.19.0', '0.19.0')
})

test('a terminal tells its session when it stops and starts to show', async ({
  page,
}) => {
  await openTerminal(page, 'macos', true)
  const shown = () => page.evaluate(() => window.terminalShown ?? [])
  await page.getByRole('tab', { name: /^codex feat\/explorer/ }).click()
  await expect.poll(shown).toContain('shell-terminal-tabs false')
  await page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }).click()
  await expect.poll(shown).toContain('shell-terminal-tabs true')
})

test('a terminal tab that stays hidden for 5 minutes drops its terminal, and gets its screen again', async ({
  page,
}) => {
  await page.clock.install()
  await openTerminal(page, 'macos', true)
  const shellTab = page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ })
  const agentTab = page.getByRole('tab', { name: /^codex feat\/explorer/ })
  const probe = page.locator('[data-terminal][data-probe]')
  await page
    .locator('[data-terminal]')
    .filter({ hasText: 'pnpm test' })
    .evaluate((element) => element.setAttribute('data-probe', ''))

  // Hidden for less than the time: the same terminal comes back.
  await agentTab.click()
  await page.clock.runFor(4 * 60 * 1000)
  await shellTab.click()
  await expect(probe).toBeVisible()

  // Hidden for the time: a new terminal, with the screen of the session again.
  await agentTab.click()
  await page.clock.runFor(5 * 60 * 1000 + 1000)
  await shellTab.click()
  await expect(
    page.locator('[data-terminal]').filter({ hasText: 'pnpm test' }),
  ).toBeVisible()
  await expect(probe).toHaveCount(0)
})

for (const [platform, modifier] of [
  ['macos', 'Meta'],
  ['linux', 'Control'],
] as const)
  test(`on ${platform}, ${modifier}+click opens a hyperlink of the program, and a click does not`, async ({
    page,
  }) => {
    // This test clicks a DOM glyph. Exercise fallback when WebGL is unavailable.
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        ...args: Parameters<typeof original>
      ) {
        if (args[0] === 'webgl2') return null
        return original.apply(this, args)
      } as typeof original
    })
    await openTerminal(page, platform)
    const version = page
      .locator('.xterm-rows span')
      .filter({ visible: true, hasText: /^v5\.1\.0$/ })
    // The screen of xterm.js lies over the rows and takes the pointer, as for a
    // person, so the click goes to the place of the text.
    await version.click({ force: true })
    await page.waitForTimeout(100)
    expect(await page.evaluate(() => window.openedLinks ?? [])).toEqual([])
    await version.click({ force: true, modifiers: [modifier] })
    await expect
      .poll(() => page.evaluate(() => window.openedLinks ?? []))
      .toEqual(['https://vitest.dev/'])
  })

test('typing reclaims a changed grid without a focus change or a second request', async ({
  page,
}) => {
  const input = await interactiveTerminal(page, 'macos')
  const requests = () => page.evaluate(() => window.sizeRequests!)
  const initial = await requests()
  const [columns, rows] = initial.at(-1)!
  const lines = page.locator('.xterm-accessibility-tree > div')
  await page.evaluate(
    ([cols, count]) => window.terminalResized!(cols, count + 5),
    [columns, rows] as const,
  )
  await expect(lines).toHaveCount(rows + 5)
  await expect(input).toBeFocused()
  await page.keyboard.type('abc')
  await expect(lines).toHaveCount(rows)
  expect((await requests()).slice(initial.length)).toEqual([initial.at(-1)])
  await expect.poll(async () => (await inputOf(page)).join('')).toBe('abc')
})

test('the active terminal fits again after a larger client resizes the session and leaves', async ({
  page,
  context,
}) => {
  const clients = new Set<Page>()
  // The session gives each attached terminal the same ordered size events.
  async function attach(
    client: Page,
    height: number,
    platform: 'macos' | 'windows',
  ) {
    await client.setViewportSize({ width: 1200, height })
    await client.exposeFunction(
      'shareTerminalSize',
      async (columns: number, rows: number) => {
        clients.add(client)
        await Promise.all(
          [...clients].map((other) =>
            other.evaluate(
              ([cols, lines]) => window.terminalResized!(cols, lines),
              [columns, rows] as const,
            ),
          ),
        )
      },
    )
    await client.goto(
      terminalStory(platform).replace('--terminal&', '--terminal-sizes&'),
    )
    const input = client.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    await expect.poll(() => fits(client)).toBe(true)
    return input
  }

  function fits(client: Page) {
    return client.locator('.xterm-screen').evaluate((screen) => {
      const host = screen.closest('.xterm')!.parentElement!
      const height = screen.getBoundingClientRect().height
      const rows = window.sizeRequests?.at(-1)?.[1]
      return (
        !!rows &&
        height > 0 &&
        height <= host.clientHeight &&
        host.clientHeight - height < height / rows
      )
    })
  }

  const input = await attach(page, 605, 'macos')
  const larger = await context.newPage()
  await attach(larger, 950, 'windows')
  await expect.poll(() => fits(page)).toBe(false)
  await page.bringToFront()
  await input.evaluate((field) => {
    field.blur()
    field.focus()
  })
  await expect.poll(() => fits(page)).toBe(true)
  await expect.poll(() => fits(larger)).toBe(false)
  await larger.bringToFront()
  await larger.keyboard.type('x')
  await expect.poll(() => fits(larger)).toBe(true)
  await expect.poll(() => fits(page)).toBe(false)
  clients.delete(larger)
  await larger.close()
  await page.bringToFront()
  // Headless browsers can keep both pages focused.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => fits(page)).toBe(true)
  expect(await page.evaluate(() => window.sizeRequests?.length)).toBe(3)
})

for (const fontLoads of [false, true])
  test(`the terminal draws the output before a size change of its session at the size before it${fontLoads ? ', also when its font still loads' : ''}`, async ({
    page,
  }) => {
    // The font starts to load before the terminal mounts, and arrives after
    // the terminal could open. WebKit's document.fonts.check() counts such a
    // font, with font-display: swap, as loaded.
    let mounted = () => {}
    if (fontLoads) {
      const terminalMounted = new Promise<void>((resolve) => {
        mounted = resolve
      })
      await page.route(
        /geist-mono-latin-wght-normal-[^/]*\.woff2$/,
        async (route) => {
          const response = await route.fetch()
          const body = await response.body()
          await terminalMounted
          await route.fulfill({ response, body })
        },
      )
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          void document.fonts.load('13px "Geist Mono Variable"')
        })
      })
    }
    // The load event of the page waits for the font.
    await page.goto(
      '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true',
      { waitUntil: 'domcontentloaded' },
    )
    if (fontLoads) {
      // The terminal subscribes to its session and asks for its font when it
      // mounts. Without the font, it would open by the next frame.
      await page.waitForFunction(() => window.terminalOutput !== undefined)
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      mounted()
    }
    await expectSizeChange(page)
  })

async function expectSizeChange(page: Page) {
  const rows = page
    .locator('.xterm-accessibility-tree')
    .filter({ visible: true })
    .first()
    .locator(':scope > div')
  // The text of a row up to its mark, which is at the last column.
  const columnsTo = async (row: number) =>
    ((await rows.nth(row).textContent()) ?? '').trimEnd().length
  await expect.poll(() => columnsTo(1)).toBeGreaterThan(0)
  const requests = await page.evaluate(() => window.sizeRequests ?? [])
  const before = requests.length > 1 ? requests.at(-2)![0] : 80
  expect(await columnsTo(0)).toBe(before)
  expect(await columnsTo(1)).toBe(requests.at(-1)![0])
  const actual = await page.locator('.xterm-screen').evaluate((screen) => ({
    width: screen.clientWidth,
    height: screen.clientHeight,
  }))
  const pixels = requests.at(-1)![2]!
  expect(Math.abs(pixels.width - actual.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(pixels.height - actual.height)).toBeLessThanOrEqual(1)
}

test('WebGL can return the live terminal to DOM rendering after context loss', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  await expect(
    page.locator('.xterm-accessibility-tree > div').nth(1),
  ).toContainText('A')
  await page.evaluate(() => window.terminalOutput!('\r\n한글 ██████'))
  await expect(page.locator('.xterm-accessibility-tree')).toContainText(
    '한글 ██████',
  )
  const result = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '.xterm-screen canvas:not([class])',
    )
    const gl = canvas?.getContext('webgl2')
    if (!gl)
      return document.createElement('canvas').getContext('webgl2')
        ? 'missing'
        : 'unsupported'
    const loss = gl.getExtension('WEBGL_lose_context')
    if (!loss) return 'unsupported'
    loss.loseContext()
    return 'lost'
  })
  test.skip(
    result === 'unsupported',
    'WebGL context loss is unavailable on this runner',
  )
  expect(result).toBe('lost')
  await expect(page.locator('.xterm-rows')).toContainText('한글 ██████', {
    timeout: 10000,
  })
  await page.evaluate(() => window.terminalOutput!('\r\nafter context loss'))
  await expect(page.locator('.xterm-rows')).toContainText('after context loss')
})

test('a screen restore sets the focus mode again but never makes the terminal report the focus', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:linux',
  )
  await expect(
    page.locator('.xterm-accessibility-tree > div').nth(1),
  ).toContainText('A')
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  // The program turns the focus reports on: xterm.js reports the focus.
  await page.evaluate(() => window.terminalOutput!('\x1b[?1004h'))
  await expect
    .poll(async () => JSON.stringify((await inputOf(page)).join('')))
    .toBe(JSON.stringify('\x1b[I'))
  await page.evaluate(() => {
    window.terminalInput = []
  })
  // A restore sets the mode again, as each screen frame of the engine does.
  await page.evaluate(() =>
    window.terminalScreen!(80, 24, '\x1b[5;1Hrestored\x1b[?1004h'),
  )
  await expect(page.locator('.xterm-accessibility-tree')).toContainText(
    'restored',
  )
  // The mode stays on: a real change of the focus is the only report.
  await input.blur()
  await expect
    .poll(async () => JSON.stringify((await inputOf(page)).join('')))
    .toBe(JSON.stringify('\x1b[O'))
})

test('only a terminal that shows holds a WebGL context, also with 20 tabs', async ({
  page,
}) => {
  // Count each WebGL context, and each loss that the terminal did not ask
  // for: Chromium takes the oldest live context from a page that has 16.
  await page.addInitScript(() => {
    const contexts = new Set<WebGL2RenderingContext>()
    const released = new WeakSet<WebGL2RenderingContext>()
    let evicted = 0
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof getContext>
    ) {
      const context = getContext.apply(this, args)
      if (
        args[0] === 'webgl2' &&
        context instanceof WebGL2RenderingContext &&
        !contexts.has(context)
      ) {
        contexts.add(context)
        this.addEventListener('webglcontextlost', () => {
          if (!released.has(context)) evicted += 1
        })
        const loss = context.getExtension('WEBGL_lose_context')
        if (loss) {
          const lose = loss.loseContext.bind(loss)
          loss.loseContext = () => {
            released.add(context)
            lose()
          }
        }
      }
      return context
    } as typeof getContext
    window.webglContexts = () => ({
      live: [...contexts].filter((context) => !context.isContextLost()).length,
      evicted,
    })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-tabs&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const supported = await page.evaluate(() => {
    const probe = document.createElement('canvas').getContext('webgl2')
    probe?.getExtension('WEBGL_lose_context')?.loseContext()
    return !!probe
  })
  test.skip(!supported, 'WebGL is unavailable on this runner')
  for (let index = 1; index <= 20; index++) {
    const tab = page.getByRole('tab', {
      name: new RegExp(`^zsh ${index}(?!\\d)`),
    })
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(
      page.locator('[data-terminal]:visible .xterm-screen canvas:not([class])'),
    ).toHaveCount(1)
  }
  expect(await page.evaluate(() => window.webglContexts!())).toEqual({
    live: 1,
    evicted: 0,
  })
})

test('a passive terminal draws output and sends input but only the designated terminal answers', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:linux',
  )
  await expect(
    page.locator('.xterm-accessibility-tree > div').nth(1),
  ).toContainText('A')
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await page.evaluate(async () => {
    window.terminalInput = []
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke: async (name: string) => {
          if (name !== 'read_terminal_selection') throw Error(name)
          return '\x1b[4;8R'
        },
      },
    })
    const send = window.terminalOutput!
    // Queue the role changes before xterm gets to parse the first query.
    await Promise.all([
      send('\x1b[4;8H\x1b[6n'),
      send('\x1b[5;9Hvisible\x1b[6n\x1b[c\x1b[>c\x1b]10;?\x1b\\', true),
      send('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\', true),
      send('\x1b[6', true),
      send('n'),
      send('\x1b[6n', true),
    ])
  })
  await expect(page.locator('.xterm-accessibility-tree')).toContainText(
    'visible',
  )
  await page.keyboard.press('a')
  await page.keyboard.press('ArrowUp')
  // Paste the bytes of a cursor report from the passive view. They go as
  // a paste, not as an answer, with ESC as U+241B by the filter of VTE.
  await page.keyboard.press('Control+Shift+Insert')
  await expect
    .poll(async () => (await inputOf(page)).join(''))
    .toBe('\x1b[4;8R\x1b[5;16Ra\x1b[A\u241b[4;8R')
})

test('the terminal draws split SIXEL, Kitty and iTerm2 images and answers capability queries', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true',
  )
  await expect(
    page.locator('.xterm-accessibility-tree > div').nth(1),
  ).toContainText('A')
  const send = (value: string) =>
    page.evaluate((data) => window.terminalOutput!(data), value)
  const layer = page.locator('canvas.xterm-image-layer-top')
  const pixel = (x: number, y: number) =>
    layer.evaluateAll(
      ([canvas], [x, y]) =>
        canvas instanceof HTMLCanvasElement
          ? Array.from(canvas.getContext('2d')!.getImageData(x, y, 1, 1).data)
          : [],
      [x, y],
    )
  await send('\x1b[c')
  await expect
    .poll(() => inputOf(page))
    .toContainEqual(expect.stringContaining('\x1b[?62;4;'))

  // A program can draw a preview in its alternate screen and restore the cursor.
  await send('\x1b[?1049h\x1b[H\x1b7\x1bPq"1;1;24;12#1;2;100;0;0')
  await send('#1!24~-!24~\x1b\\\x1b8')
  await expect.poll(() => pixel(4, 4)).toEqual([255, 0, 0, 255])
  await send('\x1b[?1049l')
  await expect.poll(() => pixel(4, 4)).not.toEqual([255, 0, 0, 255])

  const png = await (await page.request.get('/media/transparent.png')).body()
  await send('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\')
  await expect.poll(() => inputOf(page)).toContain('\x1b_Gi=31;OK\x1b\\')

  // Codex transmits a PNG directly and deletes its placement by image ID.
  const payload = png.toString('base64')
  await send('\x1b[?1049h\x1b[H\x1b_Ga=T,t=d,f=100,i=49408,q=2,C=1,m=1;')
  await send(payload.slice(0, 1024) + '\x1b\\\x1b_Gm=0;')
  await send(payload.slice(1024) + '\x1b\\')
  await expect.poll(async () => (await pixel(14, 32))[3]).toBeGreaterThan(0)
  await send('\x1b_Ga=d,d=I,i=49408,q=2;\x1b\\')
  await expect.poll(async () => (await pixel(14, 32))[3] ?? 0).toBe(0)
  await send('\x1b[?1049l')

  await send('\x1b[H\x1b]1337;File=inline=1;size=' + png.length + ':')
  await send(payload + '\x07')
  await expect.poll(async () => (await pixel(14, 32))[3]).toBeGreaterThan(0)
  await send('\r\ntext after images')
  await expect(page.locator('.xterm-accessibility-tree')).toContainText(
    'text after images',
  )
})

test('a disposed terminal releases every row of its history', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Force collection in Chromium.')
  await page.addInitScript(() => {
    window.openedTerminals = []
    window.onTerminalOpen = (terminal) =>
      window.openedTerminals!.push(new WeakRef(terminal))
  })
  await openTerminal(page, 'macos')
  const count = await page.evaluate(async () => {
    const terminal = window
      .openedTerminals!.map((ref) => ref.deref())
      .find((term) => term?.textarea === document.activeElement)!
    await new Promise<void>((done) =>
      terminal.write('history\r\n'.repeat(2000) + '\x1b[?1049halternate', done),
    )
    // Hold the disposed wrapper as a delayed callback could. The rows
    // must be collectible even before the wrapper itself is collected.
    window.disposedTerminal = terminal
    const { normal, alternate } = terminal.buffer
    window.closedRows = [normal, alternate].flatMap((buffer) =>
      Array.from(
        { length: buffer.length },
        (_, row) => new WeakRef(buffer.getLine(row)!),
      ),
    )
    return window.closedRows.length
  })
  expect(count).toBeGreaterThan(1900)
  const live = async () => {
    await page.requestGC()
    return page.evaluate(
      () => window.closedRows!.filter((ref) => ref.deref()).length,
    )
  }
  expect(await live()).toBe(count)
  await page.keyboard.type('exit')
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ }),
  ).toHaveCount(0)
  await expect.poll(live).toBe(0)
})

test('the tab of a terminal closes when its shell ends', async ({ page }) => {
  await openTerminal(page, 'macos')
  const tab = page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ })
  await expect(tab).toBeVisible()
  await page.keyboard.type('exit')
  await page.keyboard.press('Enter')
  await expect(tab).toHaveCount(0)
})

test('a refused write pauses the terminal until the user resumes input', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  const rows = page.locator('.xterm-accessibility-tree > div')
  await expect(rows.nth(1)).toContainText('A')
  // The PTY can split a cursor movement across two output frames.
  await page.evaluate(() =>
    window.terminalOutput!('\x1b[2J\x1b[1;1HSTART\x1b['),
  )
  let reject!: (e: Error) => void
  const request = new Promise<void>((_, fail) => {
    reject = fail
  })
  let calls = 0
  await page.exposeFunction('beforeTerminalWrite', () =>
    ++calls === 1 ? request : undefined,
  )
  await page.keyboard.type('run')
  await page.keyboard.press('Enter')
  await expect.poll(() => calls).toBe(1)
  reject(new Error('offline'))
  const alert = page.getByRole('alert').filter({ hasText: 'Input paused' })
  await expect(alert).toContainText('4 bytes.')
  await page.evaluate(() => window.terminalOutput!('5;1HEND'))
  await expect(rows.first()).toContainText('START')
  await expect(rows.nth(4)).toContainText('END')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  const resume = page.getByRole('button', { name: 'Resume input' })
  await expect(resume).toBeFocused()
  expect(calls).toBe(1)
  await page.keyboard.press('Enter')
  await expect(input).toBeFocused()
  await expect(alert).toHaveCount(0)
  await page.keyboard.type('new')
  await expect.poll(async () => (await inputOf(page)).join('')).toBe('new')
})
