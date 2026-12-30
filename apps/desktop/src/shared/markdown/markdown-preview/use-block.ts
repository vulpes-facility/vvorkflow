import { useEffect, useState, useSyncExternalStore } from 'react'
import type { BlockAnswer, BlockJob } from '../blocks/block-renderer'
import { usePreview } from './preview-context'

/** The state of a block of a document. */
interface Block {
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
 */
export function useBlock(job: BlockJob, element: Element | null): Block {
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
  const missing = answer === undefined
  useEffect(
    () => (near && missing ? blocks.request(job) : undefined),
    [blocks, job, near, missing],
  )
  return { answer, retry: () => blocks.allow(job) }
}
