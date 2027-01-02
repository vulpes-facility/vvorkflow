import { createServer } from 'node:net'
import { type Element, type Session, until } from './webdriver.ts'

/** A free port of `127.0.0.1`. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('The system gave no port.')),
      )
    })
  })
}

// The old document can show the new engine as soon as the claims change.
// Wait for its replacement before a click can land in the old activity bar.
export async function switchEngine(
  session: Session,
  action: Element,
  name: string,
) {
  await session.run(
    `document.documentElement.setAttribute('data-before-switch', '')`,
  )
  await action.click()
  await until(
    () =>
      session.findText(
        'html:not([data-before-switch]) [aria-label="Status"] button',
        name,
      ),
    `the new document shows ${name} in the status bar`,
  )
}

export async function showRemoteFile(session: Session) {
  const tab = 'button[role="tab"][aria-label="Explorer"]'
  // Clicking the selected tab closes the side bar.
  const selected = tab + '[aria-selected="true"]'
  const explorer = await session.wait(tab)
  if (!(await session.find(selected))) await explorer.click()
  await session.wait(selected)
  await until(
    () => session.findText('[role="treeitem"]', 'far.md'),
    'the file of the remote engine shows in the Explorer',
  )
}

/** Connect a clean profile to the test engine and open its remote folder. */
export async function openForward(
  session: Session,
  port: number,
  token: string,
) {
  // Search works at each width of the Settings tab.
  await (await session.wait('button[aria-label="Settings"]')).click()
  await (
    await session.wait('input[aria-label="Search settings"]')
  ).type('Engine connections')
  await until(
    () =>
      session.findText(
        '[aria-label="Peer connections"] label',
        'Remote connections',
      ),
    'the local engine returns its access settings',
  )
  const dialogAction = (label: string) =>
    until(
      () => session.findText('[role="dialog"][data-open] button', label),
      label + ' shows in the dialog',
    )
  const engineAction = (label: string) =>
    until(
      () => session.findText('[aria-label="Engine connections"] button', label),
      label + ' shows in Engine settings',
    )
  await (
    await session.wait('[aria-label="Peer connections"] [role="switch"]')
  ).click()
  await session.wait('[role="dialog"][data-open]')
  await session.run(`const options=document.querySelector('[role="dialog"] select')
    if(options){options.value='';options.dispatchEvent(new Event('change',{bubbles:true}))}
    return true`)
  await (
    await session.wait('input[placeholder="100.64.0.2:7879"]')
  ).type('127.0.0.1:' + (await freePort()))
  await (await dialogAction('Turn on')).click()
  await until(
    async () => !(await session.find('[role="dialog"]')),
    'the address dialog closes',
  )
  await (await engineAction('Advanced')).click()
  await (await engineAction('Local forward')).click()
  await (await session.wait('input[placeholder="Build box"]')).type('Far box')
  await (
    await session.wait('input[placeholder="127.0.0.1:7878"]')
  ).type(`127.0.0.1:${port}`)
  await (await session.wait('input[type="password"]')).type(token)
  const add = await until(
    () =>
      session.findText(
        '[aria-label="Engine connections"] button[type="submit"]',
        'Add',
      ),
    'the Add button shows',
  )
  await add.click()
  await session.wait('[aria-label="Remove Far box"]')
  // A folder of the remote engine moves the window there
  // (docs/architecture/workbench.md, "Workspaces view", rule 10).
  await (
    await session.wait('button[role="tab"][aria-label="Workspaces"]')
  ).click()
  await (await session.wait('[aria-label="Open folder on Far box"]')).click()
  // The local workspace behind the picker can also have "remote" in its path.
  await (
    await until(
      () =>
        session.findText(
          '[role="dialog"][data-open] [aria-label="Subfolders"] [role="option"]',
          'remote',
        ),
      'the folders of the remote engine show in the dialog',
    )
  ).click()
  await switchEngine(session, await dialogAction('OK'), 'Far box')
  await showRemoteFile(session)
}
