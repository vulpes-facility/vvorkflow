import { expect, type Locator, type Page } from '@playwright/test'

// The tab strip of the sample of the actions of an agent, for the checks of
// the keys and the moves of the tabs (docs/architecture/workbench.md, "Tabs").
declare global {
  interface Window {
    /** The sample actions of an agent (`fixtures/agent-actions.ts`). */
    agentActions?: { open: () => void; launch: () => void }
    terminalInput?: string[]
  }
}

export const story = (platform: 'macos' | 'windows') =>
  `/iframe.html?id=screens-workbench--agent-actions&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

/**
 * The tabs of the active group in the order of the strip, the selected tab,
 * and where the keyboard focus is: the input of a terminal or of an editor,
 * or another control of the content of the tab, that shows in the active
 * group.
 */
export const state = (page: Page) =>
  page.evaluate(() => {
    const group = document.querySelector('.dv-active-group')
    const tabs = [...(group?.querySelectorAll('[role="tab"]') ?? [])]
    const name = (tab?: Element) =>
      (tab?.getAttribute('aria-label') ?? tab?.textContent ?? '').trim()
    const focus = document.activeElement
    const shown =
      !!focus &&
      !!group?.contains(focus) &&
      !focus.closest('.dv-tabs-container') &&
      focus.getClientRects().length > 0
    return {
      strip: tabs.map((tab) => name(tab)),
      selected: name(
        tabs.find((tab) => tab.getAttribute('aria-selected') === 'true'),
      ),
      focus: !shown
        ? 'elsewhere'
        : focus.classList.contains('xterm-helper-textarea')
          ? 'terminal'
          : focus.closest('.cm-content')
            ? 'editor'
            : 'content',
    }
  })

/** The tab strip of the sample, with the content that takes the focus. */
export const content: Record<string, string> = {
  Welcome: 'content',
  'codex feat/explorer': 'terminal',
  'status-bar.tsx': 'editor',
  claude: 'terminal',
}

/**
 * A terminal of an agent with the keyboard, and behind it a file and another
 * terminal that the agent opened, after the Welcome tab.
 */
export async function open(page: Page, platform: 'macos' | 'windows') {
  await page.goto(story(platform))
  const screen = page.locator('.xterm-screen').locator('visible=true')
  await screen.waitFor()
  await screen.click()
  await page.evaluate(() => {
    window.agentActions!.open()
    window.agentActions!.launch()
  })
  await expect
    .poll(() => state(page))
    .toEqual({
      strip: Object.keys(content),
      selected: 'codex feat/explorer',
      focus: 'terminal',
    })
  await page.evaluate(() => {
    window.terminalInput = []
  })
}

/** The names of the tabs of each group, in the order of the groups. */
export const groups = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.dv-groupview')].map((group) =>
      [...group.querySelectorAll('[role="tab"]')].map((tab) =>
        (tab.getAttribute('aria-label') ?? tab.textContent ?? '').trim(),
      ),
    ),
  )

/**
 * Drags `from` onto the left part of `to` with the mouse. The drag of the tabs
 * is of pointer events, which starts after a move of a few pixels and finds
 * its target with the next moves.
 */
export async function drag(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!
  const end = (await to.boundingBox())!
  const y = (box: typeof start) => box.y + box.height / 2
  await page.mouse.move(start.x + start.width / 2, y(start))
  await page.mouse.down()
  await page.mouse.move(start.x + start.width / 2 - 16, y(start), { steps: 4 })
  await page.mouse.move(end.x + 6, y(end), { steps: 12 })
  await page.mouse.up()
}
