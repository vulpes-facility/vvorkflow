// A small client of the Chrome DevTools Protocol for the WebView2 of the app
// in the performance baseline (docs/conventions/performance.md), on the port
// of remote debugging that CI opens (.github/scripts/open-webview2-port.ps1).
// It drives only the isolated WebView2 of a run: it never presses a key of
// the system and never takes the foreground.

interface Target {
  type: string
  url: string
  webSocketDebuggerUrl?: string
}

interface Call {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

/**
 * The errors of an evaluation whose document went away, such as at a reload
 * of the page at the start of the app. The evaluation runs again in the next
 * document.
 */
const GONE =
  /Execution context was destroyed|Cannot find (default )?execution context|Inspected target navigated|Promise was collected/

interface Evaluated<T> {
  result: { value?: T }
  exceptionDetails?: { text: string; exception?: { description?: string } }
}

/** The page of the app, through its DevTools connection. */
export class Cdp {
  private next = 1
  private readonly calls = new Map<number, Call>()
  private readonly socket: WebSocket

  private constructor(socket: WebSocket) {
    this.socket = socket
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number
        result?: unknown
        error?: { message: string }
      }
      const call =
        message.id === undefined ? undefined : this.calls.get(message.id)
      if (!call) return
      this.calls.delete(message.id!)
      if (message.error) call.reject(new Error(message.error.message))
      else call.resolve(message.result)
    })
    socket.addEventListener('close', () => {
      for (const call of this.calls.values())
        call.reject(new Error('The DevTools connection closed.'))
      this.calls.clear()
    })
  }

  /** The page of the app on `port`, once it shows the app. */
  static async connect(port: number): Promise<Cdp> {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2000),
    })
    const targets = (await response.json()) as Target[]
    const page = targets.find(
      (target) =>
        target.type === 'page' &&
        target.webSocketDebuggerUrl &&
        /^(https?|tauri):/.test(target.url),
    )
    if (!page?.webSocketDebuggerUrl)
      throw new Error('The app shows no page yet.')
    const socket = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener(
        'error',
        () => reject(new Error('The DevTools connection failed.')),
        { once: true },
      )
    })
    return new Cdp(socket)
  }

  /** Sends a command, which fails after `timeout` ms without an answer. */
  send<T = unknown>(method: string, params: object = {}, timeout = 60_000) {
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id)
        reject(new Error(`${method} got no answer in ${timeout} ms.`))
      }, timeout)
      this.calls.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /**
   * Evaluates `expression` in the page, awaits its promise, and returns its
   * value. When the document goes away first, it evaluates the expression
   * again in the next document, until `timeout` ms have passed.
   */
  async evaluate<T>(expression: string, timeout = 60_000): Promise<T> {
    const deadline = Date.now() + timeout
    for (;;) {
      try {
        return await this.evaluateOnce<T>(
          expression,
          Math.max(1000, deadline - Date.now()),
        )
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !GONE.test(error.message) ||
          Date.now() > deadline
        )
          throw error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }

  /** Runs `source` in each new document of the page, before its scripts. */
  async onNewDocument(source: string) {
    await this.send('Page.enable')
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source })
  }

  private async evaluateOnce<T>(expression: string, timeout: number) {
    const answer = await this.send<Evaluated<T>>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeout,
    )
    if (answer.exceptionDetails)
      throw new Error(
        answer.exceptionDetails.exception?.description ??
          answer.exceptionDetails.text,
      )
    return answer.result.value as T
  }

  close() {
    this.socket.close()
  }
}
