import { Terminal } from '@xterm/headless'
import { describe, expect, it, vi } from 'vitest'
import {
  blockHyperlink,
  fileUrlTarget,
  fileCandidates,
  findWebLinks,
  lineAt,
  linkFiles,
  longestLinks,
  reportedFolder,
  tapWebLinks,
  webLinkAt,
  type FileTarget,
} from '../src/shared/ui/terminal-links'

// The texts that can name a file in the output of a program
// (docs/architecture/terminals.md, "Links").
const found = (text: string) =>
  fileCandidates(text).map(({ text: link, target }) => [link, target])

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
    // In the home folder of the engine computer, with either separator.
    [
      'wrote ~/notes/todo.md:3',
      '~/notes/todo.md:3',
      { path: '~/notes/todo.md', line: 3 },
    ],
    ['see ~\\repo\\a.rs', '~\\repo\\a.rs', { path: '~\\repo\\a.rs' }],
    ['~/1/2', '~/1/2', { path: '~/1/2' }],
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
    // A name with an extension, also one that starts with a dot.
    ['README.md:12', 'README.md:12', { path: 'README.md', line: 12 }],
    ['Read README.md.', 'README.md', { path: 'README.md' }],
    ['edit .gitignore', '.gitignore', { path: '.gitignore' }],
    // After a colon, with or without a space.
    ['error:src/a.ts:3', 'src/a.ts:3', { path: 'src/a.ts', line: 3 }],
    ['파일：src/a.ts', 'src/a.ts', { path: 'src/a.ts' }],
    // In quotes and brackets of each kind.
    ['‘src/a.ts’', 'src/a.ts', { path: 'src/a.ts' }],
    ['`src/a.ts:3`', 'src/a.ts:3', { path: 'src/a.ts', line: 3 }],
    ['（src/a.ts）', 'src/a.ts', { path: 'src/a.ts' }],
    ['src/a.ts、', 'src/a.ts', { path: 'src/a.ts' }],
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
      fileCandidates(line).map(({ start, end }) => line.slice(start, end)),
    ).toEqual(['src/a.ts:1', '/tmp/b.rs:2:3'])
  })

  // The two texts are candidates, and the engine tells which one is a file.
  it.each([
    ['src/app.ts에서 읽는다', 'src/app.ts에서', 'src/app.ts'],
    ['docs/guide로 옮긴다.', 'docs/guide로', 'docs/guide'],
    ['src/app.tsを読む', 'src/app.tsを読む', 'src/app.ts'],
  ])(
    'finds the path and the path with its attached word in %j',
    (text, ...links) => {
      const texts = fileCandidates(text).map(({ text: link }) => link)
      expect([...new Set(texts)]).toEqual(links)
    },
  )

  it('finds a name with an attached word, and never cuts a name in another script', () => {
    expect(found('README.md를 고친다')).toEqual([
      ['README.md', { path: 'README.md' }],
    ])
    expect(found('그림/폴더에').map(([link]) => link)).toEqual([
      '그림/폴더에',
      '그림/폴더에',
    ])
  })

  it('gives a name that is not ASCII in both forms of Unicode', () => {
    const composed = '그림/전체구성.png'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    expect(fileCandidates(composed).map(({ target }) => target.path)).toEqual([
      composed,
      decomposed,
    ])
    expect(fileCandidates(decomposed).map(({ target }) => target.path)).toEqual(
      [decomposed, composed],
    )
  })

  it.each([
    ['open "my notes/a file.txt" now', { path: 'my notes/a file.txt' }],
    [
      "'C:\\my dir\\a.rs:3:4'",
      { path: 'C:\\my dir\\a.rs', line: 3, column: 4 },
    ],
    ['“회의 메모.md”를', { path: '회의 메모.md' }],
    ['「my file.txt」', { path: 'my file.txt' }],
    // Brackets in a path are a part of it in quotes.
    [
      '`src/app/[id]/(auth)/page.tsx`',
      { path: 'src/app/[id]/(auth)/page.tsx' },
    ],
  ])('finds the whole text in the quotes of %j', (text, target) => {
    expect(
      fileCandidates(text).filter(
        ({ start, end }) =>
          end - start === text.match(/["'“「`](.+)["'”」`]/)![1].length,
      )[0]?.target,
    ).toEqual(target)
  })

  it('takes an apostrophe in a word for no quote', () => {
    expect(found("don't read 'a b.md', it's old")).toContainEqual([
      'a b.md',
      { path: 'a b.md' },
    ])
  })

  it('takes linear time on a long line', () => {
    for (const part of ['a/', "'", '"a ', 'a.b:', '에', '`가.나 '])
      fileCandidates(part.repeat(100_000))
  }, 2_000)

  // Each of these rules looks at the end of a text.
  it.each([
    ['dots in a name', `a.b${'.'.repeat(80_000)}c`],
    ['dots in a path', `a/b${'.'.repeat(80_000)}c`],
    ['long extensions', `a.${'b'.repeat(4_000)}! `.repeat(250)],
  ])('takes linear time on a long line of %s', (_, line) => {
    const start = performance.now()
    fileCandidates(line)
    expect(performance.now() - start).toBeLessThan(500)
  })

  // The engine checks each reference before it is a link, so a word with a
  // slash that names no file is never a link. These are never references.
  it.each([
    'https://example.com/a/b.html',
    'http://localhost:3000/docs/x',
    'ratio 3/4 of 1/2',
    'the folder docs',
    'a version 1.2.3',
    'C:',
    '"/" and "C:\\\\"',
    '"ftp://host/my dir/"',
    'and//or',
    // A path in a web address is a part of the address.
    'https://example.com/?p=src/app.ts:12',
    'see https://example.com/view?file=C:/repo/a.rs:3 now',
    'https://example.com/?u=file:///etc/hosts',
  ])('finds no file in %j', (text) => {
    expect(found(text)).toEqual([])
  })

  it('finds a file after a web address on the same line', () => {
    expect(found('https://example.com/docs and src/app.ts:3')).toEqual([
      ['src/app.ts:3', { path: 'src/app.ts', line: 3 }],
    ])
  })

  it('skips the queries of accepted and refused addresses between two files', () => {
    expect(
      found('src/a.ts https://site/?q=/etc/hosts http:foo?q=src/b.ts src/c.ts'),
    ).toEqual([
      ['src/a.ts', { path: 'src/a.ts' }],
      ['src/c.ts', { path: 'src/c.ts' }],
    ])
  })
})

