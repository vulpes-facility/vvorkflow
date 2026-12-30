import type { LooseFileSource } from '../src/pages/workbench'

declare global {
  interface Window {
    /** The opens, the closes and the writes of the files outside the worktrees. */
    looseCalls?: string[]
  }
}

/**
 * The files outside the worktrees of the terminal link story, by the tokens
 * of `locateEntry` in `repositories.ts`, as the local engine keeps them: a
 * token reads and writes its file only after a tab opens it, and the engine
 * gives the path on Windows in its verbatim form.
 */
export function sampleLooseFiles(): LooseFileSource {
  const files = new Map([
    ['hosts', { path: '/etc/hosts', text: '127.0.0.1 localhost\n' }],
    ['plan', { path: '/home/dev/notes/plan.md', text: '# Plan\n' }],
    ['shot', { path: '/tmp/shot.png', text: '' }],
    ['report', { path: '/tmp/report.htm', text: '<h1>Report</h1>\n' }],
    [
      'win',
      {
        path: '\\\\?\\C:\\Windows\\win.ini',
        text: '; for 16-bit app support\n',
      },
    ],
  ])
  const opened = new Set<string>()
  const record = (call: string) => {
    window.looseCalls = [...(window.looseCalls ?? []), call]
  }
  const fileOf = (token: string, open = true) => {
    const file = files.get(token)
    if (!file || (open && !opened.has(token)))
      throw new Error('This tab no longer reaches its file.')
    return file
  }
  // The text stands for its hash.
  const version = (text: string) => `v:${text}`
  return {
    async open(token) {
      const { path } = fileOf(token, false)
      opened.add(token)
      record(`open ${token}`)
      return path
    },
    async close(token) {
      opened.delete(token)
      record(`close ${token}`)
    },
    async read(token) {
      const { text } = fileOf(token)
      return { text, version: version(text) }
    },
    mediaUrl: async (token) => {
      fileOf(token)
      const shape = '<rect width="64" height="48" fill="gray"/>'
      const image = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48">${shape}</svg>`
      return `data:image/svg+xml,${encodeURIComponent(image)}`
    },
    local: {
      resolve: async (token) => fileOf(token, false).path,
      async write(token, text, expected) {
        const file = fileOf(token)
        if (version(file.text) !== expected) return { conflict: true }
        file.text = text
        record(`write ${token}`)
        return { version: version(text) }
      },
    },
  }
}
