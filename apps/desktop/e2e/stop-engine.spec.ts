import { expect, test } from '@playwright/test'

// The stop of an engine of another version that has terminal sessions
// (docs/architecture.md, "Engine stop with sessions").
const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

test('the action asks first, and the dialog closes when the other engine stopped', async ({
  page,
}) => {
  await page.goto(story('other-engine'))
  const action = page.getByRole('button', { name: 'Stop other engine…' })
  // The keyboard opens it: WebKit does not focus a button on a click.
  await action.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Stop the other engine?' })
  await expect(dialog).toContainText('The engine has 2 terminal sessions')

  // Cancel stops nothing, and the focus comes back to the action.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(action).toBeFocused()

  await action.click()
  const stop = dialog.getByRole('button', { name: 'Stop engine' })
  await stop.click()
  // While the engine stops, the dialog stays, and Escape does not close it.
  await expect(dialog.getByRole('button', { name: 'Stopping…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeHidden()
})

test('when the other engine does not stop, the dialog stays open with the error', async ({
  page,
}) => {
  await page.goto(story('stop-other-engine-error'))
  await page.getByRole('button', { name: 'Stop other engine…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Stop the other engine?' })
  const stop = dialog.getByRole('button', { name: 'Stop engine' })
  await stop.click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'The engine does not answer.',
  )
  await expect(stop).toBeEnabled()
  await expect(stop).toHaveAccessibleDescription('The engine does not answer.')
})