describe('the links of the candidates that name a file', () => {
  const link = (start: number, end: number, text = '') => ({ start, end, text })
  it('are the longest ones that do not overlap, and the first one of a length', () => {
    expect(
      longestLinks([
        link(0, 4),
        link(0, 9),
        link(2, 6),
        link(9, 12, 'first'),
        link(9, 12, 'second'),
      ]),
    ).toEqual([link(0, 9), link(9, 12, 'first')])
  })
})

// The web addresses in plain text, as Windows Terminal, GNOME Terminal and
// Terminal.app find them (docs/architecture/terminals.md, "Links").
const web = (text: string) =>
  findWebLinks(text).map(({ text: link, url }) => [link, url])

describe('web links in terminal output', () => {
  it.each([
    ['https://vitest.dev/', 'https://vitest.dev/', 'https://vitest.dev/'],
    // A host without a path opens its root.
    [
      'open http://localhost:3000',
      'http://localhost:3000',
      'http://localhost:3000/',
    ],
    ['HTTPS://Example.COM/A', 'HTTPS://Example.COM/A', 'https://example.com/A'],
    // A sentence ends after the address.
    [
      'See https://example.com/docs.',
      'https://example.com/docs',
      'https://example.com/docs',
    ],
    [
      'at https://example.com/a?b=1, then',
      'https://example.com/a?b=1',
      'https://example.com/a?b=1',
    ],
    [
      'Really https://example.com/!?',
      'https://example.com/',
      'https://example.com/',
    ],
    // Quotes, brackets and Markdown enclose it.
    [
      '(https://example.com/x).',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '[https://example.com/x]',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '{https://example.com/x}',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      "'https://example.com/x'",
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '"https://example.com/x"',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '<https://example.com/x>',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '`https://example.com/x`',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      '[docs](https://example.com/x)',
      'https://example.com/x',
      'https://example.com/x',
    ],
    [
      'url=https://example.com/x',
      'https://example.com/x',
      'https://example.com/x',
    ],
    // A bracket of the address stays.
    [
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
    ],
    [
      '(see https://en.wikipedia.org/wiki/Rust_(programming_language)).',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
    ],
    [
      'http://[::1]:8080/path',
      'http://[::1]:8080/path',
      'http://[::1]:8080/path',
    ],
    [
      "https://example.com/it's",
      "https://example.com/it's",
      "https://example.com/it's",
    ],
    // The URL encodes the characters that a URL cannot hold.
    [
      'https://ko.wikipedia.org/wiki/한국어',
      'https://ko.wikipedia.org/wiki/한국어',
      'https://ko.wikipedia.org/wiki/%ED%95%9C%EA%B5%AD%EC%96%B4',
    ],
  ])('finds %j', (text, link, url) => {
    expect(web(text)).toEqual([[link, url]])
  })

  it('finds each address of a line at its place', () => {
    const line = 'a https://a.example/x and (http://b.example/y).'
    expect(
      findWebLinks(line).map(({ start, end }) => line.slice(start, end)),
    ).toEqual(['https://a.example/x', 'http://b.example/y'])
  })

  it.each([
    'myhttp://example.com/',
    'xhttps://example.com/',
    'ftp://example.com/file',
    'file:///etc/hosts',
    'mailto:me@example.com',
    'javascript:alert(1)',
    'www.example.com',
    'https://',
    'https://:80/',
    'https://.',
    'https://user:pass@example.org/private',
    'http://user@example.org',
    'https://:secret@example.org',
    'https://user%40work:abc@example.org',
    'http:foo',
    'https:/example.com',
  ])('finds no web address in %j', (text) => {
    expect(web(text)).toEqual([])
  })

  it('keeps the query of a refused web address out of the file links', () => {
    const line = 'https://user@host/?file=src/a.rs:2 http:foo?q=src/b.rs:3'
    expect(found(line)).toEqual([])
  })

  it('takes linear time on a long line of brackets', () => {
    const line = `https://example.com/${')'.repeat(200_000)}`
    expect(web(line)).toEqual([
      ['https://example.com/', 'https://example.com/'],
    ])
  })
})

