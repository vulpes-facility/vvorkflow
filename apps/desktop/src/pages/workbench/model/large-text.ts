import type { ReadRange } from './files'

/** Use fixed byte positions for direct jumps. Back up at most three bytes
 * for a UTF-8 scalar, or one for CRLF, on either side of each boundary. */
export const PART_SIZE = 64 * 1024
const overlap = 3

export interface TextPart {
  index: number
  count: number
  start: number
  end: number
  size: number
  revision: string
  content: string
}

export class FileChanged extends Error {}
export class OutsideFile extends Error {}

export class NotText extends Error {
  constructor() {
    super('This part of the file is not UTF-8 text.')
  }
}

function boundary(bytes: Uint8Array, offset: number) {
  if (offset === bytes.length) return offset
  if (bytes[offset] === 10 && bytes[offset - 1] === 13) return offset - 1
  let at = offset
  while (at > 0 && (bytes[at]! & 0xc0) === 0x80) at--
  if (offset - at > overlap) throw new NotText()
  return at
}

function decode(bytes: Uint8Array) {
  if (bytes.includes(0)) throw new NotText()
  try {
    // Preserve U+FEFF, including at the start of any later part.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    )
  } catch {
    throw new NotText()
  }
}

/** Only a fresh read or a jump to the current end can take a new revision.
 * Never pin the result of a size probe. A log can grow between requests. */
export async function readTextPart(
  read: ReadRange,
  index: number,
  revision?: string,
  last = false,
): Promise<TextPart> {
  let latest: TextPart | undefined
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const part = await readAt(read, index, revision)
      if (!last || part.index === part.count - 1 || revision !== undefined)
        return part
      // If a log grows by a full part per read, show the most recent
      // consistent part and let the user jump again.
      latest = part
      index = part.count - 1
    } catch (error) {
      if (revision !== undefined) throw error
      if (attempt === 2) {
        if (latest && error instanceof FileChanged) return latest
        throw error
      }
      if (error instanceof FileChanged) continue
      if (!(error instanceof OutsideFile) || index === 0) throw error
      const { size } = await read({ offset: 0, length: 0 })
      const end = Math.max(0, Math.ceil(size / PART_SIZE) - 1)
      if (end >= index) throw error
      index = end
    }
  }
  if (latest) return latest
  throw new FileChanged()
}

async function readAt(
  read: ReadRange,
  index: number,
  revision?: string,
): Promise<TextPart> {
  const from = index * PART_SIZE
  if (!Number.isSafeInteger(from) || !Number.isInteger(index) || index < 0)
    throw new Error('Invalid part number.')
  const offset = Math.max(0, from - overlap)
  const length = from - offset + PART_SIZE + 1
  const part = await read({ offset, length, revision })
  const { size, bytes } = part
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    bytes.length !== Math.max(0, Math.min(size - offset, length)) ||
    (revision !== undefined && part.revision !== revision)
  )
    throw new Error('The file changed. Reload the file to continue.')
  const count = Math.max(1, Math.ceil(size / PART_SIZE))
  if (index >= count)
    throw new OutsideFile('This part is no longer in the file.')
  const left = boundary(bytes, from - offset)
  const right = boundary(
    bytes,
    Math.min(bytes.length, from + PART_SIZE - offset),
  )
  return {
    index,
    count,
    size,
    revision: part.revision,
    start: offset + left,
    end: offset + right,
    content: decode(bytes.subarray(left, right)),
  }
}
