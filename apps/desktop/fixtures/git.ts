import type { GitSource } from '../src/pages/workbench'

declare global {
  interface Window {
    externalBranchChange?: (tree: string, name: string) => void
    /** Hold each blame answer until `releaseBlame`, for a test. */
    holdBlame?: boolean
    /** The count of blame requests while answers are held. */
    blameRequests?: number
    /** Give each held blame its answer. */
    releaseBlame?: () => void
  }
}

export function sampleGit(): GitSource {
  let staged = false
  let changed = true
  let branch = 'feat/terminal-tabs'
  let version = 0
  window.externalBranchChange = (tree, name) => {
    branch = name
    version++
    window.sampleFiles?.gitChanged(tree)
  }
  return {
    history: async () => [
      {
        commit: 'c0ffee00'.repeat(5),
        parents: ['a1b2c3d4'.repeat(5), 'd'.repeat(40)],
        refs: '',
        author: 'Sam',
        time: 1700100000,
        summary: "Merge 'retry' into the queue",
        message: "Merge 'retry' into the queue",
      },
      {
        commit: 'a1b2c3d4'.repeat(5),
        parents: ['b'.repeat(40)],
        refs: branch,
        author: 'Alex Kim',
        time: 1700000000,
        summary: 'Add the job queue',
        message:
          'Add the job queue\n\nThe queue runs one job at a time.\nA failed job runs again until it has used all its attempts.',
      },
      {
        commit: 'b'.repeat(40),
        parents: [],
        refs: 'main',
        author: 'Sam',
        time: 1699000000,
        summary: 'Initial queue',
      },
    ],
    commitFiles: async () => ({ paths: ['scratch.md'], truncated: false }),
    snapshot: async (_, path, revision) => {
      if (revision.endsWith('^')) return null
      const text =
        revision === 'disk'
          ? 'working text'
          : revision === 'index'
            ? 'index text'
            : revision === 'HEAD'
              ? 'original text'
              : 'committed text'
      return { text, version: path + revision }
    },
    state: async () => ({
      revision: String(version),
      head: 'abc12345',
      branch,
      changes: changed
        ? [
            {
              path: 'scratch.md',
              index: staged ? 'M' : '',
              working: staged ? '' : 'M',
            },
          ]
        : [],
    }),
    update: async (_, action, _value, expected) => {
      if (expected !== String(version)) throw new Error('Git changed.')
      version++
      if (action === 'stage' || action === 'unstage')
        staged = action === 'stage'
      if (action === 'commit') changed = false
    },
    patch: async () => ({
      revision: String(version),
      patch:
        'diff --git a/scratch.md b/scratch.md\nindex 123..456 100644\n--- a/scratch.md\n+++ b/scratch.md\n@@ -1 +1 @@\n-index text\n+working text\n',
    }),
    blame: async (_, path, line, _version, contents) => {
      const answer = {
        original: line,
        path,
        author: 'Author ' + line,
        time: 1700000000,
        summary: 'Edit ' + path,
        commit: contents ? '' : 'a1b2c3d4'.repeat(5),
        branch,
        contains: ['feat/terminal-tabs', 'demo'],
      }
      if (!window.holdBlame) return answer
      window.blameRequests = (window.blameRequests ?? 0) + 1
      const earlier = window.releaseBlame
      return new Promise((resolve) => {
        window.releaseBlame = () => {
          earlier?.()
          resolve(answer)
        }
      })
    },
  }
}
