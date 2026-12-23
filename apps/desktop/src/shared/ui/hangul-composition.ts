import type { Terminal } from '@xterm/xterm'
import { flushComposition } from './terminal-composition'

/** A Hangul syllable or jamo, which the Korean IME edits in place. */
const HANGUL = /^[ᄀ-ᇿ㄰-㆏가-힣]+$/

/**
 * Gives xterm.js the composition events of the Korean IME in WebKit.
 *
 * In WKWebView, the IME fires no composition events. It inserts each new syllable
 * as `insertText`, and edits that syllable in place as
 * `insertReplacementText`; each keydown (keyCode 229) comes after its input.
 * xterm.js sends only the `insertText`, so the program gets the first jamo
 * of each syllable (xterm.js issue 6284).
 *
 * The bridge maps these edits to `compositionstart`, `compositionupdate`, and
 * `compositionend` on the textarea of the terminal. xterm.js then shows the
 * syllable at the cursor while it changes, and sends it when the next text
 * comes in, when a key that ends a composition is pressed, or when the
 * terminal loses the focus. It does nothing while the browser fires
 * composition events of its own.
 *
 * Only WebKit needs simulated composition events. In Chromium, the Korean IME
 * fires composition events, and a Hangul `insertText` outside a composition, such as from the
 * emoji panel, is complete text that xterm.js sends at once. A composition
 * that starts there in `beforeinput` also leaves the caret before the text.
 *
 * Call it after `terminal.open`. Return a function to commit before a clipboard read.
 */
export function bridgeHangulComposition(
  terminal: Terminal,
  signal: AbortSignal,
): () => void {
  const host = terminal.element
  const textarea = terminal.textarea
  const view = host?.querySelector('.composition-view')
  const webkit = isWebKit()
  const commit = flushComposition(terminal, webkit, signal)
  if (!host || !textarea || !view || !webkit) return commit ?? (() => {})

  // A composition that the bridge started. xterm.js ends it on a key, and
  // then its composition view is no longer active.
  let started = false
  const composing = () => {
    started &&= view.classList.contains('active')
    return started
  }
  // The text of the composition now.
  let text = ''
  // The browser fires composition events of its own.
  let native = false

  const fire = (type: string, data = '') =>
    textarea.dispatchEvent(new CompositionEvent(type, { data }))

  // Before the change, so that xterm.js reads the start of a composition at
  // the end of the textarea.
  function beforeInput(event: InputEvent) {
    if (event.target !== textarea || native || !event.data) return
    // With preedit outside the page, IBus on WebKitGTK can commit
    // without a compositionstart. Mark the range before the DOM edit
    // so the native compositionend does not send earlier syllables again.
    if (event.inputType === 'insertFromComposition') {
      if (HANGUL.test(event.data) && !composing()) fire('compositionstart')
      return
    }
    if (event.isComposing || event.inputType !== 'insertText') return
    if (HANGUL.test(event.data)) {
      if (composing()) fire('compositionend', text)
      fire('compositionstart')
      started = true
      text = ''
    }
  }

  function input(event: InputEvent) {
    if (event.target !== textarea || native) return
    if (!composing()) return
    if (event.inputType === 'insertText') {
      // xterm.js sends the syllable when the composition ends.
      event.stopImmediatePropagation()
      // A direct edit can add punctuation without a preceding keydown.
      // Include it in the range now that the browser has inserted it.
      // In screen reader mode xterm ignores a separate insertText.
      if (event.data && !HANGUL.test(event.data)) {
        fire('compositionend', text + event.data)
        started = false
        return
      }
      text = event.data ?? ''
      fire('compositionupdate', text)
    } else if (event.inputType === 'insertReplacementText') {
      text = event.data ?? ''
      fire('compositionupdate', text)
    } else if (event.inputType === 'deleteContentBackward') {
      // The IME deleted the syllable: nothing remains to send.
      text = ''
      fire('compositionupdate')
      fire('compositionend')
      started = false
    }
  }

  // Before the blur of xterm.js, which clears the textarea and then tells
  // the program about the focus.
  function blur(event: FocusEvent) {
    if (event.target !== textarea || !composing()) return
    const syllable = text
    fire('compositionend', syllable)
    started = false
    if (!commit && syllable) terminal.input(syllable)
  }

  function nativeComposition(event: CompositionEvent) {
    if (event.isTrusted) native = event.type === 'compositionstart'
  }

  // The capture phase of the host comes before the listeners of xterm.js on
  // the textarea.
  const listeners = [
    ['beforeinput', beforeInput],
    ['input', input],
    ['blur', blur],
    ['compositionstart', nativeComposition],
    ['compositionend', nativeComposition],
  ] as const
  for (const [type, listener] of listeners)
    host.addEventListener(type, listener as EventListener, {
      capture: true,
      signal,
    })
  return commit ?? (() => {})
}

/** Whether the page runs in WebKit: Safari, WKWebView, or WebKitGTK. */
function isWebKit() {
  return navigator.vendor.startsWith('Apple')
}