describe('the text of a line of the terminal', () => {
  const write = (terminal: Terminal, data: string) =>
    new Promise<void>((resolve) => terminal.write(data, resolve))

  it('joins the rows of a wrapped line, without the empty cell that a wide character leaves', async () => {
    const terminal = new Terminal({ cols: 10, rows: 4, allowProposedApi: true })
    // The wide character does not fit in the last column, so it goes to the
    // next row and leaves that column empty.
    await write(terminal, 'http://a/한국')
    const { text, cells } = lineAt(terminal, 2)
    expect(text.trimEnd()).toBe('http://a/한국')
    expect(cells[9]).toEqual({ x: 1, y: 2, width: 2 })
    expect(findWebLinks(text)[0]?.url).toBe('http://a/%ED%95%9C%EA%B5%AD')
    terminal.dispose()
  })

  it('joins the rows of a line that a wider terminal does not reflow', async () => {
    const terminal = new Terminal({ cols: 20, rows: 6, allowProposedApi: true })
    const address = `https://example.com/${'a'.repeat(30)}`
    // xterm.js does not reflow the line of the cursor, so its rows keep their
    // width, and empty cells fill the rest of each row.
    await write(terminal, address)
    terminal.resize(32, 6)
    expect(terminal.buffer.active.getLine(1)?.isWrapped).toBe(true)
    const { text, cells } = lineAt(terminal, 3)
    expect(text.trimEnd()).toBe(address)
    expect(cells[20]).toEqual({ x: 1, y: 2, width: 1 })
    expect(findWebLinks(text).map(({ url }) => url)).toEqual([address])
    terminal.dispose()
  })

  it('keeps a space that the program writes at the end of a wrapped row', async () => {
    const terminal = new Terminal({ cols: 4, rows: 4, allowProposedApi: true })
    await write(terminal, 'abc de')
    expect(lineAt(terminal, 1).text.trimEnd()).toBe('abc de')
    terminal.dispose()
  })
  it('finds the web address on each of its cells, on each row of a wrapped line', async () => {
    const terminal = new Terminal({ cols: 12, rows: 4, allowProposedApi: true })
    // A wide character takes two cells before the address, which wraps.
    await write(terminal, '한 see https://a.example/b, then')
    const url = 'https://a.example/b'
    // `한` takes columns 1 and 2. The address takes columns 8 to 12 of the
    // first row, the whole second row, and columns 1 and 2 of the third.
    expect(webLinkAt(terminal, 1, 1)).toBeUndefined()
    expect(webLinkAt(terminal, 7, 1)).toBeUndefined()
    expect(webLinkAt(terminal, 8, 1)).toBe(url)
    expect(webLinkAt(terminal, 12, 1)).toBe(url)
    expect(webLinkAt(terminal, 6, 2)).toBe(url)
    expect(webLinkAt(terminal, 2, 3)).toBe(url)
    // The comma after the address ends the sentence, not the address.
    expect(webLinkAt(terminal, 3, 3)).toBeUndefined()
    expect(webLinkAt(terminal, 1, 4)).toBeUndefined()
    terminal.dispose()
    // A wide character of the address covers both of its cells.
    const wide = new Terminal({ cols: 20, rows: 2, allowProposedApi: true })
    await write(wide, 'x https://a/한')
    expect(webLinkAt(wide, 13, 1)).toBe('https://a/%ED%95%9C')
    expect(webLinkAt(wide, 14, 1)).toBe('https://a/%ED%95%9C')
    expect(webLinkAt(wide, 15, 1)).toBeUndefined()
    wide.dispose()
  })
})

