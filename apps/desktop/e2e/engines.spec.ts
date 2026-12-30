import { expect, test, type Page } from '@playwright/test'
import { audit } from './screen-checks.js'

// The engine settings (docs/architecture/peers.md, "Remote access",
// "Connection manager").
declare global {
  interface Window {
    sharingActions?: ({ action: string; key?: string } | undefined)[]
    sharingAnswers?: ((refusal?: string) => void)[]
  }
}

const story =
  '/iframe.html?id=screens-workbench--engines&viewMode=story&globals=a11y.manual:!true'
const token = '0123456789abcdefghijklmnopqrstuvwxyz'

/** Runs Engine settings from the command palette, with the keyboard. */
async function engineSettings(page: Page) {
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('Engine settings')
  await expect(page.getByRole('option')).toHaveText([/^Engine settings/])
  await page.keyboard.press('Enter')
}

async function openEngines(page: Page, url = story) {
  await page.goto(url)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await engineSettings(page)
  const connections = page.getByRole('group', { name: 'Engine connections' })
  await expect(connections).toBeVisible()
  // The tab takes focus after the palette closes. Wait before focusing a control.
  const content = page
    .getByRole('tabpanel', { name: 'Settings', exact: true })
    .getByRole('region', { name: 'Settings', exact: true })
  await expect(content).toBeFocused()
  return { connections, content }
}

test('retrying a credential of an engine that this window does not use keeps the window in place', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-locked'),
  )
  const retry = connections.getByRole('button', {
    name: 'Retry access to Build box',
  })
  await expect(connections.getByText('Credential unavailable')).toBeVisible()
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(connections.getByText('Credential unavailable')).toHaveCount(0)
  await expect(
    connections.getByRole('button', { name: 'Remove Build box' }),
  ).toBeVisible()
  await expect(
    connections.getByRole('listitem').first().getByText('In use'),
  ).toBeVisible()
})

test('Engine settings opens Engine in Settings and reuses the tab after a search', async ({
  page,
}) => {
  const { connections, content } = await openEngines(page)
  const tab = page.getByRole('tab', { name: 'Settings', exact: true })
  const search = page.getByRole('textbox', { name: 'Search settings' })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Manage engines' }),
  ).toHaveCount(0)
  const rows = connections
    .getByRole('list', { name: 'Engines' })
    .getByRole('listitem')
  await expect(connections).toHaveAccessibleDescription(/remote connections/i)
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Local engine')
  await expect(rows.first()).toContainText('In use')
  await expect(rows.first()).toContainText('Running')
  await expect(rows.first()).toContainText('v0.9.0-dev.14+123abcd')
  await expect(rows.nth(1)).not.toContainText('v0.9.0-dev.14+123abcd')
  await expect(rows.nth(1)).toContainText('Build box127.0.0.1:7878')
  // The engine in use has no Remove button, and no engine has a button
  // that moves this window: a workspace moves it (docs/architecture/peers.md,
  // "Connection manager").
  await expect(rows.first().getByRole('button')).toHaveCount(0)
  await expect(rows.nth(1).getByRole('button')).toHaveCount(1)
  await expect(
    rows.nth(1).getByRole('button', { name: 'Remove Build box' }),
  ).toBeVisible()
  await expect(
    connections.getByRole('button', { name: /^Switch/ }),
  ).toHaveCount(0)

  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await audit(page).include('.dv-content-container').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await search.fill('appearance')
  await expect(connections).toBeHidden()
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await engineSettings(page)
  await expect(tab).toHaveCount(1)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(search).toHaveValue('')
  await expect(connections).toBeVisible()
  await expect(content).toBeFocused()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await engineSettings(page)
  await expect(connections).toBeVisible()
  await expect(tab).toHaveCount(1)
})

test('the command palette jumps to Engine in a compact window without keeping a hidden pairing open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('Engine settings')
  await page.getByRole('option', { name: /Engine settings/ }).click()
  const picker = page.getByRole('button', { name: /Settings category/ })
  await expect(picker).toContainText('Engine')
  const allow = page.getByRole('button', { name: 'Allow pairing' })
  await allow.click()
  await expect(page.getByText('8501 1934')).toBeVisible()
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await expect(allow).toBeVisible()
  await expect(page.getByText('8501 1934')).toHaveCount(0)
})

