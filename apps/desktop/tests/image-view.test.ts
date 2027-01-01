import { describe, expect, it } from 'vitest'
import {
  imageView,
  loadFailure,
  type ImageProblem,
  type LocalImage,
} from '@/shared/markdown/image-view'
import { classifyImageSource } from '@/shared/markdown/markdown-urls'

const view = (
  source: string,
  host: { remoteImages?: boolean; touch?: boolean; local?: LocalImage } = {},
) =>
  imageView(classifyImageSource(source), {
    touch: host.touch ?? false,
    remoteImages: host.remoteImages ?? false,
    resolveImage: host.local && (() => host.local!),
  })

describe('the view of an image', () => {
  it('shows a local image at the URL of the host', () => {
    const local = {
      kind: 'url',
      url: 'vvfile://a',
      path: 'docs/a.png',
    } as const
    expect(view('a.png', { local })).toEqual({
      kind: 'image',
      url: 'vvfile://a',
      label: 'docs/a.png',
    })
  })

  it('shows no reason while the host looks for the image', () => {
    const local = { kind: 'loading', path: 'docs/a.png' } as const
    expect(view('a.png', { local })).toEqual({
      kind: 'loading',
      label: 'docs/a.png',
    })
  })

  it.each<[ImageProblem, string]>([
    ['notFound', 'Not found'],
    ['denied', 'Read not permitted'],
    ['unreadable', 'Cannot be read'],
    ['outside', 'Outside the worktree'],
    ['unsupported', 'Unsupported image type'],
  ])('tells the problem %s with the path', (problem, reason) => {
    const local = { kind: 'missing', problem, path: 'docs/a.png' } as const
    expect(view('a.png', { local })).toEqual({
      kind: 'problem',
      reason,
      label: 'docs/a.png',
    })
  })

  it('tells that a document outside the worktrees has no local image', () => {
    expect(view('../a.png')).toEqual({
      kind: 'problem',
      reason: 'The document is outside the worktrees',
      label: '../a.png',
    })
  })

  it('gives the URL of a remote image only when the host allows it', () => {
    const source = 'https://example.com/a.png'
    expect(view(source)).toEqual({
      kind: 'problem',
      reason: 'Remote image not allowed yet',
      label: 'example.com',
    })
    expect(view(source, { touch: true })).toMatchObject({
      reason: 'Remote images do not load here',
    })
    expect(view(source, { remoteImages: true })).toEqual({
      kind: 'image',
      url: source,
      label: 'example.com',
    })
  })

  it.each(['data:image/png;base64,AA==', 'https:a.png', 'file:///a.png'])(
    'blocks %s also when the host allows remote images',
    (source) => {
      expect(view(source, { remoteImages: true })).toMatchObject({
        kind: 'problem',
        reason: 'Blocked address',
      })
    },
  )
})

describe('the reason after a failed load', () => {
  it.each([
    ['a.png', 'Cannot be decoded, or larger than 64 MiB'],
    ['https://example.com/a.png', 'Remote image did not load'],
    ['//example.com/a.png', 'Remote image did not load'],
    ['HTTP://example.com/a.png', 'Blocked address, only https images load'],
  ])('of %s', (source, reason) => {
    expect(loadFailure(classifyImageSource(source))).toBe(reason)
  })
})
