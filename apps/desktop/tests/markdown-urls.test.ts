import { describe, expect, it } from 'vitest'
import {
  classifyImageSource,
  classifyLinkTarget,
  countRemoteImages,
  localImagePaths,
  pathInWorktree,
} from '../src/shared/markdown/markdown-urls.ts'
import { parseMarkdown } from '../src/shared/markdown/markdown-document.ts'

/** The images of a Markdown text, from the parse of the preview. */
const imagesOf = (text: string) => parseMarkdown(text, 'md-').images

/** Forms that a browser reads in two ways: a link and an image block both. */
const twoReadings = [
  'https:picture.png',
  'HTTP:picture.png',
  'https:/picture.png',
  'https:./picture.png',
  'http:picture.png',
  'https://user:pass@example.com/a.png',
  'https://user@example.com/a.png',
  'https://',
  '%2F%2Fexample.com/a.png',
]

describe('classifyImageSource', () => {
  it.each([
    'https://example.com/a.png',
    'HTTP://example.com/a.png',
    '//example.com/a.png',
    '\\\\example.com/a.png',
    '  https://example.com/a.png',
    'ht\ttps://example.com/a.png',
  ])('treats %j as remote', (source) => {
    expect(classifyImageSource(source).kind).toBe('remote')
  })

  it('gives the canonical URL and its host', () => {
    expect(classifyImageSource('https://cdn.example.com:8443/a.png')).toEqual({
      kind: 'remote',
      url: 'https://cdn.example.com:8443/a.png',
      host: 'cdn.example.com:8443',
    })
    expect(classifyImageSource('HTTPS://CDN.Example.com/A b.png')).toEqual({
      kind: 'remote',
      url: 'https://cdn.example.com/A%20b.png',
      host: 'cdn.example.com',
    })
  })

  it('gives protocol-relative and backslash forms the https scheme', () => {
    expect(classifyImageSource('//cdn.example.com/a.png')).toMatchObject({
      url: 'https://cdn.example.com/a.png',
    })
    expect(classifyImageSource('\\\\cdn.example.com\\a.png')).toMatchObject({
      url: 'https://cdn.example.com/a.png',
      host: 'cdn.example.com',
    })
    // Extra slashes: the host is what the browser loads.
    expect(
      classifyImageSource('https:////cdn.example.com/a.png'),
    ).toMatchObject({
      host: 'cdn.example.com',
    })
  })

  it.each(twoReadings)('blocks the form with two readings %j', (source) => {
    expect(classifyImageSource(source).kind).toBe('blocked')
  })

  it.each([
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    ' \u0001javascript:alert(1)',
    'vbscript:msgbox',
    'file:///etc/passwd',
    'blob:https://example.com/id',
    'ftp://example.com/a.png',
    'java%09script:alert(1)',
    'JAVA%0ASCRIPT:alert(1)',
    '%20%20javascript:alert(1)',
    '%20%20https://example.com/a.png',
    '%5C%5Cexample.com%5Ca.png',
    '%68ttps://example.com/a.png',
    '%2F%2Fexample.com/a.png',
  ])('blocks %j', (source) => {
    expect(classifyImageSource(source).kind).toBe('blocked')
  })

  it.each(['a.png', './img/a.png', '../a.png', '/abs/a.png', 'a b.png'])(
    'treats %j as local',
    (source) => {
      expect(classifyImageSource(source)).toEqual({
        kind: 'local',
        path: source,
      })
    },
  )
})

describe('the URL that loads', () => {
  it.each([
    'https://cdn.example.com/a%23b.png',
    'https://cdn.example.com/a%2Fb.png',
    'https://cdn.example.com/a%25b.png',
    'https://cdn.example.com/a.png?sig=x%3Fy%26z%23w%2F%25',
    'https://cdn.example.com/a.png?x=1%261&y=%3F',
    'https://cdn.example.com/a.png?path=a\\b',
    '//cdn.example.com/a%23b.png?q=%26',
  ])('keeps the path and the query of %j', (source) => {
    const result = classifyImageSource(source)
    expect(result.kind).toBe('remote')
    expect((result as { url: string }).url).toBe(
      source.startsWith('//') ? `https:${source}` : source,
    )
  })
})

