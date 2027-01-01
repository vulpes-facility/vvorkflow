import type { BlockProblem } from '../blocks/block-renderer'

/** The text that tells why a block shows its source and no picture. */
export function problemText(problem: BlockProblem): string {
  switch (problem.reason) {
    case 'source':
    case 'limit':
      return problem.message
    case 'time':
      return 'It took too long.'
    case 'stopped':
      return 'The window ended while it was drawn, so it is not drawn again.'
    case 'failed':
      return 'It cannot be drawn.'
  }
}

/** Whether the user can ask for the same source again. */
export const canRetry = ({ reason }: BlockProblem) =>
  reason === 'time' || reason === 'stopped' || reason === 'failed'
