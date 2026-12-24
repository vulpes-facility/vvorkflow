import { parseMarkdown, type MarkdownDocument } from './markdown-document'

/** A text that the worker parses. */
export interface ParseRequest {
  id: number
  text: string
  /** Goes before each id of the tree (`parseMarkdown`). */
  prefix: string
}

/** The answer of the worker to one request. */
export interface ParseAnswer {
  id: number
  document: MarkdownDocument
}

/** The part of a `Worker` that the parser uses, which a test can replace. */
export interface ParseWorker {
  postMessage(request: ParseRequest): void
  onmessage: ((event: MessageEvent<ParseAnswer>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

/**
 * Parses the Markdown texts of the window in one worker, so that a key never
 * waits for a parse: the main thread only renders the tree that comes back.
 * The worker starts with the first text. When it cannot start, or fails,
 * each waiting text and each later one parses on the main thread.
 */
export class MarkdownParser {
  private readonly start: () => ParseWorker | undefined
  /** The worker; null after it failed, undefined before the first text. */
  private worker?: ParseWorker | null
  private last = 0
  private readonly waiting = new Map<
    number,
    { request: ParseRequest; done: (document: MarkdownDocument) => void }
  >()

  constructor(start: () => ParseWorker | undefined) {
    this.start = start
  }

  parse(text: string, prefix: string): Promise<MarkdownDocument> {
    const worker = this.connect()
    if (!worker)
      return Promise.resolve().then(() => parseMarkdown(text, prefix))
    const request = { id: (this.last += 1), text, prefix }
    return new Promise((done) => {
      this.waiting.set(request.id, { request, done })
      worker.postMessage(request)
    })
  }

  private connect(): ParseWorker | null {
    if (this.worker !== undefined) return this.worker
    let worker: ParseWorker | undefined
    try {
      worker = this.start()
    } catch {
      worker = undefined
    }
    if (worker) {
      worker.onmessage = ({ data }) => {
        this.waiting.get(data.id)?.done(data.document)
        this.waiting.delete(data.id)
      }
      worker.onerror = () => this.fail()
    }
    this.worker = worker ?? null
    return this.worker
  }

  private fail() {
    this.worker = null
    for (const { request, done } of this.waiting.values())
      done(parseMarkdown(request.text, request.prefix))
    this.waiting.clear()
  }
}

/** The parser of the window. */
export const markdownParser = new MarkdownParser(() =>
  typeof Worker === 'undefined'
    ? undefined
    : new Worker(new URL('./markdown-worker.ts', import.meta.url), {
        type: 'module',
      }),
)
