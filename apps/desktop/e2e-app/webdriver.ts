// A small client of the W3C WebDriver protocol, for the tests of the real
// app through `tauri-driver` (docs/conventions/tooling.md). It sends each
// command with `fetch`, so the tests need no package of their own.

/** The key of an element in the answers of WebDriver. */
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'

/** Keys of WebDriver, for `Session.keys` and `Element.type`. */
export const Key = {
  enter: '',
  control: '',
  shift: '',
  escape: '',
} as const

interface Answer<T> {
  value: T
}

async function command<T>(
  url: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    // A command that the driver never answers fails the test, and does not
    // hold it.
    signal: AbortSignal.timeout(60_000),
  })
  const answer = (await response.json()) as Answer<T>
  // A WebDriver error has a status out of 2xx; a value of a script can have
  // any shape.
  if (!response.ok) {
    const failure = answer.value as { error?: string; message?: string }
    throw new Error(
      `${method} ${url}: ${failure?.error ?? response.status} ${failure?.message ?? ''}`,
    )
  }
  return answer.value
}

/** An element of the page of the app. */
export class Element {
  readonly session: Session
  readonly id: string

  constructor(session: Session, id: string) {
    this.session = session
    this.id = id
  }

  private url(path: string) {
    return `${this.session.url}/element/${this.id}${path}`
  }

  click(): Promise<void> {
    return command(this.url('/click'), 'POST', {})
  }

  /** Types `text` into the element, as the keys of a keyboard. */
  type(text: string): Promise<void> {
    return command(this.url('/value'), 'POST', { text })
  }

  text(): Promise<string> {
    return command(this.url('/text'), 'GET')
  }
}

/** A session of WebDriver: one start of the app, until `close`. */
export class Session {
  readonly url: string

  private constructor(url: string) {
    this.url = url
  }

  /**
   * Starts the app at `application` with `args`, through the driver at
   * `driver`, such as `http://127.0.0.1:4444`.
   */
  static async start(
    driver: string,
    application: string,
    args: string[] = [],
  ): Promise<Session> {
    // The WebDriver of Edge drives WebView2 itself; `tauri-driver` takes the
    // options of Tauri on Linux.
    const alwaysMatch =
      process.platform === 'win32'
        ? {
            browserName: 'webview2',
            'ms:edgeOptions': { binary: application, args, webviewOptions: {} },
          }
        : { browserName: 'wry', 'tauri:options': { application, args } }
    const started = await command<{ sessionId: string }>(
      `${driver}/session`,
      'POST',
      { capabilities: { alwaysMatch } },
    )
    return new Session(`${driver}/session/${started.sessionId}`)
  }

  /** Closes the app. */
  close(): Promise<void> {
    return command(this.url, 'DELETE')
  }

  /** Runs `script` in the page, with `args`, and gives its value back. */
  run<T>(script: string, ...args: unknown[]): Promise<T> {
    return command(`${this.url}/execute/sync`, 'POST', { script, args })
  }

  /** Runs an async `script`, which calls its last argument with its value. */
  runAsync<T>(script: string, ...args: unknown[]): Promise<T> {
    return command(`${this.url}/execute/async`, 'POST', { script, args })
  }

  /** The first element of a CSS selector, or none. */
  async find(selector: string): Promise<Element | undefined> {
    const found = await command<Record<string, string>[]>(
      `${this.url}/elements`,
      'POST',
      { using: 'css selector', value: selector },
    )
    const id = found[0]?.[ELEMENT]
    return id === undefined ? undefined : new Element(this, id)
  }

  /** The first element of a CSS selector whose text has `text`, or none. */
  async findText(selector: string, text: string): Promise<Element | undefined> {
    const found = await this.run<Record<string, string> | null>(
      `return [...document.querySelectorAll(arguments[0])].find((element) => element.textContent.includes(arguments[1])) ?? null`,
      selector,
      text,
    )
    const id = found?.[ELEMENT]
    return id === undefined ? undefined : new Element(this, id)
  }

  /** Waits until a CSS selector finds an element, within `timeout` ms. */
  async wait(selector: string, timeout = 20_000): Promise<Element> {
    return until(() => this.find(selector), `${selector} shows`, timeout)
  }

  /**
   * Presses keys together and lets them go, such as `[Key.control,
   * Key.shift, 't']`.
   */
  keys(chord: string[]): Promise<void> {
    return command(`${this.url}/actions`, 'POST', {
      actions: [
        {
          type: 'key',
          id: 'keyboard',
          actions: [
            ...chord.map((value) => ({ type: 'keyDown', value })),
            ...chord.toReversed().map((value) => ({ type: 'keyUp', value })),
          ],
        },
      ],
    })
  }
}

/**
 * Calls `check` until it gives a value, within `timeout` ms.
 *
 * @throws {Error} With `what` when the time ends first.
 */
export async function until<T>(
  check: () => Promise<T | undefined | null | false>,
  what: string,
  timeout = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeout
  let last: unknown
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch (thrown) {
      last = thrown
    }
    if (Date.now() > deadline)
      throw new Error(`Timed out: ${what}${last ? ` (${String(last)})` : ''}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}
