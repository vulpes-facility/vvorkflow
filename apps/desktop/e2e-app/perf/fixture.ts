// The large folder of the performance baseline
// (docs/conventions/performance.md): the same files in each run, with no
// download. The folder `tree` has 90 folders of 10 folders of 100 files, and
// the folder `wide` has 10,000 files, so 100,000 files of 1 to 8 KiB, in a
// git repository with one commit of all of them, then 1,000 changed files and
// 500 new files. The Explorer shows both folders at once, and the last row of
// its tree is the last file of `wide`.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const FILES = 100_000
/** The folder with 10,000 files. */
export const WIDE = 'wide'
/** The text that every 100th file has, for the search. */
export const NEEDLE = 'needle-perf'
/** The name of a file in `tree`, for Quick Open. */
export const QUICK_OPEN = 'file-10000'
/** The changed and the new files after the commit. */
export const CHANGED = 1000
export const UNTRACKED = 500

const name = (index: number) => `file-${String(index).padStart(5, '0')}.txt`

/** The path of file `index`, relative to the folder. */
export function filePath(index: number): string {
  if (index >= 90_000) return join(WIDE, name(index))
  const folder = Math.floor(index / 1000)
  const sub = Math.floor(index / 100) % 10
  return join(
    'tree',
    `d${String(folder).padStart(2, '0')}`,
    `s${sub}`,
    name(index),
  )
}

/** The text of file `index`: 1 to 8 KiB, the same in each run. */
function text(index: number): string {
  const size = 1024 + ((index * 2_654_435_761) % 7169)
  const lines = [`${name(index)} of the performance baseline`]
  if (index % 100 === 0) lines.push(`this file has the ${NEEDLE} text`)
  let length = lines.join('\n').length
  for (let line = 0; length < size; line++) {
    const next = `line ${line} lorem ipsum dolor sit amet consectetur ${index}`
    lines.push(next)
    length += next.length + 1
  }
  return `${lines.join('\n')}\n`
}

/**
 * Commits each file with `git fast-import`, which writes one pack. `git add`
 * writes one file for each object, and took 19 minutes on the runner.
 */
async function commitAll(folder: string) {
  const child = spawn('git', ['fast-import', '--quiet'], {
    cwd: folder,
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  const write = async (chunk: string | Buffer) => {
    if (!child.stdin.write(chunk)) await once(child.stdin, 'drain')
  }
  const message = 'The large folder\n'
  await write(
    `commit refs/heads/main\ncommitter vvorkflow performance <perf@vvorkflow.invalid> 1767225600 +0000\ndata ${message.length}\n${message}`,
  )
  for (let index = 0; index < FILES; index++) {
    const data = Buffer.from(text(index))
    const path = filePath(index).replaceAll('\\', '/')
    await write(`M 100644 inline ${path}\ndata ${data.length}\n`)
    await write(data)
    await write('\n')
  }
  child.stdin.end()
  const [code] = (await once(child, 'exit')) as [number | null]
  if (code !== 0) throw new Error(`git fast-import ended with ${code}`)
}

function git(folder: string, ...args: string[]) {
  const result = spawnSync('git', args, {
    cwd: folder,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
}

/** The files that a step changes: every 100th file, from `offset`. */
const every = (offset: number) =>
  Array.from({ length: CHANGED }, (_, n) => n * 100 + offset)

/**
 * Makes the large folder at `folder`, and returns the ms of the writes and of
 * git. The writes go 64 at a time, because each one waits for the disk and
 * for the scan of the antivirus of the runner.
 */
export async function makeLargeFolder(
  folder: string,
): Promise<{ write: number; git: number }> {
  const started = performance.now()
  for (let index = 0; index < FILES; index += 100)
    mkdirSync(join(folder, filePath(index), '..'), { recursive: true })
  let next = 0
  await Promise.all(
    Array.from({ length: 64 }, async () => {
      for (let index = next++; index < FILES; index = next++)
        await writeFile(join(folder, filePath(index)), text(index))
    }),
  )
  const written = performance.now()
  git(folder, 'init', '--quiet', '--initial-branch=main')
  git(folder, 'config', 'user.name', 'vvorkflow performance')
  git(folder, 'config', 'user.email', 'perf@vvorkflow.invalid')
  git(folder, 'config', 'core.autocrlf', 'false')
  await commitAll(folder)
  // The index from the commit, with the times and sizes of the files.
  git(folder, 'reset', '--quiet')
  for (const index of every(1))
    writeFileSync(join(folder, filePath(index)), `${text(index)}changed\n`)
  // The new files are in a folder that git tracks, so that git lists each
  // one.
  for (let n = 0; n < UNTRACKED; n++)
    writeFileSync(
      join(folder, 'tree', 'd00', 's0', `untracked-${n}.txt`),
      `new file ${n}\n`,
    )
  return { write: written - started, git: performance.now() - written }
}

/** Changes 1,000 more files, as a build or a formatter does. */
export function touch(folder: string) {
  for (const index of every(2))
    writeFileSync(join(folder, filePath(index)), `${text(index)}touched\n`)
}

/** Takes back the change of `touch`. */
export function untouch(folder: string) {
  for (const index of every(2))
    writeFileSync(join(folder, filePath(index)), text(index))
}
