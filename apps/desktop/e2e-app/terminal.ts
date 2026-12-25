import { Key, type Session, until } from './webdriver.ts'

/**
 * Starts a terminal with the key of New terminal of this version: Ctrl+Shift
 * with the key of `, which prints ~ on the US layout of the runners. The key
 * also works from a terminal.
 */
export const newTerminal = (session: Session) =>
  session.keys([Key.control, Key.shift, '~'])

/**
 * Starts a terminal with the command New terminal of the palette, which each
 * release has with the same name and the same key of the palette,
 * Ctrl+Shift+P, also from a terminal. A test of an earlier release uses it,
 * because the key of New terminal changed in version 0.19.
 */
export async function newTerminalByCommand(session: Session) {
  await session.keys([Key.control, Key.shift, 'p'])
  const command = await session.wait('[role="combobox"][aria-label="Command"]')
  await command.type('New terminal')
  await until(
    async () =>
      (
        await session.run<string>(
          `return document.querySelector('[role="listbox"] [role="option"]')?.textContent ?? ''`,
        )
      ).startsWith('New terminal') || undefined,
    'New terminal is the first command of the palette',
  )
  await command.type(Key.return)
}

/**
 * Read the active terminal. Native tests that require DOM text also exercise
 * recovery from context loss on WebView2. The session and buffer must survive.
 */
export const screen = (session: Session) =>
  session.run<string>(
    `const terminal = document.querySelector('.dv-active-group .xterm-screen')
     const rows = terminal?.querySelector('.xterm-rows')
     if (rows) return rows.textContent
     const gl = terminal?.querySelector('canvas:not([class])')?.getContext('webgl2')
     if (gl && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
     return ''`,
  )

/** The title of the active tab. */
export const activeTitle = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group [role="tab"][aria-selected="true"]')?.textContent ?? ''`,
  )

/**
 * The panel id of the active tab, which stays when its program changes the
 * title, as cmd.exe does when a program in it ends.
 */
export const activePanel = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group [role="tab"][aria-selected="true"]')?.dataset.tabPanelId ?? ''`,
  )

/** Wait for the active terminal to paint before sending input. */
export async function typeInTerminal(session: Session, line: string) {
  const input = await session.wait(
    '.dv-active-group textarea[aria-label="Terminal input"]',
  )
  await until(
    async () => (await screen(session)).trim().length > 0,
    'the prompt shows',
  )
  await input.type(`${line}${Key.enter}`)
}
