import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { Session } from './webdriver.ts'

test('a ready WebView2 cannot start a session after the app exits', async (t) => {
  const app = spawn(process.execPath, [
    '-e',
    'process.stdin.once("data", () => process.exit(42))',
  ])
  t.after(() => {
    if (app.exitCode === null) app.kill()
  })
  const exit = once(app, 'exit')
  let sessions = 0
  const server = createServer(async (request, response) => {
    if (request.url === '/json/version') {
      if (app.exitCode === null) {
        app.stdin.end('stop')
        await exit
      }
      response.end('{}')
      return
    }
    if (request.method === 'POST' && request.url === '/session') sessions++
    response.end(JSON.stringify({ value: { sessionId: 'ready' } }))
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const port = String(address.port)
  const driver = `http://127.0.0.1:${port}`
  await assert.rejects(
    Session.attachWebView(driver, port, app),
    /App exited before WebView2 was ready \(42\)/,
  )
  assert.equal(sessions, 0)

  // The updater can start the app without a child handle.
  await Session.attachWebView(driver, port)
  assert.equal(sessions, 1)
})
