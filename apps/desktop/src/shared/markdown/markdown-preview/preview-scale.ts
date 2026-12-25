import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type RefObject,
} from 'react'
import { readPixelToken } from '@/shared/lib'

/** The type sizes of the preview, which its scale multiplies. */
const sizes = ['xs', 'sm', 'lg', 'xl', '2xl'] as const

/**
 * The type of a preview at `scale`: its font sizes times the scale, and line
 * heights as ratios of the font sizes, so that the lines grow with the text.
 * The sizes of the theme take the place of the tokens inside the preview;
 * the spaces, the images and the targets keep their sizes.
 */
export function scaledType(scale: number): CSSProperties | undefined {
  if (scale === 1) return undefined
  const style: Record<string, string> = {}
  for (const size of sizes) {
    const font = readPixelToken(`--vv-text-${size}`, 14)
    const leading = readPixelToken(`--vv-leading-${size}`, font * 1.4)
    style[`--vv-text-${size}`] = `${font * scale}px`
    style[`--vv-leading-${size}`] = String(leading / font)
  }
  return style as CSSProperties
}

/**
 * Keeps the block at the top of a scaled preview at the top when its scale
 * changes, as the reader left it. Answers the function that the preview
 * calls when it scrolls.
 */
export function useReadingPlace(
  region: RefObject<HTMLElement | null>,
  scale: number | undefined,
) {
  const place = useRef<{ block: Element; offset: number; scale: number }>(
    undefined,
  )
  function remember() {
    const node = region.current
    if (!node || scale === undefined) return
    const top = node.getBoundingClientRect().top
    const blocks = node.querySelector('article')?.children ?? []
    for (const block of blocks) {
      const box = block.getBoundingClientRect()
      if (box.bottom > top) {
        place.current = { block, offset: box.top - top, scale }
        return
      }
    }
  }
  useLayoutEffect(() => {
    const node = region.current
    const last = place.current
    if (!node || !last || scale === undefined || last.scale === scale) return
    if (!last.block.isConnected) return
    // A block that starts above the top keeps the same part of its text.
    const offset = last.offset * (scale / last.scale)
    const top = node.getBoundingClientRect().top
    node.scrollBy(0, last.block.getBoundingClientRect().top - top - offset)
    place.current = { ...last, offset, scale }
  }, [region, scale])
  return remember
}
