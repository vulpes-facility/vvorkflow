import type { BlockJob } from './block-renderer'

const key = 'vvorkflow.markdown.renders'

/** A short number for a text (FNV-1a, two times), which does not tell it. */
function hashOf(text: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    first = Math.imul(first ^ unit, 0x01000193)
    second = Math.imul(second ^ unit, 0x01000193) + index
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`
}

/** Keep the original formula marks. Each diagram language has its own. */
function markOf(job: BlockJob): string {
  const hash = hashOf(job.source)
  return job.kind === 'math' ? hash : `${job.kind}:${hash}`
}

/**
 * Keeps a mark of each render that runs, so that a source that ends the
 * window does not end it again at each start: the app opens its tabs again.
 * A mark has no source text and goes when the block shows or
 * fails. A mark that is there when the window starts tells of a window that
 * ended during the render, also by a close or a reload of the user, so the
 * block then waits for the user, who starts it with a button.
 */
export class RenderGuard {
  private readonly storage?: Pick<Storage, 'getItem' | 'setItem'>
  private readonly stopped: Set<string>

  constructor(storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    this.storage = storage
    this.stopped = new Set(this.read())
  }

  /** Whether the window ended during an earlier render of `job`. */
  stops(job: BlockJob): boolean {
    return this.stopped.size > 0 && this.stopped.has(markOf(job))
  }

  /**
   * Lets each source run again, because the user asked for one: a close in the
   * middle of a document can leave the marks of more than one good block.
   */
  forget() {
    this.stopped.clear()
  }

  /**
   * Marks a render of `job` that starts, and gives the function that takes
   * the mark away.
   */
  enter(job: BlockJob): () => void {
    const mark = markOf(job)
    this.write([...new Set([...this.read(), mark])])
    return () => this.write(this.read().filter((other) => other !== mark))
  }

  private read(): string[] {
    try {
      const marks: unknown = JSON.parse(this.storage?.getItem(key) ?? '[]')
      return Array.isArray(marks)
        ? marks.filter((mark) => typeof mark === 'string')
        : []
    } catch {
      return []
    }
  }

  private write(marks: string[]) {
    try {
      // More marks than windows can have at one time are of no use.
      this.storage?.setItem(key, JSON.stringify(marks.slice(-100)))
    } catch {
      // A full or a closed storage keeps no mark.
    }
  }
}
