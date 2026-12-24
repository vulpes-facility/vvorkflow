import type { Terminal } from '@xterm/xterm'

/**
 * xterm.js 6.1 delays both the end offset and the send by one timer. A
 * following key can flush the old range, and blur clears the textarea.
 * Chromium has applied the edit by compositionend, so use xterm's immediate
 * path with the current range, before either action can erase the text.
 * A key that the IME processes has keyCode 229 (UI Events). xterm sends the
 * text that such a key inserts outside a composition only from a timer that
 * compares the textarea, and Android can deliver the insert after that timer.
 * Send each such insert here once, at its input event, and stop the timer.
 *
 * The public API cannot flush or position the input. Keep both calls here
 * and fall back to xterm if its implementation changes. See the Chromium
 * burst and focus tests in terminal-composition.spec.ts, and the keys after
 * a commit in android-ime.spec.ts.
 */
interface CompositionHelper {
  isComposing: boolean
  _compositionPosition: { start: number; end: number }
  _compositionSuffix: string
  _isSendingComposition: boolean
  _textareaChangeTimer?: number
  _finalizeComposition: (wait: boolean) => void
}

export function flushComposition(
  terminal: Terminal,
  webkit: boolean,
  signal: AbortSignal,
): (() => void) | undefined {
  const { textarea } = terminal
  const core = (
    terminal as unknown as {
      _core?: {
        _compositionHelper?: CompositionHelper
        _syncTextArea?: () => void
      }
    }
  )._core
  // xterm starts the textarea off screen until a cursor move or resize.
  // Use its own cell metrics and its guards for scrollback and composition.
  // Capture focus before xterm reports it to the program and before focusin.
  if (textarea && typeof core?._syncTextArea === 'function') {
    const placeInput = core._syncTextArea.bind(core)
    placeInput()
    textarea.addEventListener('focus', placeInput, { capture: true, signal })
  }
  const helper = core?._compositionHelper
  if (
    !textarea ||
    typeof helper?.isComposing !== 'boolean' ||
    typeof helper._compositionPosition?.start !== 'number' ||
    typeof helper._compositionPosition.end !== 'number' ||
    typeof helper._compositionSuffix !== 'string' ||
    typeof helper._isSendingComposition !== 'boolean' ||
    typeof helper._finalizeComposition !== 'function'
  )
    return undefined

  let managed = false
  // The IME processes the key that is down (keyCode 229), such as a space,
  // a digit, or a period that also ends a syllable. While that key is down,
  // xterm takes its insert for the input of a key that it handled. Its gate
  // (`_keyDownSeen`) changes at the same keydown and keyup as this flag, so
  // when a focus loss takes the keyup, both stay set, and this path still
  // sends the next insert once. A reset on blur would lose that insert.
  let processed = false
  const stopTimer = () => {
    window.clearTimeout(helper._textareaChangeTimer)
    helper._textareaChangeTimer = undefined
  }
  const start = (event: CompositionEvent) => {
    // In WebKit take only edits from the Hangul bridge. Other IMEs there
    // have different ordering between compositionend and the DOM edit.
    managed = !webkit || !event.isTrusted
    if (!managed) return
    // A Process key (229) can precede compositionstart. Its fallback timer
    // must not emit the same change after the whole composition has ended.
    stopTimer()
  }
  // A composition event comes only inside a composition (UI Events). If the
  // IME updates a composition after xterm ended it, such as after a commit
  // before a key, start one at the caret before the update edits the
  // textarea. The range then excludes the text that xterm already sent.
  const update = () => {
    if (!helper.isComposing)
      textarea.dispatchEvent(new CompositionEvent('compositionstart'))
  }
  const sync = () => {
    if (!managed || !helper.isComposing) return
    const range = helper._compositionPosition
    const suffix = helper._compositionSuffix
    const end = textarea.value.endsWith(suffix)
      ? textarea.value.length - suffix.length
      : textarea.selectionEnd
    range.end = Math.max(range.start, end)
  }
  const finish = (event?: Event) => {
    const end = event?.type === 'compositionend'
    // Consume a compositionend that comes after xterm ended the composition,
    // such as at a commit before a key, a paste, or a blur. xterm has sent
    // its text, and a second send could include the next edit.
    if (end && (managed || !helper.isComposing))
      event?.stopImmediatePropagation()
    if (!managed) return
    sync()
    if (end) managed = false
    if (!helper.isComposing) return
    if (event?.type === 'paste') event.preventDefault()
    const range = helper._compositionPosition
    if (event instanceof CompositionEvent && event.data === '')
      range.end = range.start
    helper._finalizeComposition(false)
    // A pointer paste starts an asynchronous read. Release the browser's
    // composition range now so the next edit can start during that read.
    if (!event) textarea.value = ''
  }
  const insert = (event: Event) => {
    const { inputType, data } = event as InputEvent
    if (!processed || event.target !== textarea || inputType !== 'insertText')
      return
    // xterm sends the text of its own composition.
    if (!data || helper.isComposing || helper._isSendingComposition) return
    event.stopImmediatePropagation()
    stopTimer()
    terminal.input(data)
  }
  const press = (event: KeyboardEvent) => {
    processed = event.keyCode === 229
    sync()
  }
  const release = () => {
    processed = false
  }
  const options = { capture: true, signal }
  textarea.addEventListener('compositionstart', start, options)
  textarea.addEventListener('compositionupdate', update, options)
  textarea.addEventListener('compositionend', finish, options)
  textarea.addEventListener('blur', finish, options)
  // Capture on the host comes before the listeners of xterm on the textarea.
  terminal.element?.addEventListener('keydown', press, options)
  terminal.element?.addEventListener('keyup', release, options)
  terminal.element?.addEventListener('input', insert, options)
  terminal.element?.addEventListener('paste', finish, options)
  return () => finish()
}
