import type { GitSource } from '../src/pages/workbench'

export function sampleGit(): GitSource {
  let staged = false
  let changed = true
  let branch = 'feat/terminal-tabs'
  let version = 0
  const branches = [branch, 'demo']
  return {
    state: async () => ({
      revision: String(version),
      head: 'abc12345',
      branch,
      branches: [...branches],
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
    update: async (_, action, value, expected) => {
      if (expected !== String(version)) throw new Error('Git changed.')
      version++
      if (action === 'stage' || action === 'unstage')
        staged = action === 'stage'
      if (action === 'commit') changed = false
      if (action === 'createBranch') branches.push(value)
      if (action === 'createBranch' || action === 'switchBranch') branch = value
    },
    patch: async () => '-old\n+new',
    blame: async (_, path, line, _version, contents) => ({
      author: 'Author ' + line,
      time: 1700000000,
      summary: 'Edit ' + path,
      commit: contents ? '' : 'a1b2c3d4e5f6',
      branch,
      contains: branches,
    }),
  }
}
