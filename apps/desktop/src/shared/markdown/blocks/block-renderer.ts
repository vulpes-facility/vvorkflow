/** The colors of a diagram, from the theme of the page. */
export interface DiagramColors {
  dark: boolean
  background?: string
  text?: string
  line?: string
}

/** One block of a document to render: its source and how it shows. */
export type BlockJob =
  | {
      kind: 'math'
      source: string
      /** Whether the formula has a line of its own. */
      display: boolean
    }
  | { kind: 'mermaid'; source: string; colors: DiagramColors }

/** A job for one library. */
export type JobFor<Kind extends BlockJob['kind']> = Extract<
  BlockJob,
  { kind: Kind }
>

/**
 * Why a block shows its source and no picture:
 *
 * - `source`: the library cannot read the source, and `message` tells why.
 * - `limit`: the source or the picture is larger than a limit, which
 *   `message` tells.
 * - `time`: the render took too long.
 * - `stopped`: the window ended during an earlier render of this source.
 * - `failed`: the renderer did not start, or it broke.
 */
export type BlockProblem =
  | { kind: 'problem'; reason: 'source'; message: string }
  | { kind: 'problem'; reason: 'limit'; message: string; beforeLayout?: true }
  | { kind: 'problem'; reason: 'time' | 'stopped' | 'failed' }

/** What a renderer gives for a block: always text, and never elements. */
export type BlockAnswer =
  | {
      kind: 'mathml'
      markup: string
      /** How much work the layout of the formula is (`markupWeight`). */
      weight: number
    }
  | { kind: 'svg'; markup: string }
  | BlockProblem

/**
 * Renders the blocks of the documents, and keeps their answers. One more
 * library is one more kind of job in the worker, and the preview knows only
 * this port.
 */
export interface BlockRenderer {
  /** The answer for a job; the same object until it changes. */
  answer(job: BlockJob): BlockAnswer | undefined
  /** Calls `changed` when the answer for a job changes, until the return. */
  watch(job: BlockJob, changed: () => void): () => void
  /** Asks for the answer of a job. The return takes back a job that waits. */
  request(job: BlockJob): () => void
  /**
   * Lets a job run again after the answer `time` or `failed`, and each job
   * after the answer `stopped`.
   */
  allow(job: BlockJob): void
}
