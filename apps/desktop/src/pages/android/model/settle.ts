/**
 * Whether the caret of an editor is on the screen, as the last check found
 * it (docs/architecture/android.md, "Text size"). A new text size or height
 * scrolls the text for a frame or two, so a check in those frames waits: the
 * last one counts when they end, and a new change drops it, because it
 * measured the size before. A scroll of the user in those frames is not lost,
 * and the next change still sees the caret as it was before the last one.
 *
 * @param frame - Runs a callback at the next frame, as
 *   `requestAnimationFrame` does.
 */
export function caretGuard(frame: (run: () => void) => void) {
  let shown = true
  let waiting: boolean | undefined
  let settling = false
  let changes = 0
  return {
    get shown() {
      return shown
    },
    /** Takes the result of a check, or keeps it while a change settles. */
    checked(value: boolean) {
      if (settling) waiting = value
      else shown = value
    },
    /** Starts the frames of a new size, also while an earlier one settles. */
    resized() {
      settling = true
      waiting = undefined
      const change = ++changes
      frame(() =>
        frame(() => {
          // Only the end of the last change counts.
          if (change !== changes) return
          settling = false
          if (waiting !== undefined) shown = waiting
          waiting = undefined
        }),
      )
    },
  }
}
