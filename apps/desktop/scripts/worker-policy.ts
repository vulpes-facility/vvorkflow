// The content security policy of the block worker on the development server and
// the preview server of Vite, as the app core gives it to the built app
// (src-tauri/src/worker_policy.rs). The worker renders nothing without it.
import { readFileSync } from 'node:fs'
import type { Connect, Plugin } from 'vite'

const policy = readFileSync(
  new URL('../src-tauri/block-worker.csp', import.meta.url),
  'utf8',
).trim()

const add: Connect.NextHandleFunction = (request, response, next) => {
  if (/\/block-worker[^/]*$/.test(request.url?.split('?')[0] ?? ''))
    response.setHeader('Content-Security-Policy', policy)
  next()
}

/** A Vite plugin that adds the policy to the script of the block worker. */
export const workerPolicy: Plugin = {
  name: 'vvorkflow-worker-policy',
  configureServer: (server) => void server.middlewares.use(add),
  configurePreviewServer: (server) => void server.middlewares.use(add),
}
