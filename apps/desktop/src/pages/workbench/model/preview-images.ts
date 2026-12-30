import { queryOptions, skipToken } from '@tanstack/react-query'
import {
  EngineRequestError,
  type LocateLinks,
  type Location,
} from '@/shared/api'
import {
  localImagePaths,
  pathOfUrl,
  type ImageSource,
  type LocalImage,
} from '@/shared/markdown'
import { mediaKind } from './media'
import { engineKeys } from './query-keys'

/** What the read of the state of an image gives: its URL, or its error. */
export interface ImageRead {
  data?: string
  error: Error | null
}

/** The place of a local image, by its URL as the document wrote it. */
export interface ImagePlace {
  written: string
  place: Location
}

/** The local images of a document, each URL once, as the document wrote it. */
export const imagesToFind = (images: readonly ImageSource[]): string[] => [
  ...new Set(localImagePaths(images)),
]

/**
 * Where the local images of a document of a worktree are, as the engine finds
 * them (docs/architecture/files.md, "Paths of links"): only in the worktree
 * of the document, because an image loads with no click. The places that the
 * preview shows stay while the engine finds those of a changed text.
 */
export function imagePlacesQuery(
  engine: string,
  near: { worktree: string; locate: LocateLinks } | undefined,
  path: string,
  written: readonly string[],
) {
  const document = engineKeys.imagePlaces(engine, near?.worktree, path)
  const find = async ({
    worktree,
    locate,
  }: NonNullable<typeof near>): Promise<ImagePlace[]> => {
    const places = await locate({
      base: { kind: 'document', worktree, path },
      paths: written.map(pathOfUrl),
      worktrees: [worktree],
      outside: false,
    })
    return written.map((url, index) => ({
      written: url,
      place: places[index] ?? { kind: 'none' },
    }))
  }
  return queryOptions({
    queryKey: [...document, written],
    queryFn: near && written.length > 0 ? () => find(near) : skipToken,
    placeholderData: (shown, query) =>
      document.every((part, index) => part === query?.queryKey[index])
        ? shown
        : undefined,
  })
}

/** The path of an image in its worktree, also of one with no file yet. */
const pathOf = (place: Location | undefined) =>
  place?.kind === 'worktree' || place?.kind === 'missing'
    ? place.path
    : undefined

/** The files to read for the images: each one once, and only the images. */
export function imagesToRead(places: readonly ImagePlace[]): string[] {
  const paths = places.flatMap(({ place }) => pathOf(place) ?? [])
  return [...new Set(paths)].filter((path) => mediaKind(path) === 'image')
}

/** The part of the reads that the preview needs, in their order. */
export const imageReads = (reads: readonly ImageRead[]): ImageRead[] =>
  reads.map(({ data, error }) => ({ data, error }))

/**
 * What the preview shows for a local image of a document.
 *
 * @param found The place of the image, or the error of its search.
 * @param reads The read of each path of {@link imagesToRead}.
 */
export function localImage(
  written: string,
  found: { place?: Location; error: Error | null },
  reads: ReadonlyMap<string, ImageRead>,
): LocalImage {
  const { place } = found
  if (!place)
    return found.error
      ? { kind: 'missing', problem: 'unreadable', path: written }
      : { kind: 'loading', path: written }
  if (place.kind === 'late')
    return { kind: 'missing', problem: 'unreadable', path: written }
  const path = pathOf(place)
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
