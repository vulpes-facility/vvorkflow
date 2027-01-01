// The worker of `WorkerRenderer`. The first import takes the network and each
// other way out from the scope, before the code of a library runs.
import { policyHolds } from './lock-down'
import type { BlockAnswer, BlockJob } from './block-renderer'
import type { WorkerMessage } from './worker-renderer'

const tell = (message: WorkerMessage) => self.postMessage(message)

/** Loads the library of a job, and gives the function that renders it. */
async function load(
  job: BlockJob,
): Promise<() => BlockAnswer | Promise<BlockAnswer>> {
  if (!(await policyHolds)) throw new Error('The worker has no policy.')
  if (job.kind === 'math') {
    const { renderMath } = await import('./math')
    return () => renderMath(job)
  }
  if (job.kind === 'dot') {
    const { renderDot } = await import('./dot')
    return () => renderDot(job)
  }
  const { loadDiagram } = await import('./mermaid-diagram')
  return loadDiagram(job)
}

self.onmessage = async ({ data }: MessageEvent<BlockJob>) => {
  let answer: BlockAnswer = { kind: 'problem', reason: 'failed' }
  try {
    const render = await load(data)
    tell({ kind: 'started' })
    answer = await render()
  } catch {
    // The library broke or did not load, which the first answer tells.
  }
  tell({ kind: 'done', answer })
}
