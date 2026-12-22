import { describe, expect, it } from 'vitest'
import { counted, plural } from '../src/shared/lib'

describe('plural', () => {
  it('uses the English plural rule for each count', () => {
    expect(counted(0, 'member')).toBe('0 members')
    expect(counted(1, 'member')).toBe('1 member')
    expect(counted(2, 'member')).toBe('2 members')
    expect(plural(1, 'Codex session')).toBe('Codex session')
    expect(plural(3, 'Codex session')).toBe('Codex sessions')
  })

  it('takes an irregular plural', () => {
    expect(counted(1, 'entry', 'entries')).toBe('1 entry')
    expect(counted(4, 'entry', 'entries')).toBe('4 entries')
  })
})
