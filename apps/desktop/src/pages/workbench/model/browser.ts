/** The area of a page in the window, in CSS pixels. */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The pages of the browser tabs (`docs/architecture.md`, "Tools", "Browser
 * panel"): child webviews of the window, which the app core places over
 * the tabs.
 */
export interface BrowserSource {
  /** Opens the page of a tab at an address. Rejects an address that is not `http` or `https`. */
  open: (id: string, address: string, bounds: Bounds) => Promise<void>
  /** Places the page of a tab over its area, and shows or hides it. */
  place: (id: string, bounds: Bounds, visible: boolean) => Promise<void>
  /** Opens an address in the page of a tab. Returns the URL that opens. */
  navigate: (id: string, address: string) => Promise<string>
  history: (id: string, step: 'back' | 'forward' | 'reload') => Promise<void>
  /** Closes the page of a tab. */
  close: (id: string) => Promise<void>
  /**
   * Calls `listener` with each new address of a page.
   *
   * @returns The end of the subscription.
   */
  subscribe: (listener: (id: string, url: string) => void) => () => void
}

/** The host of a URL, as the title of its tab, or the URL itself. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/**
 * The requests of one page, which go to the app core one after another, so
 * that the close of a page comes after its open.
 */
export interface PageRequests {
  /** Whether a request has not ended. */
  readonly busy: boolean
  /** Runs `request` after the earlier requests, also after a failed one. */
  run: <T>(request: () => Promise<T>) => Promise<T>
}

export function pageRequests(): PageRequests {
  let last: Promise<unknown> = Promise.resolve()
  let pending = 0
  const settle = () => {
    pending -= 1
  }
  return {
    get busy() {
      return pending > 0
    },
    run<T>(request: () => Promise<T>) {
      pending += 1
      const result = last.then(request)
      last = result.then(settle, settle)
      return result
    },
  }
}
