import { attempt } from './attempts.js'
/** The work of each kind of worker: the same messages, another scope. */
export const listen = (scope) => {
  self.onmessage = async ({ data }) => {
    if (data.kind === 'loop') for (;;);
    const answer = { scope: scope() }
    try {
      if (data.kind === 'chunk') {
        const started = performance.now()
        const chunk = await import('./chunk.js')
        answer.chunk = await chunk.deep()
        answer.features = chunk.features()
        answer.ms = Math.round(performance.now() - started)
      } else if (data.kind === 'attempt')
        answer.ways = await attempt(data.base, data.label)
    } catch (error) {
      answer.error = `${error?.name}: ${error?.message}`
    }
    self.postMessage(answer)
  }
}
