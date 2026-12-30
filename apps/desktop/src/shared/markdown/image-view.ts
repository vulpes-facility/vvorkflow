import type { ImageSource } from './markdown-urls'

/** Why the host has no URL for a local image. */
export type ImageProblem =
  /** No file is at the path. */
  | 'notFound'
  /**
   * The system does not let the engine read the file, or a symbolic link at
   * the path leads out of the worktree: the engine gives one error for both.
   */
  | 'denied'
  /** Each other failure of the read, such as a folder at the path. */
  | 'unreadable'
  /** The path leaves the worktree of the document. */
  | 'outside'
  /** The type of the file is not an image that the preview shows. */
  | 'unsupported'

/**
 * The answer of the host for a local image. `path` is the path where the
 * host looked, or the path as the document wrote it when it looked nowhere.
 */
export type LocalImage =
  | { kind: 'url'; url: string; path: string }
  | { kind: 'loading'; path: string }
  | { kind: 'missing'; problem: ImageProblem; path: string }

/** What the place of an image shows. `label` is its path, host or scheme. */
export type ImageView =
  | { kind: 'image'; url: string; label: string }
  /** The host still looks for the image. */
  | { kind: 'loading'; label: string }
  /** The reason why the image does not show. */
  | { kind: 'problem'; reason: string; label: string }

const reasons: Record<ImageProblem, string> = {
  notFound: 'Not found',
  denied: 'Read not permitted',
  unreadable: 'Cannot be read',
  outside: 'Outside the worktree',
  unsupported: 'Unsupported image type',
}

/** What the view of an image reads from its preview. */
export interface ImageHost {
  touch: boolean
  remoteImages: boolean
  resolveImage?: (path: string) => LocalImage
}

/** What the place of an image shows before its element loads the URL. */
export function imageView(source: ImageSource, host: ImageHost): ImageView {
  if (source.kind === 'blocked')
    return {
      kind: 'problem',
      reason: 'Blocked address',
      label: `${source.scheme}:`,
    }
  if (source.kind === 'remote')
    return host.remoteImages
      ? { kind: 'image', url: source.url, label: source.host }
      : {
          kind: 'problem',
          reason: host.touch
            ? 'Remote images do not load here'
            : 'Remote image not allowed yet',
          label: source.host,
        }
  const local = host.resolveImage?.(source.path)
  if (!local)
    return {
      kind: 'problem',
      reason: 'The document is outside the worktrees',
      label: source.path,
    }
  switch (local.kind) {
    case 'url':
      return { kind: 'image', url: local.url, label: local.path }
    case 'loading':
      return { kind: 'loading', label: local.path }
    case 'missing':
      return {
        kind: 'problem',
        reason: reasons[local.problem],
        label: local.path,
      }
  }
}

/**
 * Why the element of an image failed to load its URL. The page does not
 * learn the cause: the app core also refuses a whole file of more than
 * 64 MiB, and the content security policy stops a remote image that is not
 * `https`.
 */
export function loadFailure(source: ImageSource): string {
  if (source.kind !== 'remote')
    return 'Cannot be decoded, or larger than 64 MiB'
  return source.url.startsWith('https:')
    ? 'Remote image did not load'
    : 'Blocked address, only https images load'
}
