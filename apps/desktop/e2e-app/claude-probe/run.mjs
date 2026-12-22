// Temporary probe: how the interactive Claude Code CLI starts, reports and
// stops the monitors of a plugin, also across an exit and a resume and a
// /clear. Claude Code runs in a pseudo-terminal and talks to a fake Messages
// API on this computer, so no account takes part. Each request body that
// the fake API gets is what the model sees.
/* oxlint-disable no-control-regex -- the probe strips the escapes of a terminal. */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const pty = createRequire(path.join(process.env.PROBE_PTY_DIR, 'package.json'))(
  '@lydell/node-pty',
)
const windows = process.platform === 'win32'
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-probe-'))
const marks = path.join(base, 'marks')
const plugin = path.join(base, 'plugin')
const config = path.join(base, 'config')
const work = path.join(base, 'work')
for (const folder of [
  marks,
  config,
  work,
  path.join(plugin, '.claude-plugin'),
  path.join(plugin, 'monitors'),
]) {
  fs.mkdirSync(folder, { recursive: true })
}
const log = path.join(marks, 'log')
const stamp = '$(date +%T.%N)'
const line = (text) => `echo "${stamp} ${text}" >> "$PROBE_MARKS/log"`

fs.writeFileSync(
  path.join(plugin, '.claude-plugin', 'plugin.json'),
  JSON.stringify({
    name: 'probe',
    version: '0.0.1',
    description: 'Probe of the monitors.',
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              type: 'command',
              command: `{ printf '%s SessionStart ' "${stamp}"; cat; echo; } >> "$PROBE_MARKS/log"`,
            },
          ],
        },
      ],
      SessionEnd: [
        {
          hooks: [
            {
              type: 'command',
              command: `{ printf '%s SessionEnd ' "${stamp}"; cat; echo; } >> "$PROBE_MARKS/log"; touch "$PROBE_MARKS/ended"; sleep 1; ${line('SessionEnd hook done')}`,
            },
          ],
        },
      ],
    },
  }),
)
fs.writeFileSync(
  path.join(plugin, 'monitors', 'monitors.json'),
  JSON.stringify([
    {
      name: 'ends-at-session-end',
      description: 'PROBE-ENDS-AT-SESSIONEND',
      command: `${line('A start sid=$CLAUDE_CODE_SESSION_ID')}; while [ ! -f "$PROBE_MARKS/ended" ]; do sleep 0.2; done; ${line('A exits 0')}; exit 0`,
    },
    {
      name: 'exits-at-once',
      description: 'PROBE-EXITS-AT-ONCE',
      command: `${line('B start and exit 0')}; exit 0`,
    },
    {
      name: 'never-ends',
      description: 'PROBE-NEVER-ENDS',
      command: `{ echo "${stamp} C start sid=$CLAUDE_CODE_SESSION_ID braced=\${CLAUDE_CODE_SESSION_ID:-unset} shell=$0 bash=$BASH_VERSION braced=\${BASH_VERSION:-unset} os=$(uname -s) winpid=$(cat /proc/$$/winpid 2>/dev/null)"; env | grep -E '^(CLAUDE|PROBE|VVORKFLOW)' | cut -d= -f1 | sed 's/^/  env /'; } >> "$PROBE_MARKS/log"; exec sleep 2147483646`,
    },
    {
      name: 'signals',
      description: 'PROBE-SIGNALS',
      command: `${['TERM', 'INT', 'HUP'].map((signal) => `trap '${line(`E got ${signal}`)}; exit 0' ${signal}`).join('; ')}; ${line('E start')}; while true; do sleep 0.2; done`,
    },
    {
      name: 'native-never-ends',
      description: 'PROBE-NATIVE-NEVER-ENDS',
      command: `${line('D start')}; exec node -e "/*probe-native*/setInterval(()=>{},1<<30)"`,
    },
  ]),
)
const project = {
  hasTrustDialogAccepted: true,
  hasCompletedProjectOnboarding: true,
}
fs.writeFileSync(
  path.join(config, '.claude.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    theme: 'dark',
    numStartups: 5,
    projects: Object.fromEntries(
      [work, fs.realpathSync(work)]
        .flatMap((folder) => [folder, folder.replaceAll('\\', '/')])
        .map((folder) => [folder, project]),
    ),
  }),
)

