import { expect, test, type Page } from '@playwright/test'
import { hold, rowEdge } from './explorer-drag.js'
import { tabToControl } from './keyboard.js'
import { screenProblems } from './screen-checks.js'

/**
 * Waits until the open tooltip shows at full opacity. It fades in after it
 * appears, and the colors that axe checks are final only after the fade-in.
 */
async function tooltipShown(page: Page) {
  const tooltip = page.locator('[data-slot="tooltip-content"]')
  await tooltip.waitFor()
  await expect
    .poll(() =>
      tooltip.evaluate(
        (element) =>
          element.getAnimations().length === 0 &&
          getComputedStyle(element).opacity === '1',
      ),
    )
    .toBe(true)
}

/** The screen stories to capture, by Storybook id. */
const screens = [
  'screens-android--pair',
  'screens-android--computers',
  'screens-android--settings',
  'screens-android--computers-forget',
  'screens-android--computers-update',
  'screens-android--settings-licenses',
  'screens-android--computers-old-app',
  'screens-android--workspaces',
  'screens-android--files',
  'screens-android--open-copy',
  'screens-android--quick-open',
  'screens-android--quick-open-worktrees',
  'screens-android--search',
  'screens-android--changes',
  'screens-android--diff',
  'screens-android--markdown',
  'screens-android--editor',
  'screens-android--editor-more-options',
  'screens-android--editor-text-size',
  'screens-android--read-only',
  'screens-android--terminal',
  'screens-android--terminal-text-size',
  'screens-android--pair-landscape',
  'screens-android--computers-landscape',
  'screens-android--settings-landscape',
  'screens-android--computers-forget-landscape',
  'screens-android--computers-update-landscape',
  'screens-android--settings-licenses-landscape',
  'screens-android--workspaces-landscape',
  'screens-android--files-landscape',
  'screens-android--open-copy-landscape',
  'screens-android--quick-open-landscape',
  'screens-android--search-landscape',
  'screens-android--changes-landscape',
  'screens-android--diff-landscape',
  'screens-android--markdown-landscape',
  'screens-android--editor-landscape',
  'screens-android--editor-more-options-landscape',
  'screens-android--editor-text-size-landscape',
  'screens-android--read-only-landscape',
  'screens-android--terminal-landscape',
  'screens-android--terminal-text-size-landscape',
  'screens-workbench--app-start',
  'screens-workbench--zoomed-200',
  'screens-workbench--reflow-320',
  'screens-workbench--explorer',
  'screens-workbench--explorer-cut',
  'screens-workbench--explorer-selection',
  'screens-workbench--worktree-order',
  'screens-workbench--worktree-order-light',
  'screens-workbench--worktrees-hidden',
  'screens-workbench--worktrees-hidden-light',
  'screens-workbench--worktrees-revealed',
  'screens-workbench--worktrees-revealed-light',
  'screens-workbench--open-with-apps',
  'screens-workbench--open-with-windows',
  'screens-workbench--open-with-unavailable',
  'screens-workbench--remote-explorer',
  'screens-workbench--read-only-explorer',
  'screens-workbench--explorer-light',
  'screens-workbench--recent-workspaces',
  'screens-workbench--recent-workspaces-light',
  'screens-workbench--workspace-switch',
  'screens-workbench--workspace-switch-light',
  'screens-workbench--workspace-switch-menu',
  'screens-workbench--workspace-switch-reflow-320',
  'screens-workbench--workspace-switch-palette',
  'screens-workbench--workspaces-refreshing',
  'screens-workbench--workspaces-refreshing-light',
  'screens-workbench--workspace-switch-remote',
  'screens-workbench--workspace-switch-remote-light',
  'screens-workbench--workspace-switch-remote-reflow-320',
  'screens-workbench--workspace-switch-remote-folders',
  'screens-workbench--workspace-switch-remote-update',
  'screens-workbench--terminal',
  'screens-workbench--terminal-link-menu',
  'screens-workbench--terminal-link-target',
  'screens-workbench--terminal-outside-file',
  'screens-workbench--terminal-outside-file-light',
  'screens-workbench--agent-actions',
  'screens-workbench--agent-actions-light',
  'screens-workbench--agent-actions-reflow-320',
  'screens-workbench--terminal-light',
  'screens-workbench--terminal-earlier-engine',
  'screens-workbench--terminal-earlier-engine-light',
  'screens-workbench--terminal-paste-warning',
  'screens-workbench--long-tab-names',
  'screens-workbench--long-tab-names-light',
  'screens-workbench--long-tab-names-reflow-320',
  'screens-workbench--many-tabs',
  'screens-workbench--many-tabs-light',
  'screens-workbench--many-tabs-reflow-320',
  'screens-workbench--file-icons',
  'screens-workbench--file-icons-light',
  'screens-workbench--pinned-tabs',
  'screens-workbench--pinned-tabs-light',
  'screens-workbench--pinned-tabs-menu',
  'screens-workbench--pinned-tabs-reflow-320',
  'screens-workbench--split-file',
  'screens-workbench--split-file-light',
  'screens-workbench--file-drop',
  'screens-workbench--file-drop-light',
  'screens-workbench--file-drop-row',
  'screens-workbench--file-drop-copy',
  'screens-workbench--macos-dark',
  'screens-workbench--macos-light',
  'screens-workbench--macos-full-screen',
  'screens-workbench--macos-browser',
  'screens-workbench--windows-dark',
  'screens-workbench--linux-dark',
  'screens-workbench--first-run',
  'screens-workbench--root-error',
  'screens-workbench--root-error-reflow-320',
  'screens-workbench--new-project',
  'screens-workbench--new-project-light',
  'screens-workbench--new-project-error',
  'screens-workbench--new-project-error-reflow-320',
  'screens-workbench--settings-tab',
  'screens-workbench--settings-editor',
  'screens-workbench--settings-terminal',
  'screens-workbench--settings-tab-light',
  'screens-workbench--settings-layers',
  'screens-workbench--settings-reflow-320',
  'screens-workbench--settings-plugins',
  'screens-workbench--settings-plugins-light',
  'screens-workbench--settings-plugins-reflow-320',
  'screens-workbench--settings-plugins-custom-line',
  'screens-workbench--settings-plugins-custom-line-light',
  'screens-workbench--settings-plugins-custom-line-reflow-320',
  'screens-workbench--settings-harnesses',
  'screens-workbench--settings-harnesses-light',
  'screens-workbench--notice',
  'screens-workbench--notice-light',
  'screens-workbench--notice-reflow-320',
  'screens-workbench--notifications',
  'screens-workbench--notifications-light',
  'screens-workbench--notifications-reflow-320',
  'screens-workbench--notifications-cleared',
  'screens-workbench--reconnecting',
  'screens-workbench--file-notice',
  'screens-workbench--file-notice-light',
  'screens-workbench--file-notice-reflow-320',
  'screens-workbench--settings-harnesses-reflow-320',
  'screens-workbench--settings-launches',
  'screens-workbench--settings-launches-light',
  'screens-workbench--settings-launches-reflow-320',
  'screens-workbench--about',
  'screens-workbench--about-light',
  'screens-workbench--about-reflow-320',
  'screens-workbench--third-party-licenses',
  'screens-workbench--third-party-licenses-light',
  'screens-workbench--third-party-licenses-reflow-320',
  'screens-workbench--third-party-licenses-dev-build',
  'screens-workbench--close-terminal',
  'screens-workbench--close-terminal-light',
  'screens-workbench--close-terminal-reflow-320',
  'screens-workbench--close-terminal-light-reflow-320',
  'screens-workbench--close-file',
  'screens-workbench--close-file-light',
  'screens-workbench--close-file-reflow-320',
  'screens-workbench--close-file-light-reflow-320',
  'screens-workbench--close-files',
  'screens-workbench--close-files-light',
  'screens-workbench--close-files-reflow-320',
  'screens-workbench--close-files-light-reflow-320',
  'screens-workbench--settings-hotkeys',
  'screens-workbench--settings-hotkeys-reflow-320',
  'screens-workbench--command-palette',
  'screens-workbench--command-palette-light',
  'screens-workbench--keyboard-shortcuts',
  'screens-workbench--keyboard-shortcuts-light',
  'screens-workbench--keyboard-shortcuts-gestures',
  'screens-workbench--keyboard-shortcuts-reflow-320',
  'screens-workbench--agents',
  'screens-workbench--agents-light',
  'screens-workbench--agents-usage',
  'screens-workbench--agents-usage-details',
  'screens-workbench--agents-reflow-320',
  'screens-workbench--agents-remote',
  'screens-workbench--pager',
  'screens-workbench--pager-light',
  'screens-workbench--pager-room',
  'screens-workbench--pager-log',
  'screens-workbench--pager-message',
  'screens-workbench--pager-launch',
  'screens-workbench--pager-launch-reflow-320',
  'screens-workbench--pager-reflow-320',
  'screens-workbench--source-control',
  'screens-workbench--source-control-commit',
  'screens-workbench--source-control-review',
  'screens-workbench--source-control-partial',
  'screens-workbench--source-control-partial-reflow-320',
  'screens-workbench--line-history',
  'screens-workbench--pdf-reader',
  'screens-workbench--pdf-reader-reflow-320',
  'screens-workbench--drawer-reflow-320',
  'screens-workbench--quick-open',
  'screens-workbench--search',
  'screens-workbench--search-light',
  'screens-workbench--files-in-workspace',
  'screens-workbench--engines',
  'screens-workbench--engines-light',
  'screens-workbench--engines-update',
  'screens-workbench--engines-update-light',
  'screens-workbench--engines-update-reflow-320',
  'screens-workbench--engines-remove',
  'screens-workbench--engines-remove-light',
  'screens-workbench--engines-remove-reflow-320',
  'screens-workbench--engines-permissions',
  'screens-workbench--engines-permissions-light',
  'screens-workbench--engines-permissions-reflow-320',
  'screens-workbench--engines-address',
  'screens-workbench--engines-address-light',
  'screens-workbench--engines-address-reflow-320',
  'screens-workbench--engines-locked',
  'screens-workbench--engines-waiting',
  'screens-workbench--engines-pair',
  'screens-workbench--engines-receive-reflow-320',
  'screens-workbench--engines-error',
  'screens-workbench--engines-error-reflow-320',
  'screens-workbench--engines-sharing',
  'screens-workbench--engines-sharing-light',
  'screens-workbench--engines-sharing-reflow-320',
  'screens-editor--type-script-dark',
  'screens-editor--type-script-light',
  'screens-editor--markdown',
  'screens-editor--search-open',
  'screens-editor--search-replace',
  'screens-editor--search-light',
  'screens-editor--search-reflow-320',
  'screens-editor--read-only',
  'screens-editor--crlf',
  'screens-editor--reflow-320',
  'screens-editor--diff-wide-dark',
  'screens-editor--diff-wide-light',
  'screens-editor--diff-narrow',
  'screens-editor--diff-large',
  'screens-editor--harness',
  'screens-editor--diff-harness',
  'screens-editor--strict-harness',
  'screens-markdownpreview--document',
  'screens-markdownpreview--document-light',
  'screens-markdownpreview--remote-blocked',
  'screens-markdownpreview--remote-allowed',
  'screens-markdownpreview--missing-images',
  'screens-markdownpreview--missing-images-light',
  'screens-markdownpreview--missing-images-320',
  'screens-markdownpreview--raw-images',
  'screens-markdownpreview--raw-images-light',
  'screens-markdownpreview--raw-images-320',
  'screens-markdownpreview--diagrams',
  'screens-markdownpreview--diagrams-light',
  'screens-markdownpreview--diagrams-320',
  'screens-markdownpreview--formulas',
  'screens-markdownpreview--formulas-light',
  'screens-markdownpreview--formulas-320',
  'screens-markdownpreview--hostile',
  'screens-markdownpreview--reflow-320',
  'screens-markdownpreview--long-lines-320',
  'screens-markdownpreview--two-previews',
  'screens-mediaviewer--photo',
  'screens-mediaviewer--photo-light',
  'screens-mediaviewer--transparent',
  'screens-mediaviewer--transparent-light',
  'screens-mediaviewer--failed',
  'screens-mediaviewer--video',
  'screens-mediaviewer--audio',
  'screens-mediaviewer--reflow-320',
  'screens-details--dark',
  'screens-details--light',
  'screens-details--reflow-320',
  'foundations-tokens--dark',
  'foundations-tokens--light',
]

