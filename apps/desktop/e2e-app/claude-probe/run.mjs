// Temporary probe: how the Claude Code CLI starts, reports and stops the
// monitors of a plugin. Claude Code talks to a fake Messages API on this
// computer, so no account takes part. Each request body that the fake API
// gets is what the model sees.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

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
      command: `${line('A start sid=${CLAUDE_CODE_SESSION_ID:-none}')}; while [ ! -f "$PROBE_MARKS/ended" ]; do sleep 0.2; done; ${line('A exits 0')}; exit 0`,
    },
    {
      name: 'exits-at-once',
      description: 'PROBE-EXITS-AT-ONCE',
      command: `${line('B start and exit 0')}; exit 0`,
    },
    {
      name: 'never-ends',
      description: 'PROBE-NEVER-ENDS',
      command: `{ echo "${stamp} C start sid=\${CLAUDE_CODE_SESSION_ID:-none} shell=$0 bash=\${BASH_VERSION:-none} os=$(uname -s) winpid=$(cat /proc/$$/winpid 2>/dev/null)"; env | grep -E '^(CLAUDE|PROBE|VVORKFLOW)' | cut -d= -f1 | sed 's/^/  env /'; } >> "$PROBE_MARKS/log"; exec sleep 2147483646`,
    },
    {
      name: 'native-never-ends',
      description: 'PROBE-NATIVE-NEVER-ENDS',
      command: `${line('D start')}; exec node -e "/*probe-native*/setInterval(()=>{},1<<30)"`,
    },
  ]),
)

let phase = 'none'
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
    requests.push({ phase, method: req.method, url: req.url, body })
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages'))
      return send(404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'probe' },
      })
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
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_API_KEY: 'sk-ant-probe-0000000000000000000000000000',
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  PROBE_MARKS: marks,
  ...(windows && fs.existsSync(bash) && { CLAUDE_CODE_GIT_BASH_PATH: bash }),
}
const claude = windows ? 'claude.cmd' : 'claude'

const note = (text) => fs.appendFileSync(log, `== ${text}\n`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
            "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '2147483646|probe-native' -and $_.CommandLine -notmatch 'Get-CimInstance' } | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }",
          ],
          { encoding: 'utf8' },
        )
      : execFileSync(
          'sh',
          [
            '-c',
            "ps -eo pid,ppid,args | grep -E '2147483646|probe-native' | grep -v grep || true",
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

// Runs one Claude Code process. `inputs` are the user messages of a
// stream-json session; without them the session is one `-p` prompt.
const session = async (name, args, inputs) => {
  phase = name
  fs.rmSync(path.join(marks, 'ended'), { force: true })
  note(`${name}: claude ${args.join(' ')}`)
  const stream = Boolean(inputs)
  const child = spawn(claude, args, {
    cwd: work,
    env: environment,
    shell: windows,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (err += chunk))
  const ended = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve(`${code} ${signal ?? ''}`)),
  )
  const results = () => (out.match(/"type":"result"/g) ?? []).length
  if (stream) {
    for (const [index, text] of inputs.entries()) {
      child.stdin.write(
        `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`,
      )
      const deadline = Date.now() + 60_000
      while (results() <= index && Date.now() < deadline) await sleep(200)
      await sleep(5_000)
    }
    child.stdin.end()
  } else {
    child.stdin.end()
  }
  const exit = await Promise.race([ended, sleep(90_000).then(() => 'timeout')])
  if (exit === 'timeout') child.kill()
  note(`${name}: exit ${exit}`)
  await sleep(3_000)
  const rest = leftovers()
  note(`${name}: monitor processes 3 s after the exit: ${rest}`)
  console.log(`\n### ${name}: exit ${exit}`)
  console.log(`stdout (end): ${out.slice(-1500)}`)
  console.log(`stderr (end): ${err.slice(-1500)}`)
}

const excerpts = (name) => {
  const mine = requests.filter((r) => r.phase === name)
  console.log(
    `\n### requests of ${name}: ${mine.map((r) => `${r.method} ${r.url}`).join(', ') || 'none'}`,
  )
  for (const [index, request] of mine.entries()) {
    for (const match of request.body.matchAll(
      /PROBE-[A-Z-]+|ended without producing output|exit 0\)/g,
    )) {
      const at = match.index
      console.log(
        `[${index}] …${request.body.slice(Math.max(0, at - 300), at + 300)}…`,
      )
    }
  }
}

const transcripts = () => {
  const files = []
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.jsonl')) files.push(full)
    }
  }
  walk(config)
  for (const file of files) {
    console.log(`\n### transcript ${path.relative(config, file)}`)
    for (const entry of fs.readFileSync(file, 'utf8').split('\n')) {
      if (/PROBE-|Monitor|monitor|task-notification|ended without/.test(entry))
        console.log(entry.slice(0, 1200))
    }
  }
}

try {
  const version = execFileSync(claude, ['--version'], {
    encoding: 'utf8',
    env: environment,
    shell: windows,
  }).trim()
  console.log(
    `Claude Code ${version} on ${process.platform}, fake API on port ${port}`,
  )
  const printed = randomUUID()
  const streamed = randomUUID()
  const common = ['--plugin-dir', plugin]
  const json = ['--output-format', 'stream-json', '--verbose']
  const input = ['--input-format', 'stream-json']
  await session('print-1', [
    '-p',
    'first',
    '--session-id',
    printed,
    ...common,
    '--output-format',
    'json',
  ])
  await session('print-2-resume', [
    '-p',
    'second',
    '--resume',
    printed,
    ...common,
    '--output-format',
    'json',
  ])
  await session(
    'stream-1',
    ['-p', ...input, ...json, '--session-id', streamed, ...common],
    ['first', 'after'],
  )
  await session(
    'stream-2-resume',
    ['-p', ...input, ...json, '--resume', streamed, ...common],
    ['second', 'after'],
  )
  console.log(`\n### marks\n${fs.readFileSync(log, 'utf8')}`)
  for (const name of [
    'print-1',
    'print-2-resume',
    'stream-1',
    'stream-2-resume',
  ])
    excerpts(name)
  transcripts()
} finally {
  leftovers()
  server.close()
}
