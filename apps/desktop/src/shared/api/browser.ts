import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { z } from 'zod'
import { EngineRequestError } from './engine'

/** The area of a page in the window, in CSS pixels. */
export interface PageBounds {
  x: number
  y: number
  width: number
  height: number
}

const navigated = z.object({ id: z.string(), url: z.string() })

async function command(name: string, args: Record<string, unknown>) {
  try {
    return await invoke(name, args)
  } catch (thrown) {
    const refused = z
      .object({ code: z.string(), message: z.string() })
      .safeParse(thrown)
    throw refused.success
      ? new Error(refused.data.message)
      : new EngineRequestError('invalidResponse', String(thrown))
  }
}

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
  await command('browser_open', { id, address, bounds })
}

/** Places the page of a browser tab over its area, and shows or hides it. */
export async function placePage(
  id: string,
  bounds: PageBounds,
  visible: boolean,
): Promise<void> {
  await command('browser_place', { id, bounds, visible })
}

/** Opens an address in the page of a browser tab, and gives the URL that opens. */
export async function navigatePage(
  id: string,
  address: string,
): Promise<string> {
  return z.string().parse(await command('browser_navigate', { id, address }))
}

/** Goes back, forward, or loads the page of a browser tab again. */
export async function stepPage(
  id: string,
  step: 'back' | 'forward' | 'reload',
): Promise<void> {
  await command('browser_history', { id, step })
}

/** Closes the page of a browser tab. */
export async function closePage(id: string): Promise<void> {
  await command('browser_close', { id })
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
  let ended = false
  let stop: (() => void) | undefined
  void listen('browser-navigated', ({ payload }) => {
    const parsed = navigated.safeParse(payload)
    if (parsed.success) listener(parsed.data.id, parsed.data.url)
  }).then((unlisten) => {
    if (ended) unlisten()
    else stop = unlisten
  })
  return () => {
    ended = true
    stop?.()
  }
}