/** The viewport of a screen that needs a size other than the default 1440 by 900. */
const viewports: Record<string, { width: number; height: number }> = {
  'screens-android--pair': { width: 320, height: 640 },
  'screens-android--computers': { width: 390, height: 844 },
  'screens-android--settings': { width: 320, height: 640 },
  'screens-android--computers-forget': { width: 320, height: 640 },
  'screens-android--computers-update': { width: 320, height: 640 },
  'screens-android--settings-licenses': { width: 320, height: 640 },
  'screens-android--computers-old-app': { width: 320, height: 640 },
  'screens-android--workspaces': { width: 390, height: 844 },
  'screens-android--open-copy': { width: 390, height: 844 },
  'screens-android--open-copy-landscape': { width: 844, height: 390 },
  'screens-android--files': { width: 390, height: 844 },
  'screens-android--quick-open': { width: 390, height: 844 },
  'screens-android--quick-open-worktrees': { width: 390, height: 844 },
  'screens-android--search': { width: 390, height: 844 },
  'screens-android--changes': { width: 390, height: 844 },
  'screens-android--diff': { width: 390, height: 844 },
  'screens-android--markdown': { width: 390, height: 844 },
  'screens-android--editor': { width: 320, height: 640 },
  'screens-android--editor-more-options': { width: 320, height: 640 },
  'screens-android--editor-text-size': { width: 320, height: 640 },
  'screens-android--read-only': { width: 320, height: 640 },
  'screens-android--terminal': { width: 390, height: 844 },
  'screens-android--terminal-text-size': { width: 320, height: 640 },
  // The same screens on a phone on its side.
  'screens-android--pair-landscape': { width: 640, height: 320 },
  'screens-android--computers-landscape': { width: 844, height: 390 },
  'screens-android--settings-landscape': { width: 640, height: 320 },
  'screens-android--computers-forget-landscape': { width: 640, height: 320 },
  'screens-android--computers-update-landscape': { width: 640, height: 320 },
  'screens-android--settings-licenses-landscape': { width: 640, height: 320 },
  'screens-android--workspaces-landscape': { width: 844, height: 390 },
  'screens-android--files-landscape': { width: 844, height: 390 },
  'screens-android--quick-open-landscape': { width: 844, height: 390 },
  'screens-android--search-landscape': { width: 844, height: 390 },
  'screens-android--changes-landscape': { width: 844, height: 390 },
  'screens-android--diff-landscape': { width: 844, height: 390 },
  'screens-android--markdown-landscape': { width: 640, height: 320 },
  'screens-android--editor-landscape': { width: 640, height: 320 },
  'screens-android--editor-more-options-landscape': { width: 640, height: 320 },
  'screens-android--editor-text-size-landscape': { width: 640, height: 320 },
  'screens-android--read-only-landscape': { width: 640, height: 320 },
  'screens-android--terminal-landscape': { width: 844, height: 390 },
  'screens-android--terminal-text-size-landscape': { width: 640, height: 320 },
  'screens-workbench--zoomed-200': { width: 720, height: 450 },
  'screens-workbench--reflow-320': { width: 320, height: 256 },
  'screens-workbench--root-error-reflow-320': { width: 320, height: 256 },
  'screens-workbench--long-tab-names-reflow-320': { width: 320, height: 640 },
  'screens-workbench--many-tabs-reflow-320': { width: 320, height: 640 },
  'screens-workbench--notice-reflow-320': { width: 320, height: 256 },
  'screens-workbench--notifications-reflow-320': { width: 320, height: 256 },
  'screens-workbench--agent-actions-reflow-320': { width: 320, height: 256 },
  'screens-workbench--file-notice-reflow-320': { width: 320, height: 256 },
  'screens-editor--reflow-320': { width: 320, height: 256 },
  'screens-editor--search-reflow-320': { width: 320, height: 320 },
  'screens-workbench--settings-reflow-320': { width: 320, height: 560 },
  'screens-workbench--settings-plugins-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--settings-plugins-custom-line-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--settings-harnesses-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--settings-hotkeys-reflow-320': { width: 320, height: 640 },
  'screens-workbench--settings-launches-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--about-reflow-320': { width: 320, height: 640 },
  'screens-workbench--keyboard-shortcuts-reflow-320': {
    width: 320,
    height: 480,
  },
  'screens-workbench--third-party-licenses-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--close-terminal-reflow-320': { width: 320, height: 640 },
  'screens-workbench--close-terminal-light-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--close-file-reflow-320': { width: 320, height: 640 },
  'screens-workbench--close-file-light-reflow-320': { width: 320, height: 640 },
  'screens-workbench--close-files-reflow-320': { width: 320, height: 640 },
  'screens-workbench--close-files-light-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--engines-update-reflow-320': { width: 320, height: 640 },
  'screens-workbench--engines-remove-reflow-320': { width: 320, height: 560 },
  'screens-workbench--engines-permissions-reflow-320': {
    width: 320,
    height: 560,
  },
  'screens-workbench--engines-address-reflow-320': { width: 320, height: 560 },
  'screens-workbench--engines-receive-reflow-320': { width: 320, height: 640 },
  'screens-workbench--engines-error-reflow-320': { width: 320, height: 640 },
  'screens-workbench--engines-sharing-reflow-320': { width: 320, height: 640 },
  'screens-workbench--new-project-error-reflow-320': {
    width: 320,
    height: 256,
  },
  'screens-markdownpreview--reflow-320': { width: 320, height: 640 },
  'screens-markdownpreview--long-lines-320': { width: 320, height: 640 },
  'screens-markdownpreview--missing-images-320': { width: 320, height: 640 },
  'screens-markdownpreview--raw-images-320': { width: 320, height: 640 },
  'screens-markdownpreview--diagrams-320': { width: 320, height: 640 },
  'screens-markdownpreview--formulas-320': { width: 320, height: 640 },
  'screens-mediaviewer--reflow-320': { width: 320, height: 480 },
  'screens-details--reflow-320': { width: 320, height: 640 },
  'screens-workbench--agents-reflow-320': { width: 320, height: 640 },
  'screens-workbench--pager-reflow-320': { width: 320, height: 640 },
  'screens-workbench--pager-launch-reflow-320': { width: 320, height: 640 },
  'screens-workbench--source-control-partial-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--pdf-reader-reflow-320': { width: 320, height: 640 },
  'screens-workbench--drawer-reflow-320': { width: 320, height: 640 },
  'screens-workbench--pinned-tabs-reflow-320': { width: 320, height: 640 },
  'screens-workbench--workspace-switch-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--workspace-switch-remote-reflow-320': {
    width: 320,
    height: 640,
  },
}

