import type { BlockRenderer } from './block-renderer'
import { RenderGuard } from './render-guard'
import { WorkerRenderer } from './worker-renderer'

/** The storage of the app; undefined where a page has none. */
function storage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

let renderer: BlockRenderer | undefined

/** The renderer of the window, which starts no worker before the first job. */
export function windowRenderer(): BlockRenderer {
  return (renderer ??= new WorkerRenderer(
    () =>
      new Worker(new URL('./block-worker.ts', import.meta.url), {
        type: 'module',
      }),
    new RenderGuard(storage()),
  ))
}