test('a remote engine is added after a refused address, and removed', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Advanced' }).click()
  await connections.getByRole('button', { name: 'Local forward' }).click()
  const add = connections.getByRole('button', { name: 'Add' })
  await expect(add).toBeDisabled()
  await connections.getByRole('textbox', { name: 'Name' }).fill('Lab')
  const address = connections.getByRole('textbox', { name: 'Address' })
  await address.fill('invalid.example:7878')
  // The token is a password field: its text does not show.
  await connections.getByLabel('Token').fill(token)
  await add.click()
  await expect(connections.getByRole('alert')).toBeVisible()
  await expect(address).toHaveAccessibleDescription(
    /^The address must be a port on this computer/,
  )

  await address.fill('127.0.0.1:9000')
  await connections.getByLabel('Token').fill(token)
  await add.click()
  const lab = connections.getByRole('listitem').filter({ hasText: 'Lab' })
  await expect(lab).toContainText('127.0.0.1:9000')
  await expect(connections.getByLabel('Token')).toHaveCount(0)

  const dialog = page.getByRole('dialog')
  const remove = lab.getByRole('button', { name: 'Remove Lab' })
  await remove.click()
  await expect(dialog).toHaveAccessibleName('Remove Lab?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(remove).toBeFocused()
  // The next row moves into the removed row's place.
  await connections.getByRole('button', { name: 'Remove Build box' }).click()
  await dialog.getByRole('button', { name: 'Remove engine' }).click()
  await expect(remove).toBeFocused()
  await remove.click()
  await dialog.getByRole('button', { name: 'Remove engine' }).click()
  await expect(lab).toHaveCount(0)
  await expect(connections.getByRole('listitem').first()).toBeFocused()
})

test('removing an engine with unsaved drafts says how many go with it, and Cancel keeps both', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-remove'),
  )
  const row = connections.getByRole('listitem').filter({ hasText: 'Build box' })
  const remove = row.getByRole('button', { name: 'Remove Build box' })
  const dialog = page.getByRole('dialog', { name: 'Remove Build box?' })
  const warning =
    'This also deletes 2 unsaved drafts that this device keeps for this engine.'
  await remove.click()
  await expect(dialog).toContainText(warning)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row).toHaveCount(1)

  await remove.click()
  await expect(dialog).toContainText(warning)
  await dialog.getByRole('button', { name: 'Remove engine' }).click()
  await expect(row).toHaveCount(0)
})

test('an engine without drafts keeps the removal question as it was', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Remove Build box' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remove Build box?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).not.toContainText('draft')
  await expect(
    dialog.getByRole('button', { name: 'Remove engine' }),
  ).toBeEnabled()
})

test('direct engines use a public certificate and never reuse the token', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Advanced' }).click()
  await connections.getByRole('button', { name: 'Local forward' }).click()
  await connections.getByLabel('Token').fill(token)
  await connections.getByRole('button', { name: 'Back' }).click()
  await connections.getByRole('button', { name: 'Device certificate' }).click()
  await connections.getByLabel('Name', { exact: true }).fill('Mac')
  const address = connections.getByLabel('Address', { exact: true })
  await address.fill('wss://100.64.0.2:7879')
  const peer = connections.getByLabel('Remote device certificate')
  await expect(peer).toHaveValue('')
  await expect(connections.getByRole('button', { name: 'Add' })).toBeDisabled()
  await connections
    .getByRole('button', { name: 'Show this computer’s certificate' })
    .click()
  await expect(
    connections.getByLabel('This computer’s public certificate'),
  ).toHaveValue('sample-public-certificate')
  await peer.fill('verified-remote-certificate')
  await address.fill('100.64.0.2:7879')
  await expect(peer).toHaveValue('')
  await expect(connections.getByLabel('Token')).toHaveCount(0)
  await peer.fill('verified-remote-certificate')
  await connections.getByRole('button', { name: 'Add' }).click()
  await expect(
    connections.getByRole('listitem').filter({ hasText: 'Mac' }),
  ).toContainText('wss://100.64.0.2:7879')
})

