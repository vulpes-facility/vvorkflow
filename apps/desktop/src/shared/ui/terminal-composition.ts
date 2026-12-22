import type { Terminal } from '@xterm/xterm'

/**
 * xterm.js 6.1 delays both the end offset and the send by one timer. A
 * following key can flush the old range, and blur clears the textarea.
 * Chromium has applied the edit by compositionend, so use xterm's immediate
 * path with the current range, before either action can erase the text.
 * xterm's timer also took a character that the IME inserts right after the
 * syllable, so send that insert here as well.
 *
 * The public API cannot flush or position the input. Keep both calls here
 * and fall back to xterm if its implementation changes. See the Chromium
 * burst and focus tests in terminal-composition.spec.ts.
 */
interface CompositionHelper {
  isComposing: boolean
  _compositionPosition: { start: number; end: number }
  _compositionSuffix: string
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
    typeof helper._finalizeComposition !== 'function'
  )
    return undefined

  let managed = false
  // The IME can end a syllable with the key of a character that it then
  // inserts outside a composition, such as a digit or a period. That key is
  // still down, so xterm drops the insert as the input of a key it handled.
  let ended = false
  const start = (event: CompositionEvent) => {
    ended = false
    // In WebKit take only edits from the Hangul bridge. Other IMEs there
    // have different ordering between compositionend and the DOM edit.
    managed = !webkit || !event.isTrusted
    if (!managed) return
    // A Process key (229) can precede compositionstart. Its fallback timer
    // must not emit the same change after the whole composition has ended.
    window.clearTimeout(helper._textareaChangeTimer)
    helper._textareaChangeTimer = undefined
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
    if (!managed) return
    sync()
    // Still consume a late compositionend after a paste or blur. A
    // second xterm send could then include the next edit.
    if (event?.type === 'compositionend') {
      event.stopImmediatePropagation()
      managed = false
      // Chromium marks the compositionend of a commit as untrusted.
      ended = !webkit
    }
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
    if (!ended || event.target !== textarea || inputType !== 'insertText')
      return
    if (!data || helper.isComposing) return
    event.stopImmediatePropagation()
    terminal.input(data)
  }
  const release = () => {
    ended = false
  }
  const options = { capture: true, signal }
  textarea.addEventListener('compositionstart', start, options)
  textarea.addEventListener('compositionend', finish, options)
  textarea.addEventListener('blur', finish, options)
  // Capture on the host comes before the listeners of xterm on the textarea.
  terminal.element?.addEventListener('keydown', release, options)
  terminal.element?.addEventListener('keydown', sync, options)
  terminal.element?.addEventListener('keyup', release, options)
  terminal.element?.addEventListener('input', insert, options)
  terminal.element?.addEventListener('paste', finish, options)
  return () => finish()
}
