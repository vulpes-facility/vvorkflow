import { describe, expect, it } from 'vitest'
import {
  imagesToRead,
  localImage,
  type ImageRead,
} from '@/pages/workbench/model/preview-images'
import { EngineRequestError } from '@/shared/api'

const document = 'docs/guide.md'
const url = 'vvfile://localhost/?revision=1'
const failure = (code: EngineRequestError['code']) =>
  new EngineRequestError(code, 'The engine refused the read.')
const image = (written: string, read?: ImageRead) =>
  localImage(
    document,
    written,
    new Map(read ? [['docs/a.png', read] as const] : []),
  )

describe('the images of a document to read', () => {
  it('has each image of the worktree once, by its path in the worktree', () => {
    const local = (path: string) => ({ kind: 'local', path }) as const
    expect(
      imagesToRead(document, [
        local('a.png'),
        local('./a.png?raw=true'),
        local('/media/b.svg'),
        local('../../outside.png'),
        local('report.pdf'),
        {
          kind: 'remote',
          url: 'https://example.com/c.png',
          host: 'example.com',
        },
        { kind: 'blocked', scheme: 'data' },
      ]),
    ).toEqual(['docs/a.png', 'media/b.svg'])
  })
})

describe('a local image of a document', () => {
  it('shows from the URL of its read', () => {
    expect(image('a.png', { data: url, error: null })).toEqual({
      kind: 'url',
      url,
      path: 'docs/a.png',
    })
  })

  it('loads until its first read ends', () => {
    const loading = { kind: 'loading', path: 'docs/a.png' }
    expect(image('a.png', { error: null })).toEqual(loading)
    expect(image('a.png')).toEqual(loading)
  })

  it.each([
    ['notFound', 'notFound'],
    ['permissionDenied', 'denied'],
    ['invalidArgument', 'unreadable'],
    ['failedPrecondition', 'unreadable'],
    ['unavailable', 'unreadable'],
  ] as const)('with the error %s has the problem %s', (code, problem) => {
    expect(image('a.png', { error: failure(code) })).toEqual({
      kind: 'missing',
      problem,
      path: 'docs/a.png',
    })
  })

  it('that is gone does not keep its last URL', () => {
    expect(
      image('a.png', { data: url, error: failure('notFound') }),
    ).toMatchObject({ kind: 'missing', problem: 'notFound' })
  })

  it.each(['unavailable', 'conflict'] as const)(
    'keeps its last URL with the error %s, which passes',
    (code) => {
      expect(image('a.png', { data: url, error: failure(code) })).toMatchObject(
        { kind: 'url', url },
      )
    },
  )

  it('out of the worktree keeps the path that the document wrote', () => {
    expect(image('../../a.png')).toEqual({
      kind: 'missing',
      problem: 'outside',
      path: '../../a.png',
    })
  })

  it.each(['a.pdf', 'a', 'clip.webm'])(
    'does not show %s, which is not an image',
    (written) => {
      expect(image(written)).toEqual({
        kind: 'missing',
        problem: 'unsupported',
        path: `docs/${written}`,
      })
    },
  )
})
