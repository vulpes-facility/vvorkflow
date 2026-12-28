import { z } from 'zod'
import { command } from './engine'
import { onWindowEvent } from './window'

/** The area of a page in the window, in CSS pixels. */
export interface PageBounds {
  x: number
  y: number
  width: number
  height: number
}

const navigated = z.object({ id: z.string(), url: z.string() })

/**
 * Opens the page of a browser tab at an address, over its area of the
 * window. Rejects, with the reason, an address that is not `http` or
 * `https`.
 */
export async function openPage(
  id: string,
  address: string,
  bounds: PageBounds,
): Promise<void> {
  await command('browser_open', { id, address, bounds }, z.unknown())
}

/** Places the page of a browser tab over its area, and shows or hides it. */
export async function placePage(
  id: string,
  bounds: PageBounds,
  visible: boolean,
): Promise<void> {
  await command('browser_place', { id, bounds, visible }, z.unknown())
}

/** Opens an address in the page of a browser tab, and gives the URL that opens. */
export async function navigatePage(
  id: string,
  address: string,
): Promise<string> {
  return command('browser_navigate', { id, address }, z.string())
}

/** Goes back, forward, or loads the page of a browser tab again. */
export async function stepPage(
  id: string,
  step: 'back' | 'forward' | 'reload',
): Promise<void> {
  await command('browser_history', { id, step }, z.unknown())
}

/** Closes the page of a browser tab. */
export async function closePage(id: string): Promise<void> {
  await command('browser_close', { id }, z.unknown())
}

/**
 * Calls `listener` with each new address of a page, which the app core
 * tells.
 *
 * @returns The end of the subscription, also before the listener is ready.
 */
export function onPageNavigated(
  listener: (id: string, url: string) => void,
): () => void {
  return onWindowEvent('browser-navigated', (payload) => {
    const parsed = navigated.safeParse(payload)
    if (parsed.success) listener(parsed.data.id, parsed.data.url)
  })
}
