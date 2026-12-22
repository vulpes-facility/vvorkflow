import { expect, test, type Page } from '@playwright/test'

// The actions of agents in the workbench (docs/architecture/workbench.md,
// "IDE actions of agents"): a file and a terminal open behind the active tab,
// the keyboard stays in the terminal of the agent, and a notice in the status
// bar shows the tab.
declare global {
  interface Window {
    /** The sample actions of an agent (`fixtures/agent-actions.ts`). */
    agentActions?: { open: () => void; launch: () => void }
  }
}

const story =
  '/iframe.html?id=screens-workbench--agent-actions&viewMode=story&globals=a11y.manual:!true'

/**
 * Whether the keyboard focus is in the input of a terminal, and the title of
 * the active tab of its group.
 */
const focused = (page: Page) =>
  page.evaluate(() => {
    const input = document.activeElement
    return {
      input: input?.classList.contains('xterm-helper-textarea'),
      tab: input
        ?.closest('.dv-active-group')
        ?.querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent?.trim(),
    }
  })

async function open(page: Page) {
  await page.goto(story)
  const screen = page.locator('.xterm-screen').locator('visible=true')
  await screen.waitFor()
  await screen.click()
  await expect.poll(() => focused(page)).toMatchObject({ input: true })
}

test('a file and a terminal of an agent open behind the terminal, which keeps the keyboard', async ({
  page,
}) => {
  await open(page)
  const caller = page.getByRole('tab', { name: 'codex feat/explorer' })
  await expect(caller).toHaveAttribute('aria-selected', 'true')
  const notice = page.locator('[data-slot="status-notice"]')
  const box = () =>
    page
      .locator('[data-region="status-bar"]')
      .evaluate((bar) => bar.getBoundingClientRect().height)
  const height = await box()

  await page.evaluate(() => window.agentActions!.open())
  const file = page.getByRole('tab', { name: 'status-bar.tsx', exact: true })
  await expect(file).toHaveAttribute('aria-selected', 'false')
  await expect(notice).toContainText(
    'codex opened apps/desktop/src/pages/workbench/status-bar.tsx',
  )

  await page.evaluate(() => window.agentActions!.launch())
  const launched = page.getByRole('tab', { name: 'claude', exact: true })
  await expect(launched).toHaveAttribute('aria-selected', 'false')
  await expect(notice).toContainText('codex started claude')

  // The terminal of the agent keeps the active tab and the keyboard, and the
  // notice changes no size.
  await expect(caller).toHaveAttribute('aria-selected', 'true')
  const focus = await focused(page)
  expect(focus.input).toBe(true)
  expect(focus.tab).toContain('codex feat/explorer')
  await page.keyboard.type('ok')
  await expect
    .poll(() => page.evaluate(() => window.terminalInput?.join('')))
    .toContain('ok')
  expect(await box()).toBe(height)

  // Show brings the tab of the last action to the front, and the notice goes.
  await notice.getByRole('button', { name: 'Show' }).click()
  await expect(launched).toHaveAttribute('aria-selected', 'true')
  await expect(notice.getByRole('button', { name: 'Show' })).toHaveCount(0)
})

test('the file of an agent shows its line when the user opens its tab', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => window.agentActions!.open())
  const file = page.getByRole('tab', { name: 'status-bar.tsx', exact: true })
  await expect(file).toHaveAttribute('aria-selected', 'false')
  await file.click()
  const editor = page.getByRole('textbox', { name: 'status-bar.tsx' })
  await expect(editor).toBeFocused()
  // Line 14, column 7: the cursor is after `const `.
  await expect(
    page.locator('.cm-lineNumbers:visible .cm-activeLineGutter'),
  ).toHaveText('14')
  const column = await page.evaluate(() => {
    const selection = getSelection()
    const node = selection?.anchorNode
    const element = node instanceof Element ? node : node?.parentElement
    const line = element?.closest('.cm-line')
    if (!selection || !node || !line) return undefined
    const range = document.createRange()
    range.setStart(line, 0)
    range.setEnd(node, selection.anchorOffset)
    return range.toString().length + 1
  })
  expect(column).toBe(7)
})
