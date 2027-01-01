import { classifyAddress, normalizeUrl } from '../lib/paths/web-address'

/** How the preview treats the source of an image. */
export type ImageSource =
  /**
   * `http`, `https`, or protocol-relative: it needs the network, and the user
   * must allow it. `url` is canonical: the preview loads exactly this URL, and
   * `host` is the host of this URL.
   */
  | { kind: 'remote'; url: string; host: string }
  /** A path of the document, which the host resolves to a URL. */
  | { kind: 'local'; path: string }
  /** Any other scheme, or a form that has two readings: it never loads. */
  | { kind: 'blocked'; scheme: string }

/**
 * Sorts the source of an image by the rule of the addresses
 * (`classifyAddress`). No other scheme loads.
 */
export function classifyImageSource(source: string): ImageSource {
  const address = classifyAddress(source)
  switch (address.kind) {
    case 'relative':
      return { kind: 'local', path: source }
    case 'scheme':
      return { kind: 'blocked', scheme: address.scheme }
    default:
      return address
  }
}

/** How the preview treats the target of a link. */
export type LinkTarget =
  /** `#id`: the preview scrolls to the id inside itself. */
  | { kind: 'anchor'; id: string }
  /**
   * A remote address, at its canonical URL, a `mailto` address, or a relative
   * path: the host decides what it does.
   */
  | { kind: 'open'; url: string }
  /** Any other scheme, such as `javascript:`, `vbscript:`, or `data:`, or a form with two readings: it is not a link. */
  | { kind: 'blocked' }

/**
 * Sorts the target of a link by the rule of the addresses
 * (`classifyAddress`), as the source of an image. Of the other schemes,
 * only `mailto` opens, when the caller allows mail.
 */
export function classifyLinkTarget(href: string, allowMail = true): LinkTarget {
  const url = normalizeUrl(href)
  if (url.startsWith('#')) {
    // The fragment decodes once.
    try {
      return { kind: 'anchor', id: decodeURIComponent(url.slice(1)) }
    } catch {
      return { kind: 'anchor', id: url.slice(1) }
    }
  }
  const address = classifyAddress(href)
  switch (address.kind) {
    case 'remote':
      return { kind: 'open', url: address.url }
    case 'relative':
      return { kind: 'open', url: href }
    case 'scheme':
      return allowMail && address.scheme === 'mailto'
        ? { kind: 'open', url: href }
        : { kind: 'blocked' }
    default:
      return { kind: 'blocked' }
  }
}

/**
 * Counts the remote images of a document. The preview shows its control to
 * allow them only when the count is more than zero.
 */
export function countRemoteImages(images: readonly ImageSource[]): number {
  return images.filter((source) => source.kind === 'remote').length
}

/** The paths of the local images of a document, as it wrote them. */
export function localImagePaths(images: readonly ImageSource[]): string[] {
  return images.flatMap((source) =>
    source.kind === 'local' ? [source.path] : [],
  )
}

/**
 * The path of a relative URL that a document wrote for a link or an image:
 * decoded, with no query and no fragment. The engine alone finds where it
 * leads (docs/architecture/files.md, "Paths of links").
 */
export function pathOfUrl(url: string): string {
  const path = url.split(/[?#]/)[0] ?? ''
  try {
    return decodeURIComponent(path)
  } catch {
    // A path that is not percent-encoded stays as it is.
    return path
  }
}
