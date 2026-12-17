import type { Terminal } from '@xterm/xterm'

/**
 * xterm.js 6.1 delays both the end offset and the send by one timer. A
 * following key can flush the old range, and blur clears the textarea.
 * Chromium has applied the edit by compositionend, so use xterm's immediate
 * path with the current range, before either action can erase the text.
 *
 * The public API has no flush. Keep this access to CompositionHelper here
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
): (() => void) | undefined {
  const { textarea } = terminal
  const helper = (
    terminal as unknown as {
      _core?: { _compositionHelper?: CompositionHelper }
    }
  )._core?._compositionHelper
  if (
    !textarea ||
    typeof helper?.isComposing !== 'boolean' ||
    typeof helper._compositionPosition?.start !== 'number' ||
    typeof helper._compositionPosition.end !== 'number' ||
    typeof helper._compositionSuffix !== 'string' ||
    typeof helper._finalizeComposition !== 'function'
  )
    return undefined

  let active = false
  const start = (event: CompositionEvent) => {
    // In WebKit take only edits from the Hangul bridge. Other IMEs there
    // have different ordering between compositionend and the DOM edit.
    active = !webkit || !event.isTrusted
    if (!active) return
    // A Process key (229) can precede compositionstart. Its fallback timer
    // must not emit the same change after the whole composition has ended.
    window.clearTimeout(helper._textareaChangeTimer)
    helper._textareaChangeTimer = undefined
  }
  const sync = () => {
    if (!active || !helper.isComposing) return
    const range = helper._compositionPosition
    const suffix = helper._compositionSuffix
    const end = textarea.value.endsWith(suffix)
      ? textarea.value.length - suffix.length
      : textarea.selectionEnd
    range.end = Math.max(range.start, end)
  }
  const finish = (event: Event) => {
    // A key or blur can already have sent this composition. In that case
    // compositionend must not schedule a second send.
    if (!active) return
    if (event.type === 'compositionend') {
      event.stopImmediatePropagation()
    }
    sync()
    active = false
    if (!helper.isComposing) return
    const range = helper._compositionPosition
    if (event instanceof CompositionEvent && event.data === '')
      range.end = range.start
    helper._finalizeComposition(false)
  }
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  textarea.addEventListener('compositionstart', start, options)
  textarea.addEventListener('compositionend', finish, options)
  textarea.addEventListener('blur', finish, options)
  terminal.element?.addEventListener('keydown', sync, options)
  return () => controller.abort()
}