describe('taps on the terminal output', () => {
  // Ten pixels per cell, a word at x=5 and a link at x=65.
  async function surface(scrollback = 1000, address = 'https://example.org') {
    const terminal = new Terminal({
      cols: 30,
      rows: 2,
      scrollback,
      allowProposedApi: true,
    })
    const write = (data: string) =>
      new Promise<void>((resolve) => terminal.write(data, resolve))
    await write(`older\r\nword ${address}\r\n`)
    const host = new EventTarget() as HTMLElement
    // Dispatch document capture and element listeners on the same target.
    Object.assign(host, { ownerDocument: host })
    const removeAttribute = vi.fn()
    const screen = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 300,
        height: 20,
      }),
    }
    const focus = vi.fn()
    const open = vi.fn()
    const bindings = new AbortController()
    tapWebLinks(
      Object.assign(terminal, {
        element: { querySelector: () => screen },
        textarea: { inputMode: 'none', removeAttribute },
        focus,
      }) as unknown as Parameters<typeof tapWebLinks>[0],
      host,
      8,
      () => open,
      bindings.signal,
    )
    function touch(
      type: string,
      x: number,
      y = 5,
      id = 1,
      samples: number[] = [],
    ) {
      host.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), {
          pointerType: 'touch',
          isPrimary: id === 1,
          pointerId: id,
          clientX: x,
          clientY: y,
          getCoalescedEvents: () =>
            samples.map((clientX) => ({ clientX, clientY: y })),
        }),
      )
    }
    return {
      terminal,
      touch,
      open,
      focus,
      write,
      removeAttribute,
      dispose() {
        bindings.abort()
        terminal.dispose()
      },
    }
  }

  it.each(['https://a:b@example.org', 'http:foo', 'https:/example.com'])(
    'treats a tap on %s as ordinary text without opening a sheet',
    async (address) => {
      const { touch, open, focus, dispose } = await surface(1000, address)
      touch('pointerdown', 65)
      touch('pointerup', 65)
      expect(open).not.toHaveBeenCalled()
      expect(focus).toHaveBeenCalledOnce()
      dispose()
    },
  )

  it('focuses on a still tap and opens a tapped address without another focus', async () => {
    const { touch, open, focus, removeAttribute, dispose } = await surface()
    touch('pointerdown', 5)
    touch('pointerup', 5)
    expect(focus).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    touch('pointerdown', 65)
    touch('pointerup', 68, 9)
    expect(open).toHaveBeenCalledWith('https://example.org/')
    expect(focus).toHaveBeenCalledOnce()
    expect(removeAttribute).toHaveBeenCalledExactlyOnceWith('inputmode')
    expect(removeAttribute).toHaveBeenCalledBefore(focus)
    dispose()
  })

  it('keeps a tap while new output follows the bottom or leaves the view on its row', async () => {
    const { terminal, write, touch, focus, dispose } = await surface()
    touch('pointerdown', 5)
    await write('a\r\nb\r\nc\r\n')
    touch('pointerup', 5)
    expect(focus).toHaveBeenCalledOnce()
    terminal.scrollLines(-1)
    touch('pointerdown', 5)
    await write('d\r\ne\r\n')
    touch('pointerup', 5)
    expect(focus).toHaveBeenCalledTimes(2)
    expect(terminal.markers).toHaveLength(0)
    dispose()
  })

  it('follows a row when the scrollback trims and cancels when the user scrolls away', async () => {
    const { terminal, write, touch, focus, dispose } = await surface(4)
    await write('a\r\nb\r\nc\r\n')
    terminal.scrollLines(-1)
    touch('pointerdown', 5)
    await write('d\r\n')
    touch('pointerup', 5)
    expect(focus).toHaveBeenCalledOnce()
    touch('pointerdown', 5)
    terminal.scrollLines(1)
    terminal.scrollLines(-1)
    touch('pointerup', 5)
    expect(focus).toHaveBeenCalledOnce()
    expect(terminal.markers).toHaveLength(0)
    dispose()
  })

  it.each([5, 65])(
    'cancels a tap at x=%i on movement, scroll, cancellation or a second finger',
    async (x) => {
      const { terminal, touch, open, focus, removeAttribute, dispose } =
        await surface()
      touch('pointerdown', x)
      touch('pointermove', x, 7)
      terminal.scrollLines(-1)
      terminal.scrollLines(1)
      touch('pointerup', x, 7)
      // A fling with no intermediate events, and a move out and back.
      touch('pointerdown', x)
      touch('pointerup', x, 95)
      touch('pointerdown', x)
      touch('pointermove', x + 8)
      touch('pointerup', x)
      touch('pointerdown', x)
      touch('pointermove', x, 5, 1, [x + 12])
      touch('pointerup', x)
      touch('pointerdown', x)
      touch('pointerup', x + 6, 11)
      touch('pointerdown', x)
      touch('pointercancel', x)
      touch('pointerup', x)
      touch('pointerdown', x)
      touch('pointerdown', x + 50, 5, 2)
      touch('pointerup', x)
      touch('pointerup', x + 50, 5, 2)
      expect(focus).not.toHaveBeenCalled()
      expect(removeAttribute).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
      dispose()
    },
  )
})

