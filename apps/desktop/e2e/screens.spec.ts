import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { tabToControl } from './keyboard.js'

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
  'screens-android--computers-forget',
  'screens-android--workspaces',
  'screens-android--files',
  'screens-android--editor',
  'screens-android--read-only',
  'screens-android--terminal',
  'screens-workbench--app-start',
  'screens-workbench--zoomed-200',
  'screens-workbench--reflow-320',
  'screens-workbench--explorer',
  'screens-workbench--remote-explorer',
  'screens-workbench--explorer-light',
  'screens-workbench--recent-workspaces',
  'screens-workbench--recent-workspaces-light',
  'screens-workbench--terminal',
  'screens-workbench--terminal-light',
  'screens-workbench--long-tab-names',
  'screens-workbench--long-tab-names-light',
  'screens-workbench--long-tab-names-reflow-320',
  'screens-workbench--many-tabs',
  'screens-workbench--many-tabs-light',
  'screens-workbench--many-tabs-reflow-320',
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
  'screens-workbench--settings-tab-light',
  'screens-workbench--settings-layers',
  'screens-workbench--settings-reflow-320',
  'screens-workbench--settings-plugins',
  'screens-workbench--settings-plugins-light',
  'screens-workbench--settings-plugins-reflow-320',
  'screens-workbench--settings-harnesses',
  'screens-workbench--settings-harnesses-light',
  'screens-workbench--notice',
  'screens-workbench--notice-light',
  'screens-workbench--notice-reflow-320',
  'screens-workbench--file-notice',
  'screens-workbench--file-notice-light',
  'screens-workbench--file-notice-reflow-320',
  'screens-workbench--settings-harnesses-reflow-320',
  'screens-workbench--settings-hotkeys',
  'screens-workbench--settings-hotkeys-reflow-320',
  'screens-workbench--command-palette',
  'screens-workbench--command-palette-light',
  'screens-workbench--agents',
  'screens-workbench--agents-light',
  'screens-workbench--agents-usage',
  'screens-workbench--mail',
  'screens-workbench--mail-light',
  'screens-workbench--source-control',
  'screens-workbench--quick-open',
  'screens-workbench--search',
  'screens-workbench--search-light',
  'screens-workbench--engines',
  'screens-workbench--engines-light',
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
  'screens-editor--harness',
  'screens-editor--diff-harness',
  'screens-editor--strict-harness',
  'screens-markdownpreview--document',
  'screens-markdownpreview--document-light',
  'screens-markdownpreview--remote-blocked',
  'screens-markdownpreview--remote-allowed',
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
  'screens-android--computers-forget': { width: 320, height: 640 },
  'screens-android--workspaces': { width: 390, height: 844 },
  'screens-android--files': { width: 390, height: 844 },
  'screens-android--editor': { width: 320, height: 640 },
  'screens-android--read-only': { width: 320, height: 640 },
  'screens-android--terminal': { width: 390, height: 844 },
  'screens-workbench--zoomed-200': { width: 720, height: 450 },
  'screens-workbench--reflow-320': { width: 320, height: 256 },
  'screens-workbench--root-error-reflow-320': { width: 320, height: 256 },
  'screens-workbench--long-tab-names-reflow-320': { width: 320, height: 640 },
  'screens-workbench--many-tabs-reflow-320': { width: 320, height: 640 },
  'screens-workbench--notice-reflow-320': { width: 320, height: 256 },
  'screens-workbench--file-notice-reflow-320': { width: 320, height: 256 },
  'screens-editor--reflow-320': { width: 320, height: 256 },
  'screens-editor--search-reflow-320': { width: 320, height: 320 },
  'screens-workbench--settings-reflow-320': { width: 320, height: 560 },
  'screens-workbench--settings-plugins-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--settings-harnesses-reflow-320': {
    width: 320,
    height: 640,
  },
  'screens-workbench--settings-hotkeys-reflow-320': { width: 320, height: 640 },
  'screens-workbench--engines-remove-reflow-320': { width: 320, height: 560 },
  'screens-workbench--engines-permissions-reflow-320': {
    width: 320,
    height: 560,
  },
  'screens-workbench--engines-address-reflow-320': { width: 320, height: 560 },
  'screens-workbench--engines-receive-reflow-320': { width: 320, height: 640 },
  'screens-workbench--engines-error-reflow-320': { width: 320, height: 640 },
  'screens-workbench--new-project-error-reflow-320': {
    width: 320,
    height: 256,
  },
  'screens-markdownpreview--reflow-320': { width: 320, height: 640 },
  'screens-markdownpreview--long-lines-320': { width: 320, height: 640 },
  'screens-mediaviewer--reflow-320': { width: 320, height: 480 },
  'screens-details--reflow-320': { width: 320, height: 640 },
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
        pair: 'Connect to a PC',
        computers: 'Your PCs',
        'computers-forget':
          'This also deletes 3 unsaved drafts that this device keeps for this PC.',
        workspaces: 'Workspaces',
        files: 'README.md',
        editor: 'job-queue.ts',
        'read-only': 'job-queue.ts',
        terminal: 'Ctrl+C',
      }
      await page
        .getByText(ready[id.split('--')[1] as keyof typeof ready], {
          exact: true,
        })
        .first()
        .waitFor()
      if (id.endsWith('--editor') || id.endsWith('--read-only')) {
        await page.locator('.cm-line span[class]').first().waitFor()
        await expect(
          page.getByRole('textbox', { name: 'job-queue.ts' }),
        ).toHaveAttribute('aria-readonly', String(id.endsWith('--read-only')))
      }
      if (id.endsWith('--terminal'))
        await page.locator('.xterm-screen').first().waitFor()
    }
    // A terminal opens after its font loads, so wait for its screen.
    if (id.startsWith('screens-workbench--terminal')) {
      await page
        .locator('.xterm-screen')
        .locator('visible=true')
        .first()
        .waitFor()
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
    if (id.startsWith('screens-workbench--many-tabs'))
      await page.locator('.cm-content').first().waitFor()
    // A notice waits for its actions and the tabs of its workspace.
    if (id.startsWith('screens-workbench--notice')) {
      await page
        .locator('[data-slot="status-notice"]')
        .getByRole('button', { name: 'Retry' })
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
      await page.keyboard.press('Enter')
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
        await page.getByRole('button', { name: 'Enable status line' }).waitFor()
      }
      if (id.includes('settings-harnesses')) {
        if (viewport) {
          await page.getByRole('button', { name: /Settings category/ }).click()
          await page.getByRole('option', { name: 'Harnesses' }).click()
        } else {
          await page
            .getByRole('button', { name: 'Harnesses', exact: true })
            .click()
        }
        await page.getByPlaceholder('/Users/dev/.local/bin/codex').waitFor()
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
      if (id.endsWith('settings-layers')) {
        await page
          .getByRole('navigation', { name: 'Settings categories' })
          .getByRole('button', { name: 'Terminal' })
          .click()
        await page.getByText('Workspace and project profiles').click()
      }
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
    if (id.startsWith('screens-workbench--mail')) {
      await page.getByRole('tab', { name: 'Mail' }).click()
      await page.getByRole('button', { name: /All 18 checks/ }).waitFor()
    }
    if (id.startsWith('screens-workbench--agents')) {
      await page.getByRole('tab', { name: 'Agents' }).click()
      await page
        .getByRole('button', { name: 'Claude Code', exact: true })
        .waitFor()
    }
    if (id === 'screens-workbench--source-control') {
      await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Enter')
      await page.locator('.cm-line-blame').waitFor()
      await page.getByRole('tab', { name: 'Source Control' }).click()
      await page.getByRole('button', { name: 'Stage scratch.md' }).waitFor()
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
      await page.getByRole('button', { name: /^Local engine/ }).click()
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

    // WCAG 2.2 Level A and AA rules, as axe-core implements them.
    // An open tooltip, popover or dialog is in a portal outside the root of
    // the story.
    const results = await new AxeBuilder({ page })
      .include('#storybook-root')
      .include('[data-slot="tooltip-content"]')
      .include('[data-slot="popover-content"]')
      .include('[data-slot="dialog-content"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(
      results.violations.map(({ id: rule, nodes }) => ({
        rule,
        targets: nodes.map((node) => node.target),
      })),
    ).toEqual([])

    // WCAG 2.2 SC 2.5.8: each pointer target is 24 by 24 CSS pixels or more.
    // A separator is left out: it is a 1 px line that passes by the spacing
    // exception of the criterion, and the arrow keys also move it. The input
    // of a terminal is left out too: it is invisible and takes the keys and
    // the IME, and the pointer target is the whole terminal screen.
    const smallTargets = await page.evaluate(() => {
      const selector = [
        'button',
        'a[href]',
        'input',
        'select',
        'textarea',
        '[role="tab"]',
        '[role="button"]',
        '[role="link"]',
        '[data-pointer-target]',
      ].join(', ')
      return [
        ...document.querySelectorAll<HTMLElement>(
          `:is(#storybook-root, [data-slot="dialog-content"], [data-slot="popover-content"]) :is(${selector})`,
        ),
      ]
        .filter(
          (element) =>
            element.getClientRects().length > 0 &&
            !element.matches('.xterm-helper-textarea') &&
            // A link in a sentence is exempt (SC 2.5.8, inline).
            !element.hasAttribute('data-inline-link'),
        )
        .map((element) => {
          const { width, height } = element.getBoundingClientRect()
          const name = element.getAttribute('aria-label') ?? element.title ?? ''
          return {
            target: `${element.tagName.toLowerCase()} ${name || element.textContent?.trim()}`,
            width,
            height,
          }
        })
        .filter(({ width, height }) => width < 24 || height < 24)
    })
    expect(smallTargets).toEqual([])

    // WCAG 2.2 SC 1.4.10: no horizontal scroll, in the page or in a scroll area.
    const overflowing = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll<HTMLElement>(
          '[role="region"], [data-slot="dialog-content"], [data-slot="popover-content"]',
        ),
      ]
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(
          (element) =>
            element.getAttribute('aria-label') ?? element.tagName.toLowerCase(),
        ),
    )
    expect(overflowing).toEqual([])

    // The Explorer screens show one row in its hover state.
    if (id.startsWith('screens-workbench--explorer')) {
      await page.getByRole('treeitem', { name: /^scratch\.md/ }).hover()
    }

    // A foundation sheet is taller than the viewport, so take the full page.
    await page.screenshot({
      path: `screens/${testInfo.project.name}/${id}.png`,
      fullPage: id.startsWith('foundations-'),
    })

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
