/**
 * Removes what a browser removes before it reads a URL: leading and trailing
 * control characters and spaces, and tabs and line breaks inside. A backslash
 * before the query or the fragment counts as a slash, as in a browser for
 * `http` and `https`; the query and the fragment keep theirs. Without this,
 * `java\tscript:` and `\\host\a.png` would pass a check that a browser then
 * reads differently.
 */
export function normalizeUrl(url: string): string {
  const trimmed = url
    // oxlint-disable-next-line no-control-regex
    .replace(/^[\u0000- ]+|[\u0000- ]+$/g, '')
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0009\u000a\u000d]/g, '')
  const end = trimmed.search(/[?#]/)
  const split = end === -1 ? trimmed.length : end
  return trimmed.slice(0, split).replaceAll('\\', '/') + trimmed.slice(split)
}

/**
 * A decoded copy of a URL, once, for the checks only: `java%09script:` shows
 * its scheme there. The Markdown parser escapes spaces, tabs, and backslashes
 * of a destination, so a hostile form arrives escaped. The URL that loads
 * never comes from this copy, because a decode changes a valid URL
 * (`a%23b` is not `a#b`). A text that does not decode stays as it is.
 */
function probeOf(url: string): string {
  try {
    return normalizeUrl(decodeURIComponent(url))
  } catch {
    return normalizeUrl(url)
  }
}

/** The lowercase scheme of a URL, or undefined for a relative URL. */
function schemeOf(url: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase()
}

/**
 * The shared rule for links in terminal output and links and images in Markdown
 * (`docs/conventions/design.md`, "Markdown preview and media viewer", rule 2).
 *
 * - A remote address has the form `http://host/…`, `https://host/…`, or
 *   `//host/…`. It is made canonical once, with the URL parser, and only that
 *   URL loads or opens. A protocol-relative address gets `https`, because the
 *   scheme of the page is not the scheme of the document.
 * - A form with two readings is blocked: `http` or `https` with no `//` (such
 *   as `https:picture.png`, which a browser reads as a path of the page), an
 *   address with a user name or a password, and a scheme or a remote form
 *   that shows only after a decode.
 * - An address with another scheme, such as `mailto:`, `data:` or
 *   `javascript:`, is for the caller to allow or to block.
 * - An address with no scheme and no leading `//` is a relative path.
 */
type Address =
  | { kind: 'remote'; url: string; host: string }
  | { kind: 'blocked'; scheme: string }
  | { kind: 'scheme'; scheme: string }
  | { kind: 'relative' }

const webScheme = /^https?:\/\//i

export function classifyAddress(source: string): Address {
  const url = normalizeUrl(source)
  const probe = probeOf(source)
  const scheme = schemeOf(url)
  const isRemote = (value: string) =>
    webScheme.test(value) || value.startsWith('//')
  // A scheme, or a remote form, that shows only after a decode is hidden.
  if (schemeOf(probe) !== scheme || isRemote(probe) !== isRemote(url))
    return { kind: 'blocked', scheme: schemeOf(probe) ?? 'https' }
  if (isRemote(url)) {
    try {
      const absolute = (value: string) =>
        new URL(value.startsWith('//') ? `https:${value}` : value)
      const parsed = absolute(url)
      if (
        parsed.username ||
        parsed.password ||
        !parsed.host ||
        absolute(probe).host !== parsed.host
      )
        return { kind: 'blocked', scheme: parsed.protocol.slice(0, -1) }
      // The path and the query stay as the document wrote them.
      return { kind: 'remote', url: parsed.href, host: parsed.host }
    } catch {
      return { kind: 'blocked', scheme: scheme ?? 'https' }
    }
  }
  if (scheme === 'http' || scheme === 'https')
    return { kind: 'blocked', scheme }
  return scheme ? { kind: 'scheme', scheme } : { kind: 'relative' }
}

/** Only an explicit web address can be a web link in a terminal. */
export function webUrl(text: string): string | undefined {
  if (!webScheme.test(text)) return
  const address = classifyAddress(text)
  if (address.kind === 'remote') return address.url
}