describe('hyperlinks in terminal output (OSC 8)', () => {
  it.each([
    ';http:foo',
    ';https:/example.com',
    ';https://user:secret@example.com',
    'id=1;https://user@example.com/a;b',
    ';javascript:alert(1)',
  ])('blocks the target before xterm.js highlights %s', (data) => {
    expect(blockHyperlink(data)).toBe(true)
  })

  it.each([
    ';',
    'id=1;HTTPS://example.com/a;b',
    ';http://example.com',
    ';file:///home/me/file.txt',
  ])('leaves %s to xterm.js', (data) => {
    expect(blockHyperlink(data)).toBe(false)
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

// The shell reports its folder with OSC 7, as Terminal.app and GNOME
// Terminal take it, or with OSC 9;9, as Windows Terminal takes it. A folder
// has no line: its whole path counts, and the root is a folder too.
describe('the file links of a line that a program draws again', () => {
  type Provider = Parameters<
    Parameters<typeof linkFiles>[0]['registerLinkProvider']
  >[0]
  type Links = Parameters<Parameters<Provider['provideLinks']>[1]>[0]

  /**
   * A terminal with the output `lines`, whose file links `check` accepts,
   * and the question of xterm.js for the links of a row.
   */
  async function surface(lines: string, cols = 40) {
    const terminal = new Terminal({ cols, rows: 4, allowProposedApi: true })
    await new Promise<void>((resolve) => terminal.write(lines, resolve))
    let provider: Provider | undefined
    Object.assign(terminal, {
      registerLinkProvider: (registered: Provider) => {
        provider = registered
        return { dispose: () => {} }
      },
    })
    // Each check waits for its answer: a link, no link, no answer in time, or
    // a failure.
    const answers: ((menu: boolean | 'late' | 'fail') => void)[] = []
    const check = vi.fn(
      (_targets: readonly FileTarget[]) =>
        new Promise<({ menu: [] } | null | undefined)[]>((resolve, reject) =>
          answers.push((menu) =>
            menu === 'fail'
              ? reject(new Error('The engine is gone.'))
              : resolve([
                  menu === 'late' ? null : menu ? { menu: [] } : undefined,
                ]),
          ),
        ),
    )
    const actions = { check, open: vi.fn(), menuKey: ['html', 'htm'] }
    const links = linkFiles(
      terminal as unknown as Parameters<typeof linkFiles>[0],
      '/code/repo',
      () => actions,
      () => true,
    )
    /** The links of row `y`, and whether they came in the same task. */
    const ask = (y: number) => {
      let now = true
      const answer = new Promise<{ links: Links; now: boolean }>((resolve) =>
        provider!.provideLinks(y, (found) => resolve({ links: found, now })),
      )
      now = false
      return answer
    }
    const settle = async () => {
      await Promise.resolve()
      for (const answer of answers.splice(0)) answer(true)
    }
    return { terminal, links, check, ask, settle, answers, actions }
  }

  it('links the longest text that names a file, and asks once for all the names of a row', async () => {
    const { ask, check } = await surface('"a b.md" src/app.ts에서')
    const files = new Set(['a b.md', 'b.md', 'src/app.ts'])
    check.mockImplementation(async (targets) =>
      targets.map(({ path }) => (files.has(path) ? { menu: [] } : undefined)),
    )
    const { links } = await ask(1)
    expect(links?.map(({ text }) => text).sort()).toEqual([
      'a b.md',
      'src/app.ts',
    ])
    expect(check).toHaveBeenCalledTimes(1)
    // The longer name has no answer in time: the shorter one in it is no link.
    const late = await surface('"a b.md" src/app.ts에서')
    late.check.mockImplementation(async (targets) =>
      targets.map(({ path }) =>
        path === 'a b.md' ? null : files.has(path) ? { menu: [] } : undefined,
      ),
    )
    const shown = await late.ask(1)
    expect(shown.links?.map(({ text }) => text)).toEqual(['src/app.ts'])
  })

  it('asks for at most 128 names of a row', async () => {
    const names = Array.from({ length: 200 }, (_, index) => `f${index}.md`)
    const { ask, check, settle } = await surface(names.join(' '), 2_000)
    const answer = ask(1)
    await settle()
    await answer
    expect(check).toHaveBeenCalledTimes(1)
    expect(check.mock.calls[0]?.[0]).toHaveLength(128)
  })

  it('checks the same path again when the extensions of the menu change', async () => {
    const { actions, check, ask, settle } = await surface('./page.html')
    const first = ask(1)
    await settle()
    await first
    expect((await ask(1)).now).toBe(true)
    actions.menuKey = []
    const changed = ask(1)
    await settle()
    expect((await changed).now).toBe(false)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('answers a redraw of the same paths at once with the same link, and checks a line with other paths again', async () => {
    const { check, ask, settle } = await surface(
      '~/notes/plan.md is the plan\r\nsrc/main.rs:3 fails\r\n',
    )
    const first = ask(1)
    await settle()
    const shown = await first
    expect(shown.now).toBe(false)
    expect(shown.links?.map(({ text }) => text)).toEqual(['~/notes/plan.md'])
    expect(check).toHaveBeenCalledTimes(1)
    // xterm.js asks again after each render of the row of the link.
    for (let redraw = 0; redraw < 3; redraw++) {
      const again = await ask(1)
      expect(again.now).toBe(true)
      expect(again.links?.map(({ range }) => range)).toEqual(
        shown.links?.map(({ range }) => range),
      )
    }
    expect(check).toHaveBeenCalledTimes(1)
    const other = ask(2)
    await settle()
    expect((await other).links?.map(({ text }) => text)).toEqual([
      'src/main.rs:3',
    ])
    // The answers of row 1 went with the line of other paths.
    const back = ask(1)
    await settle()
    expect((await back).now).toBe(false)
    expect(check).toHaveBeenCalledTimes(3)
  })

  it('checks again in another folder, and keeps no answer of an earlier question that ends last', async () => {
    const { terminal, check, ask, answers } = await surface(
      '~/notes/plan.md is the plan\r\nsrc/main.rs:3 fails\r\n',
    )
    const first = ask(1)
    const second = ask(2)
    await Promise.resolve()
    // The answer of row 2 comes first, and then the one of row 1.
    answers[1]!(true)
    answers[0]!(true)
    await Promise.all([first, second])
    expect((await ask(2)).now).toBe(true)
    const late = ask(1)
    expect(check).toHaveBeenCalledTimes(3)
    answers[2]!(true)
    await late
    // A shell that reports another folder makes each path new.
    await new Promise<void>((resolve) =>
      terminal.write('\x1b]7;file://host/code/other\x07', resolve),
    )
    const moved = ask(1)
    expect(check).toHaveBeenCalledTimes(4)
    answers[3]!(false)
    expect((await moved).links).toBeUndefined()
    expect((await ask(1)).now).toBe(true)
    // The engine tries the folder where the session started after it.
    expect(check).toHaveBeenLastCalledWith([{ path: '~/notes/plan.md' }], {
      reported: '/code/other',
      started: '/code/repo',
    })
  })

  it('drops the answers when the pointer reaches a line with no path, and keeps no failed or late check', async () => {
    const { check, ask, settle, answers } = await surface(
      '~/notes/plan.md is the plan\r\nno path here\r\n',
    )
    const first = ask(1)
    await settle()
    await first
    expect((await ask(1)).now).toBe(true)
    expect((await ask(2)).links).toBeUndefined()
    // Back on the line of the path, the engine checks it again.
    const back = ask(1)
    expect(check).toHaveBeenCalledTimes(2)
    answers.splice(0)[0]!('fail')
    expect((await back).links).toBeUndefined()
    const second = ask(1)
    expect(check).toHaveBeenCalledTimes(3)
    answers.splice(0)[0]!('late')
    expect((await second).links).toBeUndefined()
    const retry = ask(1)
    expect(check).toHaveBeenCalledTimes(4)
    await settle()
    expect((await retry).links?.map(({ text }) => text)).toEqual([
      '~/notes/plan.md',
    ])
  })
})

describe('the current folder that a shell reports', () => {
  it.each([
    ['file://host/code/repo/apps', '/code/repo/apps'],
    ['file://host/', '/'],
    ['file:///', '/'],
    ['file://host/code/repo/apps:12', '/code/repo/apps:12'],
    ['file://host/code/repo/apps%3A12', '/code/repo/apps:12'],
    ['file://host/code/%ED%95%9C%20%EA%B8%80', '/code/한 글'],
    ['file:///C:/Users/me/repo', 'C:/Users/me/repo'],
  ])('reads OSC 7 %s', (data, folder) => {
    expect(reportedFolder(7, data)).toBe(folder)
  })

  it.each([
    ['9;C:\\Users\\me\\repo', 'C:\\Users\\me\\repo'],
    ['9;"C:\\Program Files"', 'C:\\Program Files'],
  ])('reads OSC 9;9 %s', (data, folder) => {
    expect(reportedFolder(9, data)).toBe(folder)
  })

  it.each([
    [7, 'https://example.com/'],
    [7, 'not a url'],
    [9, 'a notification'],
  ] as const)('reads no folder from OSC %i %s', (code, data) => {
    expect(reportedFolder(code, data)).toBeUndefined()
  })
})