let phase = 'none'
let started = Date.now()
const requests = []
const message = (model) => ({
  id: `msg_${randomUUID()}`,
  type: 'message',
  role: 'assistant',
  model,
  content: [{ type: 'text', text: 'ok' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
})
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    requests.push({
      phase,
      at: Date.now() - started,
      method: req.method,
      url: req.url,
      body,
    })
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages')) {
      return send(404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'probe' },
      })
    }
    if (req.url.startsWith('/v1/messages/count_tokens'))
      return send(200, { input_tokens: 1 })
    let parsed = {}
    try {
      parsed = JSON.parse(body)
    } catch {}
    const reply = message(parsed.model ?? 'probe')
    if (!parsed.stream) return send(200, reply)
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    })
    const event = (type, data) =>
      res.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      )
    event('message_start', {
      message: { ...reply, content: [], stop_reason: null },
    })
    event('content_block_start', {
      index: 0,
      content_block: { type: 'text', text: '' },
    })
    event('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: 'ok' },
    })
    event('content_block_stop', { index: 0 })
    event('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    })
    event('message_stop', {})
    res.end()
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
const environment = {
  ...process.env,
  TERM: 'xterm-256color',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_AUTH_TOKEN: 'probe-token',
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  PROBE_MARKS: marks,
  ...(windows && fs.existsSync(bash) && { CLAUDE_CODE_GIT_BASH_PATH: bash }),
}
delete environment.ANTHROPIC_API_KEY
const root = execFileSync('npm', ['root', '-g'], {
  encoding: 'utf8',
  shell: windows,
}).trim()
const claude = path.join(
  root,
  '@anthropic-ai',
  'claude-code',
  'bin',
  'claude.exe',
)

const note = (text) => fs.appendFileSync(log, `== ${text}\n`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const plain = (text) =>
  text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b[()][A-Z0-9]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f]/g, ' ')

// Lists, and then stops, the processes of the monitors that never end.
const leftovers = () => {
  let found = ''
  try {
    found = windows
      ? execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '2147483646|probe-native|E got' -and $_.CommandLine -notmatch 'Get-CimInstance' } | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }",
          ],
          { encoding: 'utf8' },
        )
      : execFileSync(
          'sh',
          [
            '-c',
            "ps -eo pid,ppid,args | grep -E '2147483646|probe-native|E got' | grep -v grep || true",
          ],
          {
            encoding: 'utf8',
          },
        )
  } catch (error) {
    found = `list failed: ${error.message}`
  }
  for (const entry of found.trim().split(/\r?\n/).filter(Boolean)) {
    const pid = Number(entry.trim().split(/\s+/)[0])
    if (pid > 0) {
      try {
        process.kill(pid)
      } catch {}
    }
  }
  return found.trim() || 'none'
}

// The dialogs that a first start can show, each answered once with Enter.
const dialogs = [
  /trust the files/i,
  /trust this folder/i,
  /text style/i,
  /Press Enter to continue/i,
  /Security notes/i,
]

