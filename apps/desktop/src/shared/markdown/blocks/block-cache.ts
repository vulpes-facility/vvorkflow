import type { BlockAnswer, BlockJob } from './block-renderer'

/** The most characters that the cache keeps, as sources and as answers. */
const cacheLimit = 8_000_000

const keys = new WeakMap<BlockJob, string>()

/**
 * Two blocks with the same source and options are one job. The preview makes
 * a new job on each change, but reads its answer many times during a scroll.
 */
export function keyOf(job: BlockJob): string {
  let key = keys.get(job)
  if (key === undefined) {
    key = JSON.stringify(job)
    keys.set(job, key)
  }
  return key
}

/**
 * The last answers of the window, so that a block does not flicker when the
 * text around it changes, and a scroll back renders nothing again.
 */
export class BlockCache {
  private readonly answers = new Map<string, BlockAnswer>()
  private readonly limit: number
  private size = 0

  constructor(limit = cacheLimit) {
    this.limit = limit
  }

  get(key: string): BlockAnswer | undefined {
    return this.answers.get(key)
  }

  set(key: string, answer: BlockAnswer) {
    this.delete(key)
    this.answers.set(key, answer)
    this.size += sizeOf(key, answer)
    // The first ones are the oldest.
    for (const [old, value] of this.answers) {
      if (this.size <= this.limit) return
      this.answers.delete(old)
      this.size -= sizeOf(old, value)
    }
  }

  delete(key: string) {
    const answer = this.answers.get(key)
    if (!answer) return
    this.answers.delete(key)
    this.size -= sizeOf(key, answer)
  }
}

function sizeOf(key: string, answer: BlockAnswer): number {
  return key.length + ('markup' in answer ? answer.markup.length : 0)
}
