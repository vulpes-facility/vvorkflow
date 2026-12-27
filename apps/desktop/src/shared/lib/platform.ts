/** The desktop platforms that the window chrome adapts to. */
export type Platform = 'macos' | 'windows' | 'linux'

/**
 * Reads the platform from a user agent string.
 *
 * @returns `macos` for WKWebView, `windows` for WebView2, and `linux` for all other agents, such as WebKitGTK.
 */
export function detectPlatform(userAgent: string): Platform {
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'macos'
  if (/Windows/.test(userAgent)) return 'windows'
  return 'linux'
}

/**
 * Whether the primary modifier of a click or a key is down: Command on
 * macOS, and Ctrl on the other systems. With `alone`, the other one of the
 * two is up too.
 */
export function primaryModifier(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>,
  mac: boolean,
  alone = false,
): boolean {
  const [primary, other] = mac
    ? [event.metaKey, event.ctrlKey]
    : [event.ctrlKey, event.metaKey]
  return primary && !(alone && other)
}