// Runs one interactive Claude Code process through `steps`: a number waits
// that many milliseconds, a text is typed and sent with Enter.
const run = async (name, args, steps) => {
  phase = name
  started = Date.now()
  fs.rmSync(path.join(marks, 'ended'), { force: true })
  note(`${name}: claude ${args.join(' ')}`)
  const term = pty.spawn(claude, args, {
    name: 'xterm-256color',
    cols: 120,
    rows: 40,
    cwd: work,
    env: environment,
  })
  let screen = ''
  const answered = new Set()
  term.onData((data) => {
    screen += data
    const tail = plain(screen.slice(-4000))
    for (const dialog of dialogs) {
      if (!answered.has(dialog) && dialog.test(tail)) {
        answered.add(dialog)
        note(
          `${name}: answered the dialog ${dialog} at ${Date.now() - started} ms`,
        )
        // The trust dialog selects No first.
        if (/trust/i.test(String(dialog)))
          setTimeout(() => term.write('\x1b[B'), 300)
        setTimeout(() => term.write('\r'), 700)
      }
    }
  })
  const ended = new Promise((resolve) =>
    term.onExit(({ exitCode, signal }) =>
      resolve(`${exitCode} ${signal ?? ''}`),
    ),
  )
  for (const step of steps) {
    if (typeof step === 'number') {
      await sleep(step)
      continue
    }
    note(`${name}: type ${JSON.stringify(step)} at ${Date.now() - started} ms`)
    term.write(step)
    await sleep(700)
    term.write('\r')
  }
  let exit = await Promise.race([ended, sleep(30_000).then(() => 'timeout')])
  if (exit === 'timeout') {
    term.write('\x03')
    await sleep(500)
    term.write('\x03')
    exit = await Promise.race([
      ended,
      sleep(10_000).then(() => 'timeout after Ctrl+C'),
    ])
    if (exit.startsWith('timeout')) term.kill()
  }
  note(`${name}: exit ${exit} at ${Date.now() - started} ms`)
  await sleep(3_000)
  note(`${name}: monitor processes 3 s after the exit: ${leftovers()}`)
  console.log(
    `\n### ${name}: exit ${exit}\nscreen (end): ${plain(screen.slice(-6000)).replace(/ {3,}/g, '  ').slice(-2500)}`,
  )
}

const lastMessage = (body) => {
  try {
    const messages = JSON.parse(body).messages ?? []
    return JSON.stringify(messages.at(-1)?.content).slice(0, 1500)
  } catch {
    return 'not JSON'
  }
}

const report = (name) => {
  const mine = requests.filter(
    (r) => r.phase === name && r.url.startsWith('/v1/messages'),
  )
  console.log(`\n### requests of ${name}: ${mine.length}`)
  for (const [index, request] of mine.entries()) {
    console.log(
      `[${index}] at ${request.at} ms, last message: ${lastMessage(request.body)}`,
    )
    let shown = 0
    for (const match of request.body.matchAll(
      /PROBE-[A-Z-]+|ended without producing output|didn't finish|aren't restored/g,
    )) {
      if (shown++ >= 6) break
      console.log(
        `  … ${request.body.slice(Math.max(0, match.index - 250), match.index + 250)} …`,
      )
    }
  }
}

const sessionOf = (source) => {
  const starts = [
    ...fs.readFileSync(log, 'utf8').matchAll(/SessionStart (\{.*\})/g),
  ].map((m) => JSON.parse(m[1]))
  return starts.filter((s) => s.source === source).at(-1)?.session_id
}

try {
  const version = execFileSync(claude, ['--version'], {
    encoding: 'utf8',
    env: environment,
  }).trim()
  console.log(
    `Claude Code ${version} on ${process.platform}, fake API on port ${port}`,
  )
  const first = randomUUID()
  const second = randomUUID()
  const common = ['--plugin-dir', plugin]
  // The owner's case: exit with the monitors running, then resume.
  await run(
    'exit-1',
    ['--session-id', first, ...common],
    [15_000, 'first', 15_000, '/exit'],
  )
  await run(
    'exit-2-resume',
    ['--resume', first, ...common],
    [25_000, 'second', 15_000, '/exit'],
  )
  // A /clear and a /resume in a running session.
  await run(
    'clear-1',
    ['--session-id', second, ...common],
    [
      15_000,
      'first',
      12_000,
      '/clear',
      15_000,
      'after clear',
      12_000,
      `/resume ${first}`,
      15_000,
      'after resume',
      12_000,
      '/exit',
    ],
  )
  const cleared = sessionOf('clear')
  if (cleared)
    await run(
      'clear-2-resume',
      ['--resume', cleared, ...common],
      [25_000, 'again', 12_000, '/exit'],
    )
  console.log(`\n### marks\n${fs.readFileSync(log, 'utf8')}`)
  for (const name of ['exit-1', 'exit-2-resume', 'clear-1', 'clear-2-resume'])
    report(name)
} finally {
  leftovers()
  server.close()
  // The pseudo-terminal can keep the event loop of Node.js alive.
  process.exit(0)
}
