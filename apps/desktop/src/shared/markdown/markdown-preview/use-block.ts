import { useEffect, useState, useSyncExternalStore } from 'react'
import type { BlockAnswer, BlockJob } from '../blocks/block-renderer'
import { usePreview } from './preview-context'

/** The source of a block, which is the text of its element. */
export const textOf = (children: React.ReactNode) =>
  typeof children === 'string' ? children : ''

/** The state of a block of a document. */
interface Block {
  /** Whether the scroll area of the block is near the visible part. */
  near: boolean
  /** The answer for the source of now; undefined while it is not there. */
  answer?: BlockAnswer
  /** Renders again after the answer `time`, `stopped` or `failed`. */
  retry: () => void
}

/**
 * Asks for the answer of a block when it is near the visible part of the
 * preview.
 *
 * @param element The place of the block, which the preview watches.
 * @param waits Whether the block does not ask now.
 */
export function useBlock(
  job: BlockJob,
  element: Element | null,
  waits = false,
): Block {
  const { blocks, nearness } = usePreview()
  const [near, setNear] = useState(!nearness)
  useEffect(
    () => (element ? nearness?.watch(element, setNear) : undefined),
    [element, nearness],
  )
  const answer = useSyncExternalStore(
    (changed) => blocks.watch(job, changed),
    () => blocks.answer(job),
  )
  const asks = near && answer === undefined && !waits
  useEffect(() => (asks ? blocks.request(job) : undefined), [blocks, job, asks])
  return { near, answer, retry: () => blocks.allow(job) }
}
