import type { Terminal } from '@xterm/xterm'

export type Send = (data: string, binary: boolean) => void

/**
 * The check of a pasted text when its turn comes: the text to send, or a
 * promise of it, which is undefined when the user cancels the paste.
 * `bracketed` is the bracketed paste mode of the program at that time. The
 * queue aborts `signal` when it drops the paste before the answer.
 */
export type PasteCheck = (
  text: string,
  bracketed: boolean,
  signal: AbortSignal,
) => string | Promise<string | undefined>

/** The clipboard is read during the gesture. Start network I/O only
 * when the paste reaches the front of the input queue. */
export interface PasteUpload {
  bytes: number
  lostFocus: () => void
  send: (signal: AbortSignal, confirm: () => void) => Promise<void>
}

// A clipboard read starts during the user gesture. Only its delivery waits
// for earlier reads. Keep subsequent input (especially Enter) behind it.
// `filter` gives the text that each paste sends.
export function orderedPaste(
  terminal: Terminal,
  signal: AbortSignal,
  send: Send,
  commit: () => void,
  filter: (text: string) => string = (text) => text,
  failed?: (error: unknown) => void,
) {
  type Read = {
    text?: string
    upload?: PasteUpload
    bytes: number
    check?: PasteCheck
  }
  type Input = { data: string; binary: boolean; bytes: number }
  const queue: (Read | Input)[] = []
  let pasting = false
  // The check of the first paste asks the user, whose answer has the focus.
  let asking: AbortController | undefined
  // Unlike the warning dialog, a transfer never owns the focus.
  let transfer:
    | { controller: AbortController; upload: PasteUpload; confirming: boolean }
    | undefined
  let imageBytes = 0
  let waitingBytes = 0
  const encoder = new TextEncoder()
  // The terminal and its own menu share pending clipboard reads.
  // A second Paste may start before the first read finishes.
  let menu: HTMLElement | null = null
  const input = terminal.textarea!
  function focusMenu(element: HTMLDivElement | null) {
    menu = element
    element?.focus({ preventScroll: true })
  }
  const inMenu = (target: EventTarget | null) =>
    target instanceof Node && menu?.contains(target)
  function cancel() {
    asking?.abort()
    asking = undefined
    transfer?.controller.abort()
    transfer = undefined
    imageBytes = 0
    waitingBytes = 0
    queue.length = 0
    document.removeEventListener('focusin', followFocus)
  }
  function fail(error: unknown) {
    cancel()
    failed?.(error)
  }
  function disconnected() {
    if (queue.length)
      fail(
        new Error(
          'The terminal connection changed. Check the input before pasting again.',
        ),
      )
  }
  function interrupt() {
    if (!transfer || transfer.confirming || composing()) return false
    cancel()
    return true
  }
  function followFocus(event: FocusEvent) {
    if (event.target === input) queueMicrotask(drain)
    else if (!inMenu(event.target)) blur()
  }
  input.addEventListener(
    'blur',
    (event) => {
      if (!inMenu(event.relatedTarget)) blur()
    },
    { signal },
  )
  function blur() {
    if (asking) return
    const pending = transfer
    cancel()
    if (pending && !pending.confirming) pending.upload.lostFocus()
  }
  window.addEventListener('blur', blur, { signal })
  signal.addEventListener('abort', cancel, { once: true })

  // Bound the data held behind an unresolved read. The session enforces
  // its own byte budget when the input reaches it.
  function reserve(bytes: number) {
    waitingBytes += bytes
    if (waitingBytes <= 1024 * 1024) return true
    fail(new Error('The terminal input queue is full. Paste less text.'))
    return false
  }

  const composing = () =>
    terminal.element?.querySelector('.composition-view.active')
  function drain() {
    if (asking || transfer || inMenu(document.activeElement)) return
    if (
      document.activeElement !== terminal.textarea ||
      terminal.options.disableStdin
    )
      return cancel()
    // A later edit owns the textarea until it ends. terminal.paste
    // would clear it, so wait for xterm's next onData (even a cancel).
    if (composing()) return
    let count = 0
    for (const item of queue) {
      if ('data' in item) send(item.data, item.binary)
      else {
        if (item.upload) {
          start(item, item.upload)
          break
        }
        if (item.text === undefined || !checked(item, item.text)) break
        // terminal.paste emits onData synchronously, with bracketed paste
        // and newline conversion according to the program's current mode.
        // An empty text sends nothing with no bracketed paste. With it, the
        // program gets the markers, as in Windows Terminal, and can read an
        // image of the clipboard.
        const text = filter(item.text)
        pasting = true
        try {
          if (text || terminal.modes.bracketedPasteMode) terminal.paste(text)
        } finally {
          pasting = false
        }
      }
      waitingBytes -= item.bytes
      count++
    }
    queue.splice(0, count)
    if (!queue.length) document.removeEventListener('focusin', followFocus)
  }

  function start(item: Read, upload: PasteUpload) {
    const controller = new AbortController()
    const current = { controller, upload, confirming: false }
    transfer = current
    const timeout = setTimeout(() => {
      if (transfer === current)
        fail(
          new Error(
            'Image paste timed out. Check the terminal before pasting again.',
          ),
        )
    }, 180_000)
    const stop = () => clearTimeout(timeout)
    controller.signal.addEventListener('abort', stop, { once: true })

    function confirm() {
      if (
        transfer !== current ||
        queue[0] !== item ||
        document.activeElement !== input ||
        terminal.options.disableStdin ||
        !terminal.modes.bracketedPasteMode ||
        composing()
      )
        throw new Error('The terminal changed. Paste the image again.')
      // Once confirmation is on the wire, the program can receive the
      // image. A later Escape belongs to the program.
      current.confirming = true
    }
    void upload.send(controller.signal, confirm).then(
      () => {
        stop()
        if (transfer !== current) return
        transfer = undefined
        imageBytes -= upload.bytes
        queue.shift()
        drain()
      },
      (error: unknown) => {
        if (transfer === current) fail(error)
      },
    )
  }

  /**
   * Runs the check of the first paste, once. False while the user answers
   * its question: the answer to paste lets the next drain paste it, when
   * the focus is back in the terminal, and a cancel drops the paste and the
   * input behind it.
   */
  function checked(item: Read, text: string) {
    const { check } = item
    if (!check) return true
    item.check = undefined
    const ask = new AbortController()
    const result = check(text, terminal.modes.bracketedPasteMode, ask.signal)
    if (typeof result === 'string') {
      item.text = result
      return true
    }
    asking = ask
    // A cancel of the queue aborts the question, and its late answer stays
    // unused.
    const answer = (answered: string | undefined) => {
      if (asking !== ask) return
      asking = undefined
      if (!queue.includes(item)) return
      if (answered === undefined) return cancel()
      item.text = answered
      if (document.activeElement === input) drain()
    }
    void result.then(answer, () => answer(undefined))
    return false
  }

  const write: Send = (data, binary) => {
    if (pasting || !queue.length) return send(data, binary)
    const bytes = binary ? data.length : encoder.encode(data).length
    if (!reserve(bytes)) return
    const last = queue.at(-1)!
    if ('data' in last && last.binary === binary) {
      last.data += data
      last.bytes += bytes
    } else queue.push({ data, binary, bytes })
    const first = queue[0]
    if (!('data' in first) && (first.text !== undefined || first.upload))
      queueMicrotask(drain)
  }

  /**
   * Pastes the text of `read` in the order of the input, after its `check`
   * when there is one.
   */
  function paste(
    read: () => Promise<string | PasteUpload>,
    check?: PasteCheck,
  ) {
    if (terminal.options.disableStdin) return
    if (failed && queue.length >= 32)
      return fail(new Error('Too many pastes are waiting.'))
    terminal.focus()
    commit()
    const item: Read = { bytes: 0, check }
    if (!queue.length) document.addEventListener('focusin', followFocus)
    queue.push(item)
    void read()
      .then((text) => {
        if (!queue.includes(item)) return
        if (typeof text !== 'string') {
          imageBytes += text.bytes
          if (imageBytes > 32 * 1024 * 1024)
            return fail(new Error('Too many images are waiting.'))
          item.upload = text
          return drain()
        }
        if (item !== queue[0] || composing()) {
          item.bytes = encoder.encode(text).length
          if (!reserve(item.bytes)) return
        }
        item.text = text
        drain()
      })
      .catch((error: unknown) => {
        if (queue.includes(item)) fail(error)
      })
  }
  return { paste, write, focusMenu, interrupt, disconnected, blur }
}
