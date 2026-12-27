import { expect, it } from 'vitest'
import { versionNotice } from '../src/pages/android/model/version-notice'

const refusal = (client: number, engine: number) =>
  `The protocols differ: client ${client}, engine ${engine}. Update the older one.`

it('names one state: up to date, a newer release, the phone behind the PC, or the PC behind the phone', () => {
  expect(versionNotice({ release: null })).toEqual({ kind: 'current' })
  expect(versionNotice({ release: 'v0.17.0' })).toEqual({
    kind: 'release',
    tag: 'v0.17.0',
    key: 'release v0.17.0',
  })
  // A refused connection says which side to update, before a newer release.
  expect(
    versionNotice({ release: 'v0.17.0', failure: refusal(18, 19) }),
  ).toEqual({ kind: 'phone-behind', tag: 'v0.17.0', key: 'phone-behind 18 19' })
  expect(versionNotice({ release: null, failure: refusal(19, 18) })).toEqual({
    kind: 'pc-behind',
    key: 'pc-behind 19 18',
  })
  // The app core keeps both versions of the refusal and names the side.
  for (const [failure, kind] of [
    ['The protocols differ: client 21, engine 22. Update this app.', 'phone'],
    [
      'The protocols differ: client 21, engine 20. Update the engine on that computer.',
      'pc',
    ],
  ] as const)
    expect(versionNotice({ release: null, failure }).kind).toBe(
      `${kind}-behind`,
    )
  // Another failure of the connection says nothing about the versions.
  for (const failure of [
    'The PC did not respond. Check its network and remote connections.',
    'Access denied. The protocols differ: client 18, engine 19.',
    refusal(18, 18),
  ])
    expect(versionNotice({ release: null, failure })).toEqual({
      kind: 'current',
    })
})

it('a malformed answer or an offline check gives no release, and the protocols still count', () => {
  for (const release of [
    undefined,
    '0.17.0',
    'v0.17',
    'v0.17.0-rc.1',
    'https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.17.0',
    17,
    { tag: 'v0.17.0' },
    ['v0.17.0'],
  ]) {
    expect(versionNotice({ release })).toEqual({ kind: 'current' })
    expect(versionNotice({ release, failure: refusal(18, 19) })).toEqual({
      kind: 'phone-behind',
      key: 'phone-behind 18 19',
    })
  }
})

it('Dismiss hides a notice until its versions change', () => {
  const dismissed = 'release v0.17.0'
  expect(versionNotice({ release: 'v0.17.0', dismissed })).toEqual({
    kind: 'current',
  })
  expect(versionNotice({ release: 'v0.17.1', dismissed }).kind).toBe('release')
  expect(
    versionNotice({
      release: null,
      failure: refusal(18, 19),
      dismissed: 'phone-behind 18 19',
    }),
  ).toEqual({ kind: 'current' })
  expect(
    versionNotice({
      release: null,
      failure: refusal(18, 20),
      dismissed: 'phone-behind 18 19',
    }).kind,
  ).toBe('phone-behind')
})
