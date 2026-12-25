/**
 * Whether the caret of an editor is on the screen, as the last check found
 * it, around the changes of the size of the editor: its line height or its
 * height (docs/architecture/android.md, "Text size").
 *
 * A new size scrolls the text for a frame or two, so a check in those frames
 * waits: the last one counts when they end, and a new size drops it, because
 * it measured the size before. A check of a size that the editor has not
 * taken yet does not count either: the text moved under the caret, not the
 * user. So a scroll of the user in those frames is not lost, and quick sizes,
 * as the steps of a pinch, still see the caret as it was before each one.
 *
 * @param frame - Runs a callback at the next frame, as
 *   `requestAnimationFrame` does.
 */
export function caretGuard(frame: (run: () => void) => void) {
  let size = ''
  let shown = true
  let waiting: boolean | undefined
  let settling = false
  let changes = 0
  return {
    get shown() {
      return shown
    },
    /** Takes the result of a check of the caret at a size of the editor. */
    checked(value: boolean, at: string) {
      if (size !== '' && at !== size) return
      if (settling) waiting = value
      else shown = value
    },
    /**
     * Takes the size of the editor after it measured itself. A size other
     * than the first and the last starts its frames, also while an earlier
     * size settles, and returns true.
     */
    sized(at: string) {
      if (at === size) return false
      const first = size === ''
      size = at
      if (first) return false
      settling = true
      waiting = undefined
      const change = ++changes
      frame(() =>
        frame(() => {
          // Only the end of the last size counts.
          if (change !== changes) return
          settling = false
          if (waiting !== undefined) shown = waiting
          waiting = undefined
        }),
      )
      return true
    },
  }
}
