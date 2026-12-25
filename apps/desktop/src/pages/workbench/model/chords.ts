import type { Platform } from '@/shared/lib'
import { chord, type KeyPress } from './shortcuts'

/** The keys that only modify another key, which a chord waits through. */
const modifierKeys = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'])

/**
 * What a keydown does to the keys of the window
 * (docs/architecture/workbench.md, "Commands and input"):
 *
 * - `pass`: the key is not a key of the window, and goes on to its target.
 * - `key`: the key of a command, also the two presses of a chord, which the
 *   window takes when the command runs from the target.
 * - `wait`: the first press of a chord, which the window takes, and then
 *   waits for the second press.
 * - `hold`: a modifier while a chord waits, which goes on, or a repeat of
 *   the first press, which the window takes (`take`); the chord still
 *   waits.
 * - `cancel`: the end of the wait with no command, by Escape or by a key of
 *   no chord, which the window takes. An IME composition ends the wait and
 *   keeps its key (`take` false).
 */
export type ChordStep =
  | { kind: 'pass' }
  | { kind: 'key'; key: string }
  | { kind: 'wait'; first: string }
  | { kind: 'hold'; take: boolean }
  | { kind: 'cancel'; take: boolean }

/**
 * The step of a keydown, by the keyboard rule (`chord`), as in VS Code.
 *
 * @param waiting The first press of the chord that waits, or none.
 * @param runs Whether a key, as `chord` gives it, runs a command from the
 *   target of the key, which comes first: a key of the terminal only, such
 *   as Command+K, runs in a terminal and starts a chord elsewhere.
 * @param starts Whether a key is the first press of a chord.
 */
export function chordStep(
  event: KeyPress & { repeat?: boolean },
  platform: Platform,
  waiting: string | undefined,
  runs: (key: string) => boolean,
  starts: (key: string) => boolean,
): ChordStep {
  if (waiting !== undefined) {
    if (modifierKeys.has(event.key)) return { kind: 'hold', take: false }
    if (event.repeat) return { kind: 'hold', take: true }
    if (event.isComposing || event.keyCode === 229)
      return { kind: 'cancel', take: false }
    const second =
      event.key === 'Escape' ? undefined : chord(event, platform, true)
    return second
      ? { kind: 'key', key: `${waiting} ${second}` }
      : { kind: 'cancel', take: true }
  }
  const key = chord(event, platform)
  if (!key) return { kind: 'pass' }
  if (runs(key)) return { kind: 'key', key }
  if (!event.repeat && starts(key)) return { kind: 'wait', first: key }
  return { kind: 'pass' }
}