test('a pairing preset replaces the selection and lets the user edit it before confirmation', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Allow pairing' }).click()
  const grants = connections.getByRole('group', {
    name: 'Share from this device',
  })
  const presets = grants.getByRole('group', { name: 'Permission presets' })
  const checked = grants.getByRole('checkbox', { checked: true })
  const mail = 'Pager'
  const read = 'Read files'
  const write = 'Change files'
  const terminal = 'Run terminals'
  const admin = 'View Pager and stop the engine'
  await expect(checked).toHaveCount(0)
  for (const [name, selected] of [
    ['Full', [mail, read, write, terminal, admin]],
    ['Work', [mail, read, write, terminal]],
    ['Pager only', [mail]],
    ['Read only', [mail, read]],
  ] as const) {
    await presets.getByRole('button', { name, exact: true }).press('Enter')
    await expect(checked).toHaveCount(selected.length)
    for (const label of selected)
      await expect(grants.getByLabel(label, { exact: true })).toBeChecked()
    // The owner reads what a terminal reaches before the codes match.
    await expect(
      grants.getByText(
        'so it can also read and change files outside the shared projects',
      ),
    ).toHaveCount(name === 'Full' || name === 'Work' ? 1 : 0)
    await expect(connections.getByText('8501 1934')).toBeVisible()
    await expect(
      connections.getByRole('button', { name: 'Manage permissions' }),
    ).toHaveCount(0)
  }
  await grants.getByLabel(mail, { exact: true }).uncheck()
  await grants.getByLabel(write).check()
  await connections.getByRole('button', { name: 'Codes match' }).click()
  await expect(connections.getByText('Read files, Change files')).toBeVisible()
})

test('a pairing saves a direct engine only after explicit confirmation', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await expect(connections.getByText('Pager connected')).toBeVisible()
  await connections.getByRole('button', { name: 'Pair a device' }).click()
  await expect(
    connections.getByRole('button', { name: 'Pair', exact: true }),
  ).toBeDisabled()
  await connections.getByLabel('Name', { exact: true }).fill('Evo')
  await connections
    .getByLabel('Address', { exact: true })
    .fill('wss://100.64.0.2:7879')
  const pair = connections.getByRole('button', { name: 'Pair', exact: true })
  await pair.click()
  await expect(connections.getByText('8501 1934')).toBeVisible()
  await expect(connections.getByLabel('Remote device certificate')).toHaveCount(
    0,
  )
  const use = connections.getByRole('button', { name: 'Remove Evo' })
  await expect(use).toHaveCount(0)
  await connections.getByRole('button', { name: 'Full', exact: true }).click()
  await connections.getByRole('button', { name: 'Reject' }).click()
  await expect(use).toHaveCount(0)
  await pair.click()
  await expect(
    connections.getByLabel('Pager', { exact: true }),
  ).not.toBeChecked()
  await connections.getByLabel('Read files').check()
  await connections.getByRole('button', { name: 'Codes match' }).click()
  await expect(use).toBeVisible()
  await expect(connections.getByText('Read files')).toBeVisible()
  await expect(connections.getByText('Pager disconnected')).toHaveCount(0)
  const manage = connections.getByRole('button', { name: 'Manage permissions' })
  await manage.click()
  const dialog = page.getByRole('dialog', {
    name: 'Manage permissions for Evo',
  })
  await expect(dialog.getByText(/^SHA-256/)).toBeVisible()
  await dialog.getByLabel('Read files').uncheck()
  await page.keyboard.press('Escape')
  await expect(manage).toBeFocused()
  await manage.press('Enter')
  await expect(dialog.getByLabel('Read files')).toBeChecked()
  await dialog.getByLabel('Read files').uncheck()
  await dialog.getByRole('button', { name: 'Save permissions' }).click()
  await expect(manage).toBeFocused()
  await expect(connections.getByText('Nothing shared')).toBeVisible()
  await expect(use).toBeVisible()
  await expect(connections.getByText('Device paired')).toBeVisible()
  // The owner enters a host name for the paired device on this computer.
  const edit = connections.getByRole('button', { name: 'Change address' })
  await edit.click()
  const route = page.getByRole('dialog', { name: 'Change address of Evo' })
  const field = route.getByLabel('Address', { exact: true })
  await expect(field).toHaveValue('100.64.0.2:7879')
  await field.fill(' ')
  const save = route.getByRole('button', { name: 'Save address' })
  await expect(save).toBeDisabled()
  await field.fill('Build-Box:7879')
  await save.click()
  await expect(edit).toBeFocused()
  await expect(connections.getByText('wss://build-box:7879')).toBeVisible()
})