describe('classifyLinkTarget', () => {
  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    ' java\nscript:alert(1)',
    'vbscript:x',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'java%09script:alert(1)',
    '%20javascript:alert(1)',
    '%68ttp://example.com',
    'JAVASCRIPT%3Aalert(1)',
  ])('blocks %j', (href) => {
    expect(classifyLinkTarget(href)).toEqual({ kind: 'blocked' })
  })

  it.each(twoReadings)('blocks the form with two readings %j', (href) => {
    expect(classifyLinkTarget(href)).toEqual({ kind: 'blocked' })
  })

  it.each(['https://a.example/x', 'mailto:a@b.c', './b.md'])(
    'opens %j',
    (href) => {
      expect(classifyLinkTarget(href)).toEqual({ kind: 'open', url: href })
    },
  )

  it.each([
    ['http://a.example', 'http://a.example/'],
    ['//a.example/x', 'https://a.example/x'],
    ['HTTPS://A.example/A b', 'https://a.example/A%20b'],
    ['\\\\a.example/x', 'https://a.example/x'],
  ])('opens the remote link %j at the URL that an image loads', (href, url) => {
    expect(classifyLinkTarget(href)).toEqual({ kind: 'open', url })
    expect(classifyImageSource(href)).toMatchObject({ kind: 'remote', url })
  })

  it('a preview without mail support still opens web and worktree links', () => {
    expect(classifyLinkTarget('MAILTO:team@example.org', false)).toEqual({
      kind: 'blocked',
    })
    for (const url of [
      'http://example.org/',
      'https://example.org/',
      '../a.md',
    ]) {
      expect(classifyLinkTarget(url, false)).toEqual({ kind: 'open', url })
    }
  })

  it('decodes an anchor', () => {
    expect(classifyLinkTarget('#user-content-fn-1')).toEqual({
      kind: 'anchor',
      id: 'user-content-fn-1',
    })
    expect(classifyLinkTarget('#a%20b')).toEqual({ kind: 'anchor', id: 'a b' })
    // The fragment decodes once: `%2523` is `%23`, not `#`.
    expect(classifyLinkTarget('#a%2523b')).toEqual({
      kind: 'anchor',
      id: 'a%23b',
    })
  })
})

describe('countRemoteImages', () => {
  it('counts inline and reference-style remote images', () => {
    const text = [
      '![a](https://example.com/a.png)',
      '![b][ref]',
      '![c](./local.png)',
      '![d](data:image/png;base64,AAAA)',
      '[ref]: //cdn.example.com/b.png',
    ].join('\n\n')
    expect(countRemoteImages(imagesOf(text))).toBe(2)
  })

  it('counts an image of raw HTML, which also waits for the user', () => {
    expect(
      countRemoteImages(imagesOf('<img src="https://example.com/a.png">')),
    ).toBe(1)
  })
})

describe('localImagePaths', () => {
  it('gives the local images as the document wrote them, and no remote one', () => {
    const text =
      '![a](img/a.png) ![b](https://example.com/b.png)\n\n![c][ref]\n\n[ref]: ../c%20d.png'
    expect(localImagePaths(imagesOf(text))).toEqual([
      'img/a.png',
      '../c%20d.png',
    ])
  })
})

describe('pathInWorktree', () => {
  it.each([
    ['docs/guide.md', 'img/a.png', 'docs/img/a.png'],
    ['docs/guide.md', './img/../b.png', 'docs/b.png'],
    ['docs/guide.md', '../c%20d.png?raw=1#top', 'c d.png'],
    ['docs/guide.md', '/assets/logo.svg', 'assets/logo.svg'],
    ['README.md', 'img\\e.png', 'img/e.png'],
  ])('resolves %s and %s to %s', (document, written, path) => {
    expect(pathInWorktree(document, written)).toBe(path)
  })

  it('gives no path for one that leaves the worktree or names it', () => {
    expect(pathInWorktree('docs/guide.md', '../../secret.png')).toBeUndefined()
    expect(pathInWorktree('README.md', '../x.png')).toBeUndefined()
    expect(pathInWorktree('docs/guide.md', '..')).toBeUndefined()
  })
})
