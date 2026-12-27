import { windowFocusEvent, type TerminalSession } from '@/shared/api'

/**
 * Keep the local fit separate from the grid that the engine reports.
 * A report alone must never resize the session back. Otherwise two visible
 * terminals of different sizes would keep resizing each other.
 */
export function terminalFit(
  session: Pick<TerminalSession, 'resize'>,
  canSend: () => boolean,
) {
  let fit:
    { columns: number; rows: number; width: number; height: number } | undefined
  let needsFit = false

  // Reuse the last measurement. Typing needs no layout read, and a burst of
  // input before the engine answers needs at most one request.
  function activate() {
    if (!fit || !needsFit || !canSend()) return
    needsFit = false
    const { columns, rows, width, height } = fit
    session.resize?.(columns, rows, { width, height })
  }

  return {
    measure(columns: number, rows: number, width: number, height: number) {
      if (
        fit &&
        fit.columns === columns &&
        fit.rows === rows &&
        fit.width === width &&
        fit.height === height
      )
        return
      fit = { columns, rows, width, height }
      needsFit = true
      activate()
    },
    reported(columns: number, rows: number) {
      needsFit = fit?.columns !== columns || fit.rows !== rows
    },
    activate,
  }
}

/** Focus can return to the window without moving to another element. */
export function watchTerminalFocus(
  input: EventTarget | undefined,
  page: EventTarget & { defaultView: EventTarget | null; hidden: boolean },
  activate: () => void,
  signal: AbortSignal,
) {
  const options = { signal }
  input?.addEventListener('focus', activate, options)
  page.defaultView?.addEventListener('focus', activate, options)
  page.defaultView?.addEventListener(windowFocusEvent, activate, options)
  page.addEventListener(
    'visibilitychange',
    () => {
      if (!page.hidden) activate()
    },
    options,
  )
}
