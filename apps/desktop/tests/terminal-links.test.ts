import { describe, expect, it } from 'vitest'
import { fileUrlTarget, findFileLinks } from '../src/shared/ui/terminal-links'

// The file references that a program prints in a terminal, as Claude Code
// and Codex print them (docs/architecture/terminals.md, "File links").
const found = (text: string) =>
  findFileLinks(text).map(({ text: link, target }) => [link, target])

describe('file links in terminal output', () => {
  it.each([
    // Windows, absolute, with both separators.
    [
      'error at C:\\repo\\src\\main.rs:12:5',
      'C:\\repo\\src\\main.rs:12:5',
      { path: 'C:\\repo\\src\\main.rs', line: 12, column: 5 },
    ],
    [
      'open C:/repo/src/main.rs:12',
      'C:/repo/src/main.rs:12',
      { path: 'C:/repo/src/main.rs', line: 12 },
    ],
    [
      '\\\\server\\share\\notes.md',
      '\\\\server\\share\\notes.md',
      { path: '\\\\server\\share\\notes.md' },
    ],
    // Unix, absolute.
    [
      '/home/me/repo/src/lib.rs:7:1 warning',
      '/home/me/repo/src/lib.rs:7:1',
      { path: '/home/me/repo/src/lib.rs', line: 7, column: 1 },
    ],
    // Relative to the current folder, with either separator.
    [
      '● Update(src/app/page.tsx)',
      'src/app/page.tsx',
      { path: 'src/app/page.tsx' },
    ],
    [
      'see src/app/page.tsx:42.',
      'src/app/page.tsx:42',
      { path: 'src/app/page.tsx', line: 42 },
    ],
    ['./build.rs:3', './build.rs:3', { path: './build.rs', line: 3 }],
    [
      '../shared/ui/button.tsx:10:2',
      '../shared/ui/button.tsx:10:2',
      { path: '../shared/ui/button.tsx', line: 10, column: 2 },
    ],
    [
      'crates\\engine\\src\\lib.rs:9',
      'crates\\engine\\src\\lib.rs:9',
      { path: 'crates\\engine\\src\\lib.rs', line: 9 },
    ],
    // A compiler form with a line and a column in parentheses.
    [
      'src/index.ts(14,3): error TS2322',
      'src/index.ts(14,3)',
      { path: 'src/index.ts', line: 14, column: 3 },
    ],
    // A bare file name only with a line.
    ['README.md:12', 'README.md:12', { path: 'README.md', line: 12 }],
    // A file URL in the text.
    [
      '(file:///C:/repo/a%20b.md)',
      'file:///C:/repo/a%20b.md',
      { path: 'C:/repo/a b.md' },
    ],
  ])('finds %j', (text, link, target) => {
    expect(found(text)).toEqual([[link, target]])
  })

  it('finds each reference of a line at its place', () => {
    const line = 'src/a.ts:1 and /tmp/b.rs:2:3'
    expect(
      findFileLinks(line).map(({ start, end }) => line.slice(start, end)),
    ).toEqual(['src/a.ts:1', '/tmp/b.rs:2:3'])
  })

  // The engine checks each reference before it is a link, so a word with a
  // slash that names no file is never a link. These are never references.
  it.each([
    'https://example.com/a/b.html',
    'http://localhost:3000/docs/x',
    'ratio 3/4 of 1/2',
    'README.md',
    'a version 1.2.3',
    'C:',
    'and//or',
  ])('finds no file in %j', (text) => {
    expect(found(text)).toEqual([])
  })
})

describe('file URLs of hyperlinks (OSC 8)', () => {
  it.each([
    ['file:///C:/repo/src/main.rs', { path: 'C:/repo/src/main.rs' }],
    ['file:///home/me/repo/a%20b.rs', { path: '/home/me/repo/a b.rs' }],
    // Codex names the host of the machine on Unix; the program runs on the
    // engine computer, so the host does not change the path.
    ['file://build-host/home/me/repo/lib.rs', { path: '/home/me/repo/lib.rs' }],
    [
      'file:///home/me/repo/lib.rs:12:4',
      { path: '/home/me/repo/lib.rs', line: 12, column: 4 },
    ],
    [
      'file:///home/me/repo/lib.rs#L12',
      { path: '/home/me/repo/lib.rs', line: 12 },
    ],
    [
      'file:///C:/repo/lib.rs#L12C4',
      { path: 'C:/repo/lib.rs', line: 12, column: 4 },
    ],
  ])('reads %s', (uri, target) => {
    expect(fileUrlTarget(uri)).toEqual(target)
  })

  it.each([
    'https://example.com/x',
    'vscode://file/C:/x',
    'file:',
    'not a url',
  ])('reads no file from %s', (uri) => {
    expect(fileUrlTarget(uri)).toBeUndefined()
  })
})
