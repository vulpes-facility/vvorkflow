/** The kind of a media file, which picks its viewer. */
export type MediaKind = 'image' | 'video' | 'audio'

/**
 * The media files by their extension: the same list as the scheme `vvfile`
 * of the app core, which answers each other name as an attachment.
 */
const kinds: Record<string, MediaKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  svg: 'image',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  mov: 'video',
  ogv: 'video',
  mp3: 'audio',
  m4a: 'audio',
  aac: 'audio',
  wav: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  flac: 'audio',
}

/** The media kind of a file name, or none for a file that is not media. */
export function mediaKind(path: string): MediaKind | undefined {
  const dot = path.lastIndexOf('.')
  return dot < 0 ? undefined : kinds[path.slice(dot + 1).toLowerCase()]
}