test('a busy port keeps remote connections on until the owner turns them off', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-waiting'),
  )
  const toggle = connections.getByRole('switch', { name: 'Remote connections' })
  await expect(toggle).toBeChecked()
  const saved = connections
    .getByRole('listitem')
    .filter({ hasText: 'Build box' })
  await expect(saved).toBeVisible()
  await expect(
    connections.getByRole('status').filter({ hasText: /retry/i }),
  ).toBeVisible()
  await expect(
    connections.getByRole('button', { name: 'Pair a device' }),
  ).toHaveCount(0)
  const edit = connections.getByRole('button', { name: 'Edit address' })
  await edit.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox')).toHaveValue('100.64.0.2:7879')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(edit).toBeFocused()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(connections.getByText(/retrying/i)).toHaveCount(0)
  await expect(saved).toHaveCount(0)
  await toggle.click()
  await expect(dialog.getByRole('combobox')).toHaveValue('100.64.0.2:7879')
  await dialog.getByRole('button', { name: 'Turn on' }).click()
  await expect(toggle).toBeFocused()
  await expect(saved).toBeVisible()
  await expect(connections.getByLabel('Connection address')).toHaveValue(
    'wss://100.64.0.2:7879',
  )
})

test('turning off remote connections hides both directions and keeps the saved devices', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  const toggle = connections.getByRole('switch', { name: 'Remote connections' })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  for (const name of [
    'Pair a device',
    'Allow pairing',
    'Remove Build box',
    'Advanced',
  ]) {
    await expect(connections.getByRole('button', { name })).toHaveCount(0)
  }
  await expect(connections.getByLabel('Connection address')).toHaveCount(0)
  await toggle.click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Turn on' })
    .click()
  await expect(toggle).toBeChecked()
  await expect(
    connections.getByRole('button', { name: 'Remove Build box' }),
  ).toBeVisible()
})

for (const [trigger, action] of [
  ['Remove Build box', 'Remove engine'],
  ['Remove 100.64.0.8', 'Forget device'],
  ['Remote connections', 'Turn on'],
  ['Edit address', 'Save address'],
  ['Manage permissions', 'Save permissions'],
]) {
  test(`${action} waits for the engine and shows a refusal inside the dialog`, async ({
    page,
  }) => {
    const { connections } = await openEngines(page)
    if (action === 'Save permissions' || action === 'Forget device') {
      await connections.getByRole('button', { name: 'Allow pairing' }).click()
      await connections.getByRole('button', { name: 'Codes match' }).click()
    }
    const opener = connections.getByRole(
      action === 'Turn on' ? 'switch' : 'button',
      { name: trigger },
    )
    if (action === 'Turn on') {
      await opener.click()
      await expect(opener).not.toBeChecked()
    }
    const removed =
      action === 'Remove engine' || action === 'Forget device'
        ? page
            .getByRole('listitem', { includeHidden: true })
            .filter({ hasText: trigger.slice('Remove '.length) })
        : undefined
    await opener.click()
    const dialog = page.getByRole('dialog')
    if (trigger === 'Edit address')
      await dialog.getByRole('combobox').selectOption('192.168.1.2:7879')
    if (trigger === 'Manage permissions')
      await dialog.getByLabel('Read files').check()
    let refuse!: () => void
    const request = new Promise<void>((_, reject) => {
      refuse = () => reject(new Error('Connection refused.'))
    })
    let calls = 0
    await page.exposeFunction('beforeEngineChange', () => {
      calls++
      if (calls === 1) return request
    })
    const submit = dialog.getByRole('button', { name: action })
    await submit.click()
    await expect(dialog.getByRole('status')).toHaveText('Working…')
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await expect(submit).toBeDisabled()
    await expect(submit).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.mouse.click(5, 5)
    await expect(dialog).toBeVisible()
    expect(calls).toBe(1)
    refuse()
    await expect(dialog.getByRole('alert')).toHaveText('Connection refused.')
    await expect(submit).toBeEnabled()
    if (removed) await expect(removed).toBeAttached()
    await submit.click()
    await expect(dialog).toHaveCount(0)
    expect(calls).toBe(2)
    if (removed) await expect(removed).toHaveCount(0)
    if (action === 'Turn on') {
      await expect(opener).toBeFocused()
      await expect(opener).toBeChecked()
    }
    if (trigger === 'Edit address') {
      await expect(opener).toBeFocused()
      await expect(connections.getByLabel('Connection address')).toHaveValue(
        'wss://192.168.1.2:7879',
      )
    }
    if (trigger === 'Manage permissions') {
      await expect(opener).toBeFocused()
      await expect(connections.getByText('Read files')).toBeVisible()
    }
  })
}

