import { expect, it } from 'vitest'
import { eachPage, withPage } from '../src/pages/workbench/model/search'

const found = (path: string, line: number) => ({
  version: 'v1',
  path,
  line,
  column: 0,
  preview: 'job',
  start: 0,
  length: 3,
})

it('adds the matches of a page to the files of the result, by file, in the order of the engine', () => {
  const first = withPage([], '/w', [found('a.ts', 1), found('a.ts', 2)])
  const second = withPage(first, '/w', [found('a.ts', 3), found('b.ts', 1)])
  expect(
    second.map(({ worktree, path, matches }) => [
      worktree,
      path,
      matches.map(({ line }) => line),
    ]),
  ).toEqual([
    ['/w', 'a.ts', [1, 2, 3]],
    ['/w', 'b.ts', [1]],
  ])
  // The files before stay as they were, for the state of React.
  expect(first[0]!.matches).toHaveLength(2)
  // The same path in another worktree is another file.
  const other = withPage(second, '/v', [found('b.ts', 2)])
  expect(other.map(({ worktree }) => worktree)).toEqual(['/w', '/w', '/v'])
  expect(withPage(other, '/v', [])).toBe(other)
})

it('stops a search when the reader leaves its pages before the last one', async () => {
  let stopped = false
  async function* pages() {
    try {
      for (let n = 0; n < 5; n++)
        yield { matches: [found(`${n}.ts`, 1)], truncated: false }
    } finally {
      stopped = true
    }
  }
  const taken: string[] = []
  await eachPage(pages(), (page) => {
    taken.push(page.matches[0]!.path)
    return taken.length < 2
  })
  expect(taken).toEqual(['0.ts', '1.ts'])
  expect(stopped).toBe(true)
})
