// The Edit menu remembers the focused element. A remote terminal must
// read its own clipboard formats during this action, before any later key.
const commands = new WeakMap<HTMLElement, () => void>()

export function bindEditPaste(
  input: HTMLTextAreaElement,
  run: () => void,
  signal: AbortSignal,
) {
  commands.set(input, run)
  signal.addEventListener(
    'abort',
    () => {
      if (commands.get(input) === run) commands.delete(input)
    },
    { once: true },
  )
}

export function terminalEditPaste(input: HTMLElement) {
  return commands.get(input)
}