test('incoming devices need a grant and a phone needs Read files', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-permissions'),
  )
  const dialog = page.getByRole('dialog')
  for (const name of ['Studio', 'Phone']) {
    const manage = connections
      .getByRole('listitem')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Manage permissions' })
    await manage.click()
    await expect(dialog).toHaveAccessibleName('Manage permissions for ' + name)
    const save = dialog.getByRole('button', { name: 'Save permissions' })
    await expect(save).toBeEnabled()
    if (name === 'Phone') {
      const presets = dialog.getByRole('group', { name: 'Permission presets' })
      await expect(presets.getByRole('button')).toHaveText([
        'Work',
        'Read only',
      ])
      await presets.getByRole('button', { name: 'Work' }).click()
      await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(
        3,
      )
      await presets.getByRole('button', { name: 'Read only' }).click()
      await expect(dialog.getByLabel('Read files')).toBeChecked()
      await expect(dialog.getByLabel('Change files')).not.toBeChecked()
      await expect(dialog.getByLabel('Run terminals')).not.toBeChecked()
      await dialog.getByLabel('Run terminals').check()
      await expect(
        dialog.getByText('files outside the shared projects'),
      ).toBeVisible()
    }
    await dialog.getByLabel('Read files').uncheck()
    if (name === 'Studio') {
      await expect(save).toBeEnabled()
      await dialog.getByLabel('Pager', { exact: true }).uncheck()
    } else {
      await expect(dialog.getByLabel('Run terminals')).toBeChecked()
      await expect(dialog.getByLabel('Pager', { exact: true })).toHaveCount(0)
    }
    await expect(save).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(manage).toBeFocused()
  }
})

for (const [failed, trigger, action] of [
  ['Remote connections', 'Edit address', 'Save address'],
  ['Retry access to Build box', 'Remove Build box', 'Remove engine'],
]) {
  test(`${trigger} keeps the list and the previous error in place until success`, async ({
    page,
  }) => {
    const { connections } = await openEngines(
      page,
      story.replace('--engines', '--engines-locked'),
    )
    let refuse = true
    await page.exposeFunction('beforeEngineChange', () => {
      if (refuse) throw new Error('Connection refused.')
    })
    await connections
      .getByRole(failed === 'Remote connections' ? 'switch' : 'button', {
        name: failed,
      })
      .click()
    const error = page.getByText(/Connection refused/)
    await expect(error).toBeVisible()
    const list = page.locator('ul[aria-label="Engines"]')
    const before = await list.boundingBox()
    const open = connections.getByRole('button', { name: trigger })
    await open.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(error).toBeVisible()
    expect(await list.boundingBox()).toEqual(before)
    await page.keyboard.press('Escape')
    await expect(open).toBeFocused()
    await expect(error).toBeVisible()
    expect(await list.boundingBox()).toEqual(before)
    refuse = false
    await open.click()
    await dialog.getByRole('button', { name: action }).click()
    await expect(dialog).toHaveCount(0)
    await expect(error).toHaveCount(0)
  })
}

test('editing an address cannot turn connections back on after another window turns them off', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Edit address' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').selectOption('192.168.1.2:7879')
  await page.evaluate(() =>
    window.dispatchEvent(new Event('sample-connections-off')),
  )
  await expect(dialog.getByRole('alert')).toContainText(
    'Remote connections changed',
  )
  await expect(
    dialog.getByRole('button', { name: 'Save address' }),
  ).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Turn on' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  const toggle = connections.getByRole('switch', { name: 'Remote connections' })
  await expect(toggle).toBeFocused()
  await expect(toggle).not.toBeChecked()
  await toggle.press('Space')
  await expect(dialog.getByRole('combobox')).toHaveValue('100.64.0.2:7879')
})

