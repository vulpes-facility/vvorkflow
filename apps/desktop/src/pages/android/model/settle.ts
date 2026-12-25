/**
 * Whether the caret of an editor is on the screen, as the last check found
 * it (docs/architecture/android.md, "Text size"). A new text size or height
 * scrolls the text for a frame or two, which is not the choice of the user,
 * so a check in those frames does not count. A new check runs when they end:
 * a scroll of the user in them, also one just before them, is never lost.
 *
 * @param frame - Runs a callback at the next frame, as
 *   `requestAnimationFrame` does.
 */
export function caretGuard(frame: (run: () => void) => void) {
  let shown = true
  let settling = false
  let changes = 0
  return {
    get shown() {
      return shown
    },
    /** Takes the result of a check, unless the frames of a change run. */
    checked(value: boolean) {
      if (!settling) shown = value
    },
    /**
     * Starts the frames of a new size, or starts them again for a change in
     * them. `recheck` runs once, when the frames of the last change end.
     */
    resized(recheck: () => void) {
      settling = true
      const change = ++changes
      frame(() =>
        frame(() => {
          if (change !== changes) return
          settling = false
          recheck()
        }),
      )
    },
  }
}
