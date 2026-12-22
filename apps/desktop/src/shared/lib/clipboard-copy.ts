import { useRef, useState } from 'react'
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
  const reset = () => {
    last.current++
    setCopied(false)
    setFailed(undefined)
  }
  const copy = (text: string) => {
    const attempt = ++last.current
    setFailed(undefined)
    // A web view with no clipboard throws at once: that is a refusal too.
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(
        () => {
          if (attempt === last.current) setCopied(true)
        },
        (error: unknown) => {
          if (attempt !== last.current) return
          setCopied(false)
          setFailed(errorText(error))
        },
      )
  }
  return { copied, failed, copy, reset }
}