for (const trigger of [
  'Remove Build box',
  'Remove Studio',
  'Manage permissions',
]) {
  test(`${trigger} closes when another window removes the target`, async ({
    page,
  }) => {
    const { connections } = await openEngines(
      page,
      story.replace('--engines', '--engines-permissions'),
    )
    let calls = 0
    await page.exposeFunction('beforeEngineChange', () => {
      calls++
    })
    await connections.getByRole('button', { name: trigger }).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await page.evaluate(() => {
      const form = document.querySelector<HTMLFormElement>(
        '[role="dialog"] form',
      )!
      const observer = new MutationObserver(() => {
        if (
          document.querySelectorAll('ul[aria-label="Engines"] > li').length !==
          1
        )
          return
        observer.disconnect()
        // Enter can arrive before the closing animation ends.
        if (form.isConnected) form.requestSubmit()
      })
      observer.observe(document.body, { childList: true, subtree: true })
      window.dispatchEvent(new Event('sample-connections-off'))
    })
    await expect(connections.getByRole('listitem')).toHaveCount(1)
    await expect(dialog).toHaveCount(0)
    await expect(connections.getByRole('listitem')).toBeFocused()
    expect(calls).toBe(0)
  })
}

// The shared workspaces of the local engine in Engine settings: one row,
// whose dialog changes what the other devices see (docs/architecture/peers.md,
// "Shared workspaces", rule 13).
test('Engine settings hides, shows and shares the workspaces of this computer in a dialog', async ({
  page,
}) => {
  await openEngines(page, story.replace('--engines', '--engines-sharing'))
  const row = page.getByRole('group', { name: 'Shared workspaces' })
  const manage = row.getByRole('button', { name: 'Manage…' })
  await expect(row).toContainText('2 shared, 1 hidden, 1 not shared')
  await expect(manage).toHaveAttribute('aria-haspopup', 'dialog')
  await expect(manage).toHaveAccessibleDescription(
    '2 shared, 1 hidden, 1 not shared',
  )
  const height = (await row.boundingBox())?.height
  const reads = () =>
    page.evaluate(
      () =>
        window.sharingActions?.filter(
          (change) => change?.action === 'readSharing',
        ).length ?? 0,
    )
  const before = await reads()
  // WebKit gives no focus to a button on a click, so the keys open it.
  await manage.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Shared workspaces' })
  const list = dialog.getByRole('list', {
    name: 'Recent workspaces of this computer',
  })
  await expect(list.getByRole('listitem')).toHaveCount(4)
  // The dialog reads the list again when it opens.
  await expect.poll(reads).toBe(before + 1)
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const first = await list.getByRole('listitem').first().boundingBox()
  const hide = dialog.getByRole('button', { name: 'Hide atlas-api' })
  await hide.focus()
  await page.keyboard.press('Enter')
  const show = dialog.getByRole('button', { name: 'Show atlas-api' })
  await expect(show).toBeFocused()
  await dialog.getByRole('button', { name: 'Share atlas-web' }).focus()
  await page.keyboard.press('Space')
  await expect(
    dialog.getByRole('button', { name: 'Hide atlas-web' }),
  ).toBeFocused()
  expect(await list.getByRole('listitem').first().boundingBox()).toEqual(first)
  // Tab stays in the dialog: from Close it goes back to the first row.
  const close = dialog.getByRole('button', { name: 'Close' })
  await close.focus()
  await page.keyboard.press('Tab')
  await expect(
    dialog.getByRole('button', { name: 'Hide vvorkflow' }),
  ).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(manage).toBeFocused()
  await expect(row).toContainText('2 shared, 2 hidden')
  expect((await row.boundingBox())?.height).toBe(height)
  await page.keyboard.press('Enter')
  await expect(list.getByRole('listitem')).toHaveCount(4)
  await close.click()
  await expect(dialog).toHaveCount(0)
  await expect(manage).toBeFocused()
  const changes = await page.evaluate(() =>
    window.sharingActions?.filter((change) => change?.action !== 'readSharing'),
  )
  expect(changes).toEqual([
    { action: 'hideWorkspace', key: '~/projects/atlas-api' },
    { action: 'shareWorkspace', key: '~/code/atlas-web' },
  ])
})

const sharingReads = (page: Page) =>
  page.evaluate(
    () =>
      window.sharingActions?.filter(
        (change) => change?.action === 'readSharing',
      ).length ?? 0,
  )

const heldSharing = (page: Page) =>
  page.evaluate(() => window.sharingAnswers?.length ?? 0)

