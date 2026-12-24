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

// A clipboard read starts during the user gesture. Only its delivery waits
// for earlier reads. Keep subsequent input (especially Enter) behind it.
// `filter` gives the text that each paste sends.
export function orderedPaste(
  terminal: Terminal,
  signal: AbortSignal,
  send: Send,
  commit: () => void,
  filter: (text: string) => string = (text) => text,
) {
  type Read = { text?: string; bytes: number; check?: PasteCheck }
  type Input = { data: string; binary: boolean; bytes: number }
  const queue: (Read | Input)[] = []
  let pasting = false
  // The check of the first paste asks the user, whose answer has the focus.
  let asking: AbortController | undefined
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
    waitingBytes = 0
    queue.length = 0
    document.removeEventListener('focusin', followFocus)
  }
  function followFocus(event: FocusEvent) {
    if (event.target === input) queueMicrotask(drain)
    else if (!asking && !inMenu(event.target)) cancel()
  }
  input.addEventListener(
    'blur',
    (event) => {
      if (!asking && !inMenu(event.relatedTarget)) cancel()
    },
    { signal },
  )
  window.addEventListener(
    'blur',
    () => {
      if (!asking) cancel()
    },
    { signal },
  )
  signal.addEventListener('abort', cancel, { once: true })

  // Bound the data held behind an unresolved read. The session enforces
  // its own byte budget when the input reaches it.
  function reserve(bytes: number) {
    waitingBytes += bytes
    if (waitingBytes <= 1024 * 1024) return true
    cancel()
    return false
  }

  const composing = () =>
    terminal.element?.querySelector('.composition-view.active')
  function drain() {
    if (asking || inMenu(document.activeElement)) return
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
    if ('text' in first && first.text !== undefined) queueMicrotask(drain)
  }

  /**
   * Pastes the text of `read` in the order of the input, after its `check`
   * when there is one.
   */
  function paste(read: () => Promise<string>, check?: PasteCheck) {
    if (terminal.options.disableStdin) return
    terminal.focus()
    commit()
    const item: Read = { bytes: 0, check }
    if (!queue.length) document.addEventListener('focusin', followFocus)
    queue.push(item)
    void read()
      .then((text) => {
        if (!queue.includes(item)) return
        if (item !== queue[0] || composing()) {
          item.bytes = encoder.encode(text).length
          if (!reserve(item.bytes)) return
        }
        item.text = text
        drain()
      })
      .catch(() => {
        if (queue.includes(item)) cancel()
      })
  }
  return { paste, write, focusMenu }
}