for (const id of screens) {
  test(id, async ({ page }, testInfo) => {
    const viewport = viewports[id]
    if (viewport) await page.setViewportSize(viewport)
    // `a11y.manual` stops the automatic run of the Storybook a11y addon, which
    // would collide with the axe-core run below ("Axe is already running").
    await page.goto(
      `/iframe.html?id=${id}&viewMode=story&globals=a11y.manual:!true`,
    )
    await page.locator('#storybook-root > *').first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    if (id.startsWith('screens-android--')) {
      const ready = {
        // A landscape story waits for the text of the same screen.
        pair: 'Connect to a PC',
        computers: 'Your PCs',
        settings: 'Color theme',
        'computers-forget':
          'This also deletes 3 unsaved drafts that this device keeps for this PC.',
        'computers-update': 'Update available',
        'computers-old-app': 'Update this app',
        'settings-licenses': 'Third-party licenses',
        workspaces: 'Workspaces',
        files: 'README.md',
        'open-copy': 'Open copy',
        'quick-open': '한국어-안내.md',
        'quick-open-worktrees': '한국어-안내.md',
        search: '3 results in 2 files.',
        changes: 'old-guide.md',
        diff: 'const RETRY_DELAY_MS = 100',
        markdown: 'Atlas API',
        editor: 'job-queue.ts',
        'editor-more-options': 'Discard changes',
        'editor-text-size': '16px',
        'read-only': 'job-queue.ts',
        terminal: 'Ctrl+C',
        'terminal-text-size': '13px',
      }
      const screen = id.split('--')[1].replace(/-landscape$/, '')
      await page
        .getByText(ready[screen as keyof typeof ready], {
          exact: true,
        })
        .filter({ visible: true })
        .first()
        .waitFor()
      if (screen === 'editor' || screen === 'read-only') {
        await page.locator('.cm-line span[class]').first().waitFor()
        await expect(
          page.getByRole('textbox', { name: 'job-queue.ts' }),
        ).toHaveAttribute('aria-readonly', String(screen === 'read-only'))
      }
      if (screen === 'editor-text-size' || screen === 'editor-more-options')
        await page.locator('.cm-line span[class]').first().waitFor()
      if (screen === 'terminal' || screen === 'terminal-text-size')
        await page.locator('.xterm-screen').first().waitFor()
      if (screen === 'settings-licenses') {
        await page.getByRole('region', { name: 'License texts' }).waitFor()
        await page.evaluate(() =>
          Promise.allSettled(
            document.getAnimations().map((animation) => animation.finished),
          ),
        )
      }
      // The screen fits the window in portrait and in landscape: the page
      // does not scroll, each control outside a scroll area is in the window,
      // and the editor and the terminal keep three lines or more in view.
      expect(
        await page.evaluate(
          () => document.documentElement.scrollHeight - innerHeight,
        ),
      ).toBeLessThanOrEqual(0)
      expect(
        await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '#storybook-root :is(button, input, select, textarea)',
            ),
          ]
            .filter((control) => {
              if (
                control.getClientRects().length === 0 ||
                control.matches('.xterm-helper-textarea')
              )
                return false
              for (
                let box = control.parentElement;
                box;
                box = box.parentElement
              )
                if (
                  /auto|scroll/.test(getComputedStyle(box).overflowY) &&
                  box.scrollHeight > box.clientHeight
                )
                  return false
              const { top, bottom, left, right } =
                control.getBoundingClientRect()
              return (
                top < 0 ||
                left < 0 ||
                bottom > innerHeight ||
                right > innerWidth
              )
            })
            .map(
              (control) =>
                control.getAttribute('aria-label') ??
                control.textContent?.trim(),
            ),
        ),
      ).toEqual([])
      const area = {
        editor: '.cm-scroller',
        'read-only': '.cm-scroller',
        diff: '.cm-scroller',
        terminal: '.xterm-screen',
      }[screen]
      if (area)
        expect(
          await page
            .locator(area)
            .first()
            .evaluate((element) => element.getBoundingClientRect().height),
        ).toBeGreaterThanOrEqual(72)
    }
    // A terminal opens after its font loads, so wait for its screen.
    if (id.startsWith('screens-workbench--terminal')) {
      await page
        .locator('.xterm-screen')
        .locator('visible=true')
        .first()
        .waitFor()
    }
    if (id === 'screens-workbench--terminal-link-target') {
      await page
        .locator('.xterm-rows > div')
        .filter({ visible: true, hasText: 'https://good.example' })
        .hover({ force: true, position: { x: 12, y: 6 } })
      await expect(
        page.getByRole('region', { name: 'Link address' }),
      ).toHaveText('https://xn--bcher-kva.example/a%20b?part=1#top')
    }
    if (id === 'screens-workbench--terminal-link-menu') {
      const file = page
        .locator('.xterm-rows > div')
        .filter({ visible: true, hasText: 'editor-area.tsx:3:5' })
      const position = { x: 12, y: 6 }
      await file.hover({ force: true, position })
      await page.locator('.xterm-screen.xterm-cursor-pointer').waitFor()
      await file.click({ force: true, position, button: 'right' })
      await expect(
        page.getByRole('menuitem', { name: 'Open with…' }),
      ).toBeEnabled()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--terminal-outside-file')) {
      const hosts = page
        .locator('.xterm-rows > div')
        .filter({ visible: true, hasText: 'hosts' })
      const position = { x: 12, y: 6 }
      await hosts.hover({ force: true, position })
      await page.locator('.xterm-screen.xterm-cursor-pointer').waitFor()
      await hosts.click({ force: true, position, modifiers: ['Control'] })
      await page
        .getByRole('dialog', { name: 'Open a file outside the workspace?' })
        .waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id === 'screens-workbench--terminal-paste-warning') {
      await page.getByRole('textbox', { name: 'Terminal input' }).focus()
      await page.evaluate(() => {
        const data = new DataTransfer()
        data.setData(
          'text/plain',
          'git fetch origin\ngit reset --hard origin/main\n',
        )
        document.activeElement!.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      await page
        .getByRole('dialog', { name: 'Paste more than one line?' })
        .waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }

    // The tab screens wait for the editor of their selected tab.
    // The long titles show the tooltip of the selected tab.
    if (id.startsWith('screens-workbench--long-tab-names')) {
      await page.locator('.cm-line span[class]').first().waitFor()
      await page
        .getByRole('tab', { name: 'workspace-tab-restoration.ts', exact: true })
        .locator('[data-slot="tooltip-trigger"]')
        .hover()
      await tooltipShown(page)
    }
    if (
      id.startsWith('screens-workbench--many-tabs') ||
      id.startsWith('screens-workbench--file-icons')
    )
      await page.locator('.cm-content').first().waitFor()
    // An agent opens a file and starts a terminal behind the active one.
    if (id.startsWith('screens-workbench--agent-actions')) {
      await page.locator('.xterm-screen').locator('visible=true').waitFor()
      await page.evaluate(() => {
        window.agentActions!.open()
        window.agentActions!.launch()
      })
      await page
        .locator('[data-slot="status-notice"]')
        .getByRole('button', { name: 'Show' })
        .waitFor()
      await page.getByRole('tab', { name: 'claude', exact: true }).waitFor()
    }
    // A notice waits for its actions and the tabs of its workspace.
    if (id.startsWith('screens-workbench--notice')) {
      await page
        .locator('[data-slot="status-notice"]')
        .getByRole('button', { name: 'Retry' })
        .waitFor()
      await page.getByRole('tab', { name: 'README.md', exact: true }).waitFor()
    }

    if (id.startsWith('screens-workbench--notifications')) {
      await page.getByRole('tab', { name: 'README.md', exact: true }).waitFor()
      await page
        .getByRole('button', { name: 'Notifications, 2 unseen errors' })
        .click()
      await page.getByRole('list', { name: 'Recent notices' }).waitFor()
      if (id === 'screens-workbench--notifications-cleared') {
        await page
          .getByRole('button', { name: 'Clear all', exact: true })
          .click()
        await expect(page.getByText('No notifications yet.')).toBeFocused()
      }
    }

    if (id === 'screens-workbench--reconnecting') {
      await page
        .locator('[data-slot="status-notice"]')
        .getByRole('button', { name: 'Reconnecting…' })
        .waitFor()
      await page.getByRole('tab', { name: 'README.md', exact: true }).waitFor()
    }

    // A file notice: an edit, and a change of another program on the disk.
    if (id.startsWith('screens-workbench--file-notice')) {
      const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
      // In a narrow window the Explorer is in the drawer.
      if (id.endsWith('-320')) {
        await page.getByRole('tab', { name: 'Explorer' }).click()
      }
      await row.focus()
      await page.keyboard.press('Meta+ArrowDown')
      const editor = page.getByRole('textbox', { name: 'scratch.md' })
      await expect(editor).toContainText('# Job queue')
      // Escape closes the drawer, so the editor takes the keys.
      if (id.endsWith('-320')) await page.keyboard.press('Escape')
      await editor.click()
      await editor.press('Control+End')
      await page.keyboard.type('Edit.')
      await page.evaluate(() =>
        window.sampleFiles!.change('scratch.md', 'Newer.\n'),
      )
      await page
        .locator('[data-slot="status-notice"]')
        .getByRole('button', { name: 'Use disk version' })
        .waitFor()
    }

    // The editor highlights a file after its language loads, and opens the
    // search panel on `mod+F`.
    if (id.startsWith('screens-editor--')) {
      await page.locator('.cm-content').first().waitFor()
      if (!id.includes('crlf'))
        await page.locator('.cm-line span[class]').first().waitFor()
      if (id.startsWith('screens-editor--search')) {
        await page.locator('.cm-content').click()
        // The editor takes its modifier from the user agent.
        const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent))
        await page.keyboard.press(mac ? 'Meta+f' : 'Control+f')
        await page.keyboard.type('job')
        if (id.includes('replace') || id.includes('reflow')) {
          await page.getByRole('button', { name: 'Show replace' }).click()
          await page.getByRole('textbox', { name: 'Replace' }).fill('task')
        }
        // Turn on a toggle, to show its pressed state.
        await page.getByRole('button', { name: 'Match case' }).click()
        // A tooltip that fades out still belongs to the axe scope.
        await page.mouse.move(0, 0)
        await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(
          0,
        )
      }
      // A large diff with changes far apart makes a small chunk of each
      // change, and the unified column draws only a few lines: one chunk of
      // the whole range would draw its 9,801 removed lines, also out of
      // sight (docs/conventions/design.md, "Editor", rule 5).
      if (id === 'screens-editor--diff-large') {
        await page.locator('.cm-changedLine').first().waitFor()
        const drawn = await page.evaluate(() => ({
          lines: document.querySelectorAll('.cm-line').length,
          removed: document.querySelectorAll(
            '.cm-deletedChunk > .cm-deletedLine',
          ).length,
        }))
        expect(drawn.removed).toBeGreaterThan(0)
        expect(drawn.removed).toBeLessThanOrEqual(141)
        expect(drawn.lines + drawn.removed).toBeLessThan(600)
      }
    }

    // The viewers show their images and media after they load.
    if (id.startsWith('screens-markdownpreview--')) {
      // An image under the fold is lazy and does not load: skip it.
      await page.waitForFunction(() =>
        [...document.images].every(
          (image) =>
            image.complete ||
            image.getBoundingClientRect().top > window.innerHeight,
        ),
      )
    }
    if (id.startsWith('screens-mediaviewer--')) {
      if (id.endsWith('--failed'))
        await page.getByRole('button', { name: 'File error' }).waitFor()
      else
        await page.waitForFunction(
          () =>
            [
              ...document.querySelectorAll<HTMLMediaElement>('video, audio'),
            ].every((media) => media.readyState >= 1) &&
            [...document.images].every((image) => image.complete),
        )
    }

    // The error screens show the message of the engine in its tooltip.
    if (id.startsWith('screens-workbench--root-error')) {
      // The tooltip opens on a keyboard focus.
      await page.getByRole('button', { name: 'Engine error' }).focus()
      await tabToControl(page, true)
      await tabToControl(page)
      await tooltipShown(page)
    }

    // The New project screens show the dialog with a name, and the error
    // screens the message of the refusal in its tooltip.
    if (id.startsWith('screens-workbench--new-project')) {
      await page.getByRole('button', { name: 'New project…' }).click()
      await page.getByRole('textbox', { name: 'Name' }).fill('atlas-api')
      if (id.includes('error')) {
        await page.keyboard.press('Enter')
        await page.getByRole('button', { name: 'Name error' }).focus()
        await tabToControl(page, true)
        await tabToControl(page)
        await tooltipShown(page)
      }
      // The dialog fades in, and the Create button fades to its enabled
      // state. An animation that stops early does not end the wait.
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }

    if (id.startsWith('screens-workbench--settings-')) {
      await page.getByRole('button', { name: 'Settings' }).click()
      await page.getByRole('heading', { name: 'Settings' }).waitFor()
      if (id.includes('settings-plugins')) {
        if (viewport) {
          await page.getByRole('button', { name: /Settings category/ }).click()
          await page.getByRole('option', { name: 'Plugins' }).click()
        } else
          await page
            .getByRole('button', { name: 'Plugins', exact: true })
            .click()
        const statusLine = page.getByRole('button', {
          name: id.includes('custom-line')
            ? 'Copy prompt'
            : 'Enable status line',
        })
        await statusLine.waitFor()
        // The capture of the custom status line shows its prompt.
        if (id.includes('custom-line'))
          await statusLine.scrollIntoViewIfNeeded()
      }
      if (id.includes('settings-harnesses')) {
        if (viewport) {
          await page.getByRole('button', { name: /Settings category/ }).click()
          await page.getByRole('option', { name: 'Agents' }).click()
        } else {
          await page
            .getByRole('button', { name: 'Agents', exact: true })
            .click()
        }
        await page.getByPlaceholder('/Users/dev/.local/bin/codex').waitFor()
      }
      if (id.includes('settings-launches')) {
        if (viewport) {
          await page.getByRole('button', { name: /Settings category/ }).click()
          await page.getByRole('option', { name: 'Agents' }).click()
        } else {
          await page
            .getByRole('button', { name: 'Agents', exact: true })
            .click()
        }
        // The engine refuses Claude Code with models, and the refusal shows
        // at the models of Claude Code, with its message on keyboard focus.
        const claude = page.getByRole('region', { name: 'Claude Code' })
        await claude.getByRole('button', { name: 'Add model…' }).click()
        await page.getByRole('option', { name: /^Opus \(opus\)/ }).click()
        await claude.getByRole('switch', { name: 'Claude Code' }).click()
        const problem = claude.getByRole('button', { name: 'Models error' })
        await problem.scrollIntoViewIfNeeded()
        await problem.focus()
        await tabToControl(page, true)
        await tabToControl(page)
        await tooltipShown(page)
      }
      if (id.includes('settings-hotkeys')) {
        if (viewport) {
          await page.getByRole('button', { name: /Settings category/ }).click()
          await page.getByRole('option', { name: 'Hotkeys' }).click()
          const hotkey = page.getByRole('textbox', {
            name: 'Hotkey for Change language mode',
          })
          await hotkey.press('Control+Alt+Shift+k')
          await expect(hotkey).toHaveValue('Ctrl+Alt+Shift+K')
          expect(
            await hotkey.evaluate(
              (field) => field.scrollWidth - field.clientWidth,
            ),
          ).toBeLessThanOrEqual(1)
        } else {
          await page.getByRole('button', { name: 'Hotkeys' }).click()
        }
        await page.getByRole('table', { name: 'Hotkeys' }).waitFor()
      }
      if (id.endsWith('settings-editor') || id.endsWith('settings-terminal')) {
        await page
          .getByRole('navigation', { name: 'Settings categories' })
          .getByRole('button', {
            name: id.endsWith('settings-editor') ? 'Editor' : 'Terminal',
          })
          .click()
      }
      if (id.endsWith('settings-layers')) {
        await page
          .getByRole('navigation', { name: 'Settings categories' })
          .getByRole('button', { name: 'Terminal' })
          .click()
        await page.getByText('Workspace and project profiles').click()
      }
    }
    if (
      id.startsWith('screens-workbench--about') ||
      id.startsWith('screens-workbench--third-party-licenses')
    ) {
      await page.locator('body').press('F1')
      await page.getByRole('combobox', { name: 'Command' }).fill('About')
      await page.keyboard.press('Enter')
      const about = page.getByRole('dialog', { name: 'About vvorkflow' })
      await about.waitFor()
      if (id.startsWith('screens-workbench--third-party-licenses')) {
        await about
          .getByRole('button', { name: 'Third-party licenses' })
          .click()
        await page
          .getByRole('dialog', { name: 'Third-party licenses' })
          .waitFor()
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--keyboard-shortcuts')) {
      await page.locator('body').press('F1')
      await page
        .getByRole('combobox', { name: 'Command' })
        .fill('Keyboard shortcuts')
      await page.keyboard.press('Enter')
      const filter = page.getByRole('textbox', { name: 'Filter shortcuts' })
      await expect(filter).toBeFocused()
      if (id.endsWith('-gestures')) await filter.fill('pointer')
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--command-palette')) {
      await page.locator('body').press('F1')
      await page.getByRole('combobox', { name: 'Command' }).fill('show')
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--pager')) {
      await page.getByRole('tab', { name: 'Pager' }).click()
      await page
        .getByRole('textbox', { name: 'Filter agents by name' })
        .waitFor()
      if (id.startsWith('screens-workbench--pager-launch')) {
        await page
          .getByRole('region', { name: 'Agents' })
          .getByRole('button', { name: /Ended/ })
          .click()
        await page.getByRole('textbox', { name: 'First prompt' }).waitFor()
      } else if (id.endsWith('-room') || id.endsWith('-reflow-320')) {
        await page.getByRole('button', { name: 'win-tests details' }).click()
        await page.getByRole('dialog', { name: 'win-tests' }).waitFor()
      }
      if (id.endsWith('-message')) {
        await page
          .getByRole('region', { name: 'Agents' })
          .getByRole('button', { name: /^Codex/ })
          .click()
        await page.getByText(/All 18 checks/).waitFor()
      }
      if (id.endsWith('-log')) {
        await page.getByRole('button', { name: 'win-tests 2 members' }).click()
        await page
          .getByRole('combobox', { name: 'Room member' })
          .selectOption({ label: 'Codex 843de0c5' })
        await page.getByText(/All 18 checks/).waitFor()
      }
      await page.mouse.move(0, 0)
      await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--agents')) {
      await page.getByRole('tab', { name: 'Agents' }).click()
      const codex = page.getByRole('button', { name: /^Codex Updated/ })
      await codex.waitFor()
      if (id.endsWith('-usage-details') || id.endsWith('-reflow-320')) {
        await codex.click()
        await page.getByRole('dialog', { name: 'Codex usage' }).waitFor()
        await page.evaluate(() =>
          Promise.allSettled(
            document.getAnimations().map((animation) => animation.finished),
          ),
        )
      }
    }
    if (id.startsWith('screens-workbench--file-drop')) {
      const onRow = id.endsWith('-row') || id.endsWith('-copy')
      const target = onRow
        ? page.getByRole('treeitem', { name: /^apps\b/ })
        : page.getByRole('main', { name: 'Editor' })
      const box = (await target.boundingBox())!
      await page.evaluate(
        ({ x, y, paths, drop }) => {
          const drag = (
            window as unknown as { dragFiles: (drag: object) => void }
          ).dragFiles
          drag({ type: 'enter', paths, x, y })
          if (drop) drag({ type: 'drop', paths, x, y })
        },
        {
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          paths: onRow
            ? ['/home/kim/notes.txt']
            : ['~/code/vvorkflow.terminal-tabs/README.md'],
          drop: id.endsWith('-copy'),
        },
      )
      if (id.endsWith('-copy'))
        await page
          .getByRole('dialog', { name: 'Copy 1 item into apps?' })
          .waitFor()
      else
        await page
          .getByText(onRow ? 'Copy into apps' : 'Open files or a folder', {
            exact: true,
          })
          .waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--pinned-tabs')) {
      await page.getByRole('tab', { name: 'README.md, pinned' }).waitFor()
      if (id.endsWith('-menu')) {
        await page
          .getByRole('tab', { name: 'package.json', exact: true })
          .click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Copy path' }).waitFor()
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--split-file')) {
      await expect(
        page.getByRole('textbox', { name: 'scratch.md' }),
      ).toHaveCount(2)
      for (const editor of await page
        .getByRole('textbox', { name: 'scratch.md' })
        .all())
        await expect(editor).toContainText('# Job queue')
    }
    // The view keeps the previous rows while the story holds the new answer.
    if (id.startsWith('screens-workbench--workspaces-refreshing')) {
      await page.getByRole('tab', { name: 'Workspaces' }).click()
      await page
        .getByRole('listbox', { name: 'Local engine' })
        .getByRole('option', { name: /^atlas-api/ })
        .waitFor()
    }
    if (id.startsWith('screens-workbench--workspace-switch-remote')) {
      await page.getByRole('tab', { name: 'Workspaces' }).click()
      const local = page.getByRole('listbox', { name: 'Local engine' })
      await expect(local.getByRole('option')).toHaveCount(4)
      await expect(
        local.getByRole('option', { name: /^atlas-api/ }),
      ).toBeVisible()
      if (id.endsWith('-folders')) {
        await page
          .getByRole('button', { name: 'Open folder on Build box' })
          .click()
        await page.getByRole('option', { name: /^deploy/ }).waitFor()
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    } else if (id.startsWith('screens-workbench--workspace-switch')) {
      if (id.endsWith('-palette')) {
        await page
          .locator('footer[aria-label="Status"]')
          .getByRole('button', { name: /^vvorkflow/ })
          .click()
        await page.getByRole('option', { name: /^atlas-api/ }).waitFor()
      } else {
        await page.getByRole('tab', { name: 'Workspaces' }).click()
        const row = page
          .getByRole('listbox', { name: 'Local engine' })
          .getByRole('option', { name: /^atlas-api/ })
        await row.waitFor()
        if (id.endsWith('-menu')) {
          await row.click({ button: 'right' })
          await page
            .getByRole('menuitem', { name: /^Remove from recent/ })
            .waitFor()
        }
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--open-with-')) {
      await page
        .getByRole('treeitem', { name: /^scratch\.md/ })
        .click({ button: 'right' })
      if (id.endsWith('-apps')) {
        await page.getByRole('menuitem', { name: 'Open with' }).hover()
        await page.getByRole('menuitem', { name: 'TextEdit' }).waitFor()
      } else {
        await page
          .getByRole('menuitem', {
            name: id.endsWith('-windows') ? 'Open with…' : /portal unavailable/,
          })
          .waitFor()
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id === 'screens-workbench--explorer-cut') {
      const file = page.getByRole('treeitem', { name: /^scratch\.md/ })
      await file.press('Meta+x')
      await expect(file).toHaveAccessibleName(/, cut/)
    }
    if (id === 'screens-workbench--explorer-selection') {
      const first = page.getByRole('treeitem', { name: /^terminal-tab\.tsx/ })
      await first.press('Space')
      await first.press('Shift+ArrowDown')
      await page.keyboard.press('Shift+ArrowDown')
      await expect(page.getByRole('treeitem', { selected: true })).toHaveCount(
        3,
      )
    }
    if (id === 'screens-workbench--source-control') {
      await page
        .getByRole('treeitem', { name: /^scratch\.md/ })
        .press('Meta+ArrowDown')
      await page.locator('.cm-line-blame').waitFor()
      await page.getByRole('tab', { name: 'Source Control' }).click()
      await page.getByRole('button', { name: 'Stage scratch.md' }).waitFor()
    }
    if (id === 'screens-workbench--source-control-commit') {
      await page.getByRole('tab', { name: 'Source Control' }).click()
      await page.getByRole('button', { name: /Add the job queue/ }).click()
      await page
        .getByRole('dialog', { name: 'Commit details' })
        .getByRole('button', { name: /Compare scratch/ })
        .waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--source-control-review')) {
      await page.getByRole('tab', { name: 'Source Control' }).click()
      await page
        .getByRole('button', { name: 'Working diff scratch.md', exact: true })
        .click()
      await page.locator('[data-diff-host]:visible .cm-line').first().waitFor()
    }
    if (id.startsWith('screens-workbench--source-control-partial')) {
      // In a narrow window the side bar is a drawer, which the open closes.
      await page.getByRole('tab', { name: 'Source Control' }).click()
      await page
        .getByRole('button', { name: 'Working diff scratch.md', exact: true })
        .click()
      await page
        .getByRole('button', { name: 'Select lines', exact: true })
        .click()
      await page.getByRole('checkbox', { name: /Select hunk/ }).waitFor()
    }
    if (id === 'screens-workbench--line-history') {
      await page
        .getByRole('treeitem', { name: /^scratch\.md/ })
        .press('Meta+ArrowDown')
      await page.locator('.cm-line-blame').click()
      await page
        .getByRole('dialog', { name: 'scratch.md' })
        .getByText('Line history')
        .waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--pdf-reader')) {
      // Quick Open, which a narrow window has with no drawer.
      await page.getByRole('tab', { name: 'Explorer' }).press('Meta+p')
      const name = page.getByRole('combobox', { name: 'File name or path' })
      await name.fill('report.pdf')
      await page.getByRole('option', { name: /^report\.pdf/ }).waitFor()
      await name.press('Enter')
      await expect(
        page
          .getByRole('region', { name: 'Document preview' })
          .locator('canvas'),
      ).toHaveAttribute('aria-label', 'Page 1')
    }
    if (id === 'screens-workbench--drawer-reflow-320') {
      await page.getByRole('tab', { name: 'Explorer' }).click()
      await page.getByRole('tabpanel', { name: 'Explorer' }).waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id === 'screens-workbench--quick-open') {
      await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Meta+p')
      await page.getByRole('combobox', { name: 'File name or path' }).fill('md')
      await page.getByRole('option').first().waitFor()
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }
    if (id.startsWith('screens-workbench--search')) {
      await page.getByRole('tab', { name: 'Search' }).click()
      const field = page.getByRole('searchbox', { name: 'Search text' })
      await page.getByRole('button', { name: 'Filters', exact: true }).click()
      await field.fill('retry')
      await field.press('Enter')
      await page.getByRole('tree', { name: 'Results' }).waitFor()
    }
    if (id.startsWith('screens-workbench--engines')) {
      // The engine item of the status bar reveals the Workspaces view, so
      // the command opens Engine in Settings.
      await page.getByRole('tab', { name: 'Explorer' }).focus()
      await page.keyboard.press('F1')
      await page
        .getByRole('combobox', { name: 'Command' })
        .fill('Engine settings')
      await page.getByRole('option', { name: /^Engine settings/ }).waitFor()
      await page.keyboard.press('Enter')
      if (id.includes('engines-update')) {
        await page
          .getByRole('tabpanel', { name: 'Settings', exact: true })
          .getByRole('button', { name: 'Server update available', exact: true })
          .click()
        await page
          .getByRole('dialog', { name: 'Server update available' })
          .waitFor()
        await page.mouse.move(0, 0)
      }
      if (id.endsWith('-waiting')) {
        await page.getByText(/retrying automatically/i).waitFor()
      } else {
        await page
          .getByRole('listitem')
          .filter({ hasText: 'Build box' })
          .waitFor()
      }
      if (id.includes('engines-remove')) {
        await page.getByRole('button', { name: 'Remove Build box' }).click()
        await page.getByRole('dialog', { name: 'Remove Build box?' }).waitFor()
      }
      if (id.includes('engines-address')) {
        await page.getByRole('button', { name: 'Edit address' }).click()
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('combobox').selectOption('')
        await dialog.getByRole('textbox').fill('100.64.0.7:7890')
      }
      if (id.includes('engines-permissions')) {
        await page
          .getByRole('listitem')
          .filter({ hasText: 'Studio' })
          .getByRole('button', { name: 'Manage permissions' })
          .click()
        await page
          .getByRole('dialog')
          .getByText(/SHA-256/)
          .waitFor()
      }
      if (id.endsWith('-pair')) {
        await page.getByRole('button', { name: 'Pair a device' }).click()
        await page.getByLabel('Name', { exact: true }).fill('Build lab')
        await page
          .getByLabel('Address', { exact: true })
          .fill('100.64.0.8:7879')
      }
      if (id.includes('engines-sharing')) {
        await page.getByRole('button', { name: 'Manage…' }).click()
        await page
          .getByRole('dialog', { name: 'Shared workspaces' })
          .getByRole('listitem')
          .first()
          .waitFor()
      }
      if (id.includes('engines-receive')) {
        await page.getByRole('button', { name: 'Allow pairing' }).click()
        await page.getByText('8501 1934').waitFor()
      }
      if (id.includes('error')) {
        await page.getByRole('button', { name: 'Advanced' }).click()
        await page.getByRole('button', { name: 'Local forward' }).click()
        await page.getByRole('textbox', { name: 'Name' }).fill('Lab')
        await page
          .getByRole('textbox', { name: 'Address' })
          .fill('invalid.example:7878')
        await page
          .getByLabel('Token')
          .fill('0123456789abcdefghijklmnopqrstuvwxyz')
        await page.getByRole('button', { name: 'Add' }).click()
        await page
          .getByRole('group', { name: 'Engine connections' })
          .getByRole('alert')
          .waitFor()
      }
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }

    // The details screens show the popover of a room.
    if (id.startsWith('screens-details--')) {
      await page.getByRole('button', { name: 'win-tests details' }).click()
      await page.getByRole('dialog', { name: 'win-tests' }).waitFor()
      await page.mouse.move(0, 0)
      await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
      await page.evaluate(() =>
        Promise.allSettled(
          document.getAnimations().map((animation) => animation.finished),
        ),
      )
    }

    if (id.startsWith('screens-workbench--close-')) {
      const terminal = id.startsWith('screens-workbench--close-terminal')
      const dialog = page.getByRole('dialog', {
        name: terminal ? /^End the terminal / : /^Save the changes to /,
      })
      if (id.startsWith('screens-workbench--close-files')) {
        await expect(dialog.getByRole('listitem')).toHaveText([
          /^.{200}\.ts$/,
          'README.md',
        ])
      }
      const buttons = dialog.getByRole('button')
      await expect(buttons).toHaveText(
        terminal
          ? ['Cancel', 'End terminal']
          : ['Cancel', 'Do not save', 'Save'],
      )
      await expect(buttons.first()).toBeFocused()
      const layout = await dialog.evaluate((popup) => {
        const box = popup.getBoundingClientRect()
        const inside = (rect: DOMRect) =>
          rect.left >= box.left &&
          rect.right <= box.right &&
          rect.top >= box.top &&
          rect.bottom <= box.bottom
        // Measure the text itself, since the heading can extend past the popup.
        const title = popup.querySelector(
          '[data-slot="dialog-title"]',
        )!.firstChild!
        const word = document.createRange()
        word.setStart(title, 0)
        word.setEnd(title, title.textContent!.indexOf(' '))
        return {
          overflow: popup.scrollWidth - popup.clientWidth,
          scrollLeft: popup.scrollLeft,
          firstWord: inside(word.getBoundingClientRect()),
          description: inside(
            popup
              .querySelector('[data-slot="dialog-description"]')!
              .getBoundingClientRect(),
          ),
          buttons: Array.from(popup.querySelectorAll('button')).every(
            (button) => inside(button.getBoundingClientRect()),
          ),
        }
      })
      expect(layout).toEqual({
        overflow: 0,
        scrollLeft: 0,
        firstWord: true,
        description: true,
        buttons: true,
      })
    }

    if (id.startsWith('screens-workbench--worktree-order'))
      await page.getByTitle(/^Hide from Explorer · feat\/terminal-tabs/).hover()
    if (id.startsWith('screens-workbench--worktrees-hidden'))
      await page.getByTitle(/^Show hidden worktrees/).waitFor()
    if (id.startsWith('screens-workbench--worktrees-revealed'))
      await page
        .getByTitle(/^Show in Explorer/)
        .first()
        .waitFor()

    // WCAG 2.2 Level A and AA, the target sizes, and no horizontal scroll.
    expect(await screenProblems(page)).toEqual({
      violations: [],
      smallTargets: [],
      overflowing: [],
    })

    // The Explorer screens show one row in its hover state.
    if (id.startsWith('screens-workbench--explorer')) {
      await page.getByRole('treeitem', { name: /^scratch\.md/ }).hover()
    }

    // A foundation sheet is taller than the viewport, so take the full page.
    await page.screenshot({
      path: `screens/${testInfo.project.name}/${id}.png`,
      fullPage: id.startsWith('foundations-'),
    })

    if (id.startsWith('screens-workbench--worktree-order')) {
      // Use a real pointer so the captured edge comes from the same
      // hit test as the reorder. Escape leaves the original order intact.
      const row = (name: RegExp) => page.getByRole('treeitem', { name })
      await hold(page, row(/^feat\/explorer/), row(/^feat\/terminal-tabs/), {
        at: rowEdge('before'),
      })
      await expect(page.locator('html')).toHaveAttribute(
        'data-explorer-drag',
        'move',
      )
      await expect(page.getByText('Move before', { exact: true })).toBeVisible()
      await page.screenshot({
        path: `screens/${testInfo.project.name}/${id.replace('worktree-order', 'worktree-drag')}.png`,
      })
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(page.locator('html[data-explorer-drag]')).toHaveCount(0)
    }

    if (id === 'screens-workbench--close-terminal') {
      // A nested scroller can have a large min-content width even when the
      // popup wraps words. Only the child should scroll in that case.
      const widths = await page.getByRole('dialog').evaluate((popup) => {
        const title = popup.querySelector<HTMLElement>(
          '[data-slot="dialog-title"]',
        )!
        title.style.whiteSpace = 'nowrap'
        title.style.overflowX = 'auto'
        return {
          childScrolls: title.scrollWidth > title.clientWidth,
          popupOverflow: popup.scrollWidth - popup.clientWidth,
        }
      })
      expect(widths).toEqual({ childScrolls: true, popupOverflow: 0 })
    }

    if (id.startsWith('screens-workbench--macos-')) {
      const mark = page.locator(
        '[data-region="activity-bar"] > [data-tauri-drag-region] > svg',
      )
      const sideMark = page.locator(
        '[data-region="side-bar"] > [data-tauri-drag-region] > svg',
      )
      if (id.endsWith('-full-screen') || id.endsWith('-browser')) {
        await expect(mark).toBeVisible()
        await expect(sideMark).toHaveCount(0)
        const explorer = page.getByRole('tab', { name: 'Explorer' })
        const center = (element: SVGElement) => {
          const { x, width } = element.getBoundingClientRect()
          return x + width / 2
        }
        const x = await explorer.locator('svg').evaluate(center)
        expect(Math.abs((await mark.evaluate(center)) - x)).toBeLessThan(1)
        await explorer.click()
        await expect(explorer).toHaveAttribute('aria-expanded', 'false')
        await expect(mark).toBeVisible()
      } else {
        await expect(mark).toHaveCount(0)
        await expect(sideMark).toBeVisible()
      }
    }
  })
}
