/** The size of an image file, in CSS pixels. */
export interface ImageSize {
  width: number
  height: number
}

/** The size that a document gives an image. */
export interface DocumentSize {
  /** In CSS pixels, or in percent of the line. */
  width?: number | string
  /** In CSS pixels. */
  height?: number
}

/**
 * The box of an image, for its element and for the place that stands for it.
 * With no size of the document, it is the size of the file. With one side,
 * the other side follows the file. With both sides, the image fits inside
 * them (`object-fit: contain`). A box that is wider than its line shrinks
 * (`max-width`), and an `aspectRatio` shrinks its height too.
 *
 * @param file The size of the file, after it loaded once.
 */
export function imageBox(
  { width, height }: DocumentSize,
  file: ImageSize | undefined,
): { width?: number | string; height?: number; aspectRatio?: number } {
  const ratio = file && file.width / file.height
  if (height === undefined)
    return { width: width ?? file?.width, aspectRatio: ratio }
  if (typeof width === 'number') return { width, aspectRatio: width / height }
  if (width !== undefined || !ratio) return { width, height }
  return { width: height * ratio, aspectRatio: ratio }
}
