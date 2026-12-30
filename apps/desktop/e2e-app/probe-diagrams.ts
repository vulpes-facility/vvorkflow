// PROBE, never to merge: the largest diagrams inside the limits.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
const many = (count: number, make: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => make(index)).join('\n\n')
const lines = (count: number, make: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => make(index)).join('\n')
const fence = (source: string, language = 'mermaid') =>
  ['```' + language, source, '```'].join('\n')
/** The largest text of a type inside the 50,000 characters of a source. */
const fill = (head: string, line: (index: number) => string, size = 49_000) => {
  let text = head
  for (let index = 0; ; index += 1) {
    const next = line(index)
    if (text.length + next.length > size) return text
    text += next
  }
}
const boxes = (name: string) =>
  `flowchart TB\n${lines(650, (i) => ` a${i}[${name}]`)}`
const chain = (name: string) =>
  `flowchart LR\n${lines(340, (i) => ` a${i}[${name}]-->a${i + 1}`)}`
const R = String.raw
const row = R`x &\Rightarrow y = a_1 + \ldots + a_n \Leftrightarrow z < 0`
const derivation = (count: number, index: number) =>
  R`\begin{aligned}q_{${index}}${Array(count)
    .fill(row)
    .join(R`\\`)}\end{aligned}`
const flow = (index: number) =>
  `flowchart TD\n${lines(20, (n) => ` s${n}[Step ${index}.${n} of the work] -->|then| s${n + 1}{Is it right ${n}?}`)}`
const entities = (index: number) =>
  `erDiagram\n${lines(37, (n) => ` T${index}x${n} {\n${lines(10, (c) => `  string column${c}`)}\n }`)}\n${lines(36, (n) => ` T${index}x${n} ||--o{ T${index}x${n + 1} : has`)}`
const requirement = (index: number) =>
  fill(
    `requirementDiagram\nelement e {\n type: s${index}\n}\n`,
    (n) => `element e${n} {\n type: s\n}\ne - satisfies -> e${n}\n`,
  )
export const documents: Record<string, string> = {
  small: `# Small\n\n${fence('flowchart LR\n A-->B')}\n\nEnd.`,
  // The same text as `boxes120` with no diagram.
  text120: many(120, (i) => fence(boxes(`n${100 + i}`), 'text')),
  boxes120: many(120, (i) => fence(boxes(`n${100 + i}`))),
  chain120: many(120, (i) => fence(chain(`n${100 + i}`))),
  entities120: many(120, (i) => fence(entities(i))),
  // Usual diagrams of 20 steps.
  flow120: many(120, (i) => fence(flow(i))),
  // Each one is over a limit, after all its work.
  requirement40: many(40, (i) => fence(requirement(i))),
  mathtext200: many(200, (i) => fence(derivation(14, i), 'text')),
  math200: many(200, (i) => fence(derivation(14, i), 'math')),
  math40: many(40, (i) => fence(derivation(80, i), 'math')),
}
/** Runs in the page: the longest time between two frames from now on. */
export const meter = `
  window.vvWorst = 0; window.vvLast = performance.now()
  if (!window.vvMeter) { window.vvMeter = true
    const tick = () => { const now = performance.now(); window.vvWorst = Math.max(window.vvWorst, now - window.vvLast); window.vvLast = now; requestAnimationFrame(tick) }
    requestAnimationFrame(tick) }`
export const state = `
  const region = document.querySelector('[aria-label="Markdown preview"]')
  return region ? { scrolls: window.vvScrolls ?? 0, worst: Math.round(window.vvWorst ?? 0), images: region.querySelectorAll('img').length, math: region.querySelectorAll('math').length, blocks: region.querySelectorAll('[role=group]').length, alerts: region.querySelectorAll('[role=alert]').length, height: region.scrollHeight } : null`
/** Scrolls without a stop to the end, back, and to the end again. */
export const scroll = `
  const region = document.querySelector('[aria-label="Markdown preview"]')
  window.vvScrolls = 3
  let way = 1, start = performance.now()
  const step = () => {
    const before = region.scrollTop
    region.scrollTop += way * 400
    if (region.scrollTop === before || performance.now() - start > 25000) {
      way = -way; start = performance.now(); window.vvScrolls -= 1
    }
    if (window.vvScrolls > 0) setTimeout(step, 100)
  }
  step()`
/** The renderer processes of this computer: the peak and the present MB. */
export function memory(): string {
  if (process.platform === 'win32')
    return execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match '--type=renderer' } | ForEach-Object { 'peakWS ' + [int]($_.PeakWorkingSetSize/1KB) + ' WS ' + [int]($_.WorkingSetSize/1MB) + ' peakCommit ' + [int]($_.PeakPageFileUsage/1KB) + ' commit ' + [int]($_.PageFileUsage/1KB) }`,
      ],
      { encoding: 'utf8' },
    )
      .trim()
      .replaceAll('\r\n', ' | ')
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((id) => {
      try {
        const text = readFileSync(`/proc/${id}/status`, 'utf8')
        if (!/^Name:\s+WebKitWebProc/m.test(text)) return []
        const of = (name: string) =>
          Math.round(
            Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? 0) /
              1024,
          )
        return [`peakRSS ${of('VmHWM')} RSS ${of('VmRSS')}`]
      } catch {
        return []
      }
    })
    .join(' | ')
}
