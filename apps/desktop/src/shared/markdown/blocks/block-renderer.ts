/** The colors and the font of a diagram, which come from the design tokens. */
export interface DiagramTheme {
  dark: boolean
  font: string
  colors: Readonly<Record<string, string>>
}

/** One block of a document to render: its source and how it shows. */
export type BlockJob =
  | { kind: 'mermaid'; source: string; theme: DiagramTheme }
  | { kind: 'math'; source: string; display: boolean }

/** Why a block shows its source and no picture. */
export type BlockProblem =
  /** The library refuses the source; the message has its reason. */
  | { kind: 'problem'; reason: 'source'; message: string }
  /** The source is larger than a limit, or its render took too long. */
  | { kind: 'problem'; reason: 'limit'; message: string }
  /** The app does not show this type of diagram. */
  | { kind: 'problem'; reason: 'type'; message: string }
  /** The window ended during an earlier render of this source. */
  | { kind: 'problem'; reason: 'stopped' }
  /** The renderer did not start, or it failed. */
  | { kind: 'problem'; reason: 'failed' }

/** What a renderer gives for a block, always as text and never as elements. */
export type BlockAnswer =
  | { kind: 'svg'; svg: string; width: number; height: number }
  | { kind: 'mathml'; markup: string }
  | BlockProblem

/**
 * Renders the blocks of the documents. A second library for diagrams is one
 * more kind of job in the worker, and changes nothing for the preview.
 */
export interface BlockRenderer {
  /**
   * @param signal Ends the wait of a job that did not start.
   * @returns The answer, or undefined for a job that ended before its start.
   */
  render(job: BlockJob, signal: AbortSignal): Promise<BlockAnswer | undefined>
}
