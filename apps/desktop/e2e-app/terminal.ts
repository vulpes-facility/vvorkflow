import { Key, type Session, until } from './webdriver.ts'

/** The text of the terminal in the active tab. */
export const screen = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group .xterm-rows')?.textContent ?? ''`,
  )

/** The title of the active tab. */
export const activeTitle = (session: Session) =>
  session.run<string>(
    `return document.querySelector('.dv-active-group [role="tab"][aria-selected="true"]')?.textContent ?? ''`,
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