// While an action runs, the dialog shows progress and stays open, and a
// refusal shows in its footer (docs/conventions/design.md, "Shell", item 6).
test('the dialog of the shared workspaces stays open while an action runs and shows its refusal', async ({
  page,
}) => {
  await openEngines(page, story.replace('--engines', '--engines-sharing'))
  const manage = page
    .getByRole('group', { name: 'Shared workspaces' })
    .getByRole('button', { name: 'Manage…' })
  const before = await sharingReads(page)
  await manage.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Shared workspaces' })
  const items = dialog.getByRole('listitem')
  await expect(items).toHaveCount(4)
  await expect.poll(() => sharingReads(page)).toBe(before + 1)
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const first = await items.first().boundingBox()
  await page.evaluate(() => {
    window.sharingAnswers = []
  })
  const hide = dialog.getByRole('button', { name: 'Hide atlas-api' })
  const close = dialog.getByRole('button', { name: 'Close' })
  await hide.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => heldSharing(page)).toBe(1)
  await expect(dialog.getByRole('status')).toHaveText('Working…')
  await expect(close).toBeDisabled()
  await expect(hide).toBeDisabled()
  await expect(hide).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(hide).toBeFocused()
  await page.mouse.click(4, 4)
  await expect(dialog).toBeVisible()
  await expect(hide).toBeFocused()
  await page.evaluate(() =>
    window.sharingAnswers!.shift()!('The engine is busy. Try again.'),
  )
  await expect(dialog.getByRole('alert')).toHaveText(
    'The engine is busy. Try again.',
  )
  await expect(hide).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Show notes' })).toBeFocused()
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await expect(close).toBeEnabled()
  await expect(hide).toBeEnabled()
  expect(await items.first().boundingBox()).toEqual(first)
  await page.evaluate(() => {
    window.sharingAnswers = undefined
  })
  await close.click()
  await expect(dialog).toHaveCount(0)
  await expect(manage).toBeFocused()
  await expect(
    page.getByRole('group', { name: 'Shared workspaces' }),
  ).toContainText('2 shared, 1 hidden, 1 not shared')
})

test('a failed sharing read keeps the last numbers and offers a retry', async ({
  page,
}) => {
  await openEngines(page, story.replace('--engines', '--engines-sharing'))
  const row = page.getByRole('group', { name: 'Shared workspaces' })
  const manage = row.getByRole('button', { name: 'Manage…' })
  const notice = page.locator('[data-slot="status-notice"]')
  await expect(row).toContainText('2 shared, 1 hidden, 1 not shared')
  const height = (await row.boundingBox())?.height
  await page.evaluate(() => {
    window.sharingAnswers = []
  })
  await manage.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Shared workspaces' })
  await expect.poll(() => heldSharing(page)).toBe(1)
  await page.evaluate(() =>
    window.sharingAnswers!.shift()!('The local engine is not running.'),
  )
  await expect(dialog.getByRole('alert')).toHaveText(
    'The local engine is not running.',
  )
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(manage).toBeFocused()
  await expect(row).toContainText('2 shared, 1 hidden, 1 not shared')
  await expect(manage).toHaveAccessibleDescription(
    '2 shared, 1 hidden, 1 not shared',
  )
  expect((await row.boundingBox())?.height).toBe(height)
  await expect(notice.getByRole('alert')).toHaveText(
    'The local engine is not running.',
  )
  await page.evaluate(() => {
    window.sharingAnswers = undefined
  })
  await notice.getByRole('button', { name: 'Retry' }).click()
  await expect(row).toContainText('2 shared, 1 hidden, 1 not shared')
  expect((await row.boundingBox())?.height).toBe(height)
})

// A narrow tab gives the summary a line of its own.
test('the summary of the shared workspaces has its own line in a window of 320 pixels', async ({
  page,
}) => {
  await openEngines(page, story.replace('--engines', '--engines-sharing'))
  const viewport = { width: 320, height: 640 }
  await page.setViewportSize(viewport)
  const row = page.getByRole('group', { name: 'Shared workspaces' })
  const manage = row.getByRole('button', { name: 'Manage…' })
  await expect(manage).toHaveAccessibleDescription(
    '2 shared, 1 hidden, 1 not shared',
  )
  // The Settings tab can keep its previous width for a frame after the resize.
  await expect
    .poll(async () => (await row.boundingBox())?.width)
    .toBeLessThanOrEqual(viewport.width)
  const [summary, button] = await manage.evaluate((element) => {
    const text = document.getElementById(
      element.getAttribute('aria-describedby')!,
    )!
    return [text, element].map((each) => {
      const box = each.getBoundingClientRect()
      return {
        top: box.top,
        bottom: box.bottom,
        cut: each.scrollWidth > each.clientWidth,
      }
    })
  })
  expect(summary!.cut).toBe(false)
  expect(summary!.top).toBeGreaterThanOrEqual(button!.bottom)
})

