import { describe, expect, it } from 'vitest'
import { acceptedLicenses, licenseAllowed } from '../scripts/notices.ts'

describe('the license gate of the web packages', () => {
  it('reads the list that cargo-about reads, with its data and exception entries', () => {
    const accepted = acceptedLicenses()
    expect(accepted).toEqual(
      expect.arrayContaining([
        'MIT',
        'Apache-2.0',
        'ISC',
        'OFL-1.1',
        'CDLA-Permissive-2.0',
        'Apache-2.0 WITH LLVM-exception',
      ]),
    )
    expect(accepted).not.toContain('GPL-3.0-only')
  })

  it.each([
    'MIT',
    '(MIT OR Apache-2.0)',
    'Apache-2.0 OR MIT',
    'MIT AND ISC',
    'GPL-3.0-only OR MIT',
    '(MIT OR CC0-1.0) AND BSD-3-Clause',
    'Apache-2.0 WITH LLVM-exception',
  ])('lets %s ship', (expression) => {
    expect(licenseAllowed(expression)).toBe(true)
  })

  it.each([
    'GPL-3.0-only',
    'LGPL-2.1-or-later',
    'AGPL-3.0-only',
    'BlueOak-1.0.0',
    'CC-BY-4.0',
    'UNLICENSED',
    'MIT AND GPL-3.0-only',
    'GPL-2.0-only WITH Classpath-exception-2.0',
    'MIT WITH LLVM-exception',
    'MIT OR',
    '(MIT',
    'MIT)',
    '',
    null,
    undefined,
  ])('refuses %s', (expression) => {
    expect(licenseAllowed(expression)).toBe(false)
  })
})
