import { EngineRequestError } from '@/shared/api'
import {
  localImagePaths,
  pathInWorktree,
  type ImageSource,
  type LocalImage,
} from '@/shared/markdown'
import { mediaKind } from './media'

/** What the read of the state of an image gives: its URL, or its error. */
export interface ImageRead {
  data?: string
  error: Error | null
}

/**
 * The files that a Markdown document shows as local images: each path in the
 * worktree once, and only those that the preview can show.
 */
export function imagesToRead(
  document: string,
  images: readonly ImageSource[],
): string[] {
  const paths = localImagePaths(images)
    .map((written) => pathInWorktree(document, written))
    .filter((path): path is string => path !== undefined)
  return [...new Set(paths)].filter((path) => mediaKind(path) === 'image')
}

/** The part of the reads that the preview needs, in their order. */
export const imageReads = (reads: readonly ImageRead[]): ImageRead[] =>
  reads.map(({ data, error }) => ({ data, error }))

/**
 * Finds a local image of a document in the reads of its worktree.
 *
 * @param reads The read of each path of {@link imagesToRead}.
 */
export function localImage(
  document: string,
  written: string,
  reads: ReadonlyMap<string, ImageRead>,
): LocalImage {
  const path = pathInWorktree(document, written)
  if (path === undefined)
    return { kind: 'missing', problem: 'outside', path: written }
  if (mediaKind(path) !== 'image')
    return { kind: 'missing', problem: 'unsupported', path }
  const { data: url, error } = reads.get(path) ?? { error: null }
  const code = error instanceof EngineRequestError ? error.code : undefined
  // An engine that is away, or a file that changes during the read, keeps the
  // image that shows: another read follows.
  const passes = code === 'unavailable' || code === 'conflict'
  if (url !== undefined && (!error || passes)) return { kind: 'url', url, path }
  if (!error) return { kind: 'loading', path }
  switch (code) {
    case 'notFound':
      return { kind: 'missing', problem: 'notFound', path }
    case 'permissionDenied':
      return { kind: 'missing', problem: 'denied', path }
    default:
      return { kind: 'missing', problem: 'unreadable', path }
  }
}
