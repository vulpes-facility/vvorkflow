import { useCallback, useRef, useState } from 'react'
import { errorText } from './error-text'

/**
 * The state of a Copy button: `copied` after the clipboard took the text,
 * and `failed` with the error of a copy that the clipboard refused. A copy
 * that fails clears `copied`, so the button never shows an earlier copy as
 * the result of the last one. Only the last copy, or a `reset` after it,
 * sets the state.
 */
export function useClipboardCopy() {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState<string>()
  const last = useRef(0)
  const reset = useCallback(() => {
    last.current++
    setCopied(false)
    setFailed(undefined)
  }, [])
  const copy = (text: string) => {
    const attempt = ++last.current
    setFailed(undefined)
    const refuse = (error: unknown) => {
      if (attempt !== last.current) return
      setCopied(false)
      setFailed(errorText(error))
    }
    // Start the write while the click still grants clipboard access.
    // A webview without a clipboard can throw before it gives a promise.
    try {
      void navigator.clipboard.writeText(text).then(() => {
        if (attempt === last.current) setCopied(true)
      }, refuse)
    } catch (error) {
      refuse(error)
    }
  }
  return { copied, failed, copy, reset }
}
