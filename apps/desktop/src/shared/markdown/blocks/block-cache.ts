import type { BlockAnswer, BlockJob } from './block-renderer'

/** The most characters that the cache keeps, as sources and as answers. */
const cacheLimit = 8_000_000

/** The name of a job: two blocks with the same source are one job. */
export const keyOf = (job: BlockJob) => JSON.stringify(job)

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
  return key.length + (answer.kind === 'mathml' ? answer.markup.length : 0)
}
