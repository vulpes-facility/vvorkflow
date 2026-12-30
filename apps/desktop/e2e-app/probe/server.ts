import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A server on the loopback address that records each request of the check. */
export async function probeServer() {
  const hits: string[] = []
  const server = createServer((request, response) => {
    hits.push((request.url ?? '').replace('/hit/', ''))
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Content-Type', 'text/javascript')
    response.end('export const remote = 1')
  })
  server.on('upgrade', (request, socket) => {
    hits.push((request.url ?? '').replace('/hit/', ''))
    socket.destroy()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return {
    hits,
    port,
    base: `http://127.0.0.1:${port}`,
    close: () => server.close(),
  }
}

export function print(name: string, result: unknown, hits: string[]) {
  console.log(`PROBE ${name}\n${JSON.stringify(result)}`)
  console.log(`PROBE ${name} HITS ${JSON.stringify([...new Set(hits)])}`)
}
