import { shortcutKeys, strokesOf, type Platform } from '../lib'
import { Kbd, KbdGroup } from './kbd'

/**
 * The keys of a shortcut such as `mod+shift+p`, as the platform shows them,
 * and the presses of a chord such as `mod+k mod+o` one after the other.
 */
export function Shortcut({
  keys,
  platform,
}: {
  keys: string
  platform: Platform
}) {
  const strokes = strokesOf(keys).map((stroke, index) => (
    <KbdGroup key={index}>
      {shortcutKeys(stroke, platform).map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </KbdGroup>
  ))
  return strokes.length === 1 ? (
    strokes[0]
  ) : (
    <span className="inline-flex items-center gap-2">{strokes}</span>
  )
}
