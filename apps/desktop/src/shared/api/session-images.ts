import { finishSessionImage, stageSessionImage } from './engine'
import type { Platform } from '../lib/platform'

export const maxPasteImageBytes = 16 * 1024 * 1024

export interface ImagePaste {
  signal: AbortSignal
  progress: (percent: number) => void
  /** Check the terminal one last time and quote the name on its host. */
  confirm: (path: string, platform: Platform) => string
}

/**
 * Await each acknowledgement. Only the next unsent byte can start a
 * part, including when the native client sends a smaller part to keep
 * terminal input responsive. Never retry a confirmation with no answer.
 */
export async function pasteSessionImage(
  session: string,
  png: Blob,
  { signal, progress, confirm }: ImagePaste,
): Promise<void> {
  if (!png.size || png.size > maxPasteImageBytes)
    throw new Error('Paste a PNG of 16 MiB or less.')
  let upload: string | undefined
  let offset = 0
  let size = 8192
  try {
    while (offset < png.size) {
      signal.throwIfAborted()
      const bytes = new Uint8Array(
        await png.slice(offset, offset + size).arrayBuffer(),
      )
      signal.throwIfAborted()
      const part = await stageSessionImage(
        session,
        upload,
        offset,
        png.size,
        bytes,
      )
      if (!part.upload || (upload && part.upload !== upload))
        throw new Error('The image upload changed.')
      upload = part.upload
      signal.throwIfAborted()
      const sent = part.received - offset
      if (
        sent <= 0 ||
        sent > bytes.length ||
        Boolean(part.path) !== (part.received === png.size)
      )
        throw new Error('The engine did not confirm the image part.')
      offset = part.received
      // Offer at most the next fourfold growth of the native rate control.
      size = Math.min(sent * 4, 512 * 1024)
      if (part.path) {
        const text = confirm(part.path, part.platform)
        signal.throwIfAborted()
        const ticket = upload
        upload = undefined
        await finishSessionImage(session, ticket, text)
        return
      }
      progress(Math.floor((100 * offset) / png.size))
    }
  } finally {
    // An interrupted connection also releases all of its pending uploads.
    if (upload) await finishSessionImage(session, upload).catch(() => {})
  }
}
