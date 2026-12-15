import type { Page } from '@playwright/test'

/** With default macOS settings, WebKit needs Option+Tab to reach buttons. */
export function tabToControl(page: Page, backwards = false) {
  const option =
    process.platform === 'darwin' &&
    page.context().browser()?.browserType().name() === 'webkit'
  return page.keyboard.press(
    `${option ? 'Alt+' : ''}${backwards ? 'Shift+' : ''}Tab`,
  )
}