test('Settings search finds the shared workspaces row', async ({ page }) => {
  await openEngines(page, story.replace('--engines', '--engines-sharing'))
  const search = page.getByRole('textbox', { name: 'Search settings' })
  const row = page.getByRole('group', { name: 'Shared workspaces' })
  for (const term of ['shared', 'hide', 'share', 'workspaces']) {
    await search.fill(term)
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: 'Manage…' })).toBeVisible()
  }
  await search.fill('hide workspaces')
  await expect(
    page.getByRole('group', { name: 'Engine connections' }),
  ).toBeHidden()
})

// The problem and its action are in the status bar, so the row never moves
// (docs/conventions/design.md, "Shell", item 8).
test('a list of hidden workspaces that cannot be read resets from the status bar after a question', async ({
  page,
}) => {
  await openEngines(
    page,
    story.replace('--engines', '--engines-sharing-problem'),
  )
  const row = page.getByRole('group', { name: 'Shared workspaces' })
  const manage = row.getByRole('button', { name: 'Manage…' })
  const notice = page.locator('[data-slot="status-notice"]')
  await expect(notice.getByRole('alert')).toContainText('cannot be read')
  await expect(row.getByRole('alert')).toHaveCount(0)
  await expect(row).toContainText('1 shared, 3 hidden')
  const before = await row.boundingBox()
  // The dialog tells the problem in its footer, where the rows never move.
  await manage.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Shared workspaces' })
  await expect(dialog.getByRole('alert')).toContainText('cannot be read')
  await expect(
    dialog.getByRole('button', { name: 'Show notes' }),
  ).toBeDisabled()
  // The whole problem scrolls in the two lines of the footer, also with the
  // keys.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const problem = dialog.getByRole('region', { name: 'Problem' })
  expect((await problem.boundingBox())?.height).toBe(32)
  expect(
    await problem.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true)
  await problem.focus()
  await page.keyboard.press('End')
  await expect
    .poll(() => problem.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await expect(manage).toBeFocused()
  const reset = notice.getByRole('button', { name: 'Reset list' })
  await reset.click()
  const question = page.getByRole('dialog', {
    name: 'Reset the list of hidden workspaces',
  })
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(reset).toBeFocused()
  await reset.click()
  await question.getByRole('button', { name: 'Reset list' }).click()
  await expect(question).toHaveCount(0)
  await expect(notice.getByRole('alert')).toHaveText('')
  await expect(manage).toBeFocused()
  await expect(row).toContainText('3 shared, 1 not shared')
  expect(await row.boundingBox()).toEqual(before)
})

test('the server update commands copy separately without moving the engine or the status bar', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text
        },
      },
    })
  })
  await page.goto(story.replace('--engines', '--engines-update'))
  const item = page.getByRole('button', {
    name: /^Build box.*Server update available/,
  })
  await expect(item).toHaveAttribute('title', /vvorkflow-server update check/)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await engineSettings(page)
  const trigger = page.getByRole('button', {
    name: 'Server update available',
    exact: true,
  })
  const row = page.getByRole('listitem').filter({ has: trigger })
  await expect(row).toContainText('v0.9.0-dev.3+abc1234')
  const before = [await item.boundingBox(), await row.boundingBox()]
  await trigger.click()
  const popup = page.getByRole('dialog', { name: 'Server update available' })
  for (const subcommand of ['check', 'apply']) {
    const command = 'vvorkflow-server update ' + subcommand
    await popup.getByRole('button', { name: 'Copy ' + command }).click()
    await expect(page.locator('html')).toHaveAttribute('data-copied', command)
  }
  expect([await item.boundingBox(), await row.boundingBox()]).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('sample-engine', { detail: null })),
  )
  await expect(trigger).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: /^Local engine/ }),
  ).toBeVisible()
})
